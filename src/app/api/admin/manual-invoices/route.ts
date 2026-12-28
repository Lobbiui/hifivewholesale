import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { calculateHdcpTax, hdcpTaxProfiles, type HdcpTaxProfile } from "@/lib/hdcp-tax";
import { getStaffIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getDatabase, type Database } from "@/lib/server/database";
import { queueAndSendEmail } from "@/lib/server/email";
import { issueInvoiceNumber } from "@/lib/server/invoice-number";
import { invoicePaymentInstructions, payableInvoiceSql } from "@/lib/server/invoice-link";
import { publicSiteOrigin } from "@/lib/server/public-origin";
import { sellingUnits, type SellingUnit } from "@/lib/selling-unit";
import { invoiceFeeCents, invoiceFeeSchema, MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";
import { unpaidEditableOrderSql, orderEditBlockersSql } from "@/lib/server/editable-order";
import { shippingAddressSchema, type ShippingAddress } from "@/lib/order-shipping-address";
import type { InvoiceLocation } from "@/lib/invoice-location";
import { organizationInvoiceLocationsSql, resolveInvoiceLocation } from "@/lib/server/invoice-location";
import {
  cardFeeChargingEnabled,
  NET_15_DEPOSIT_BPS,
  NET_15_MINIMUM_INSTALLMENT_BPS,
  paymentTerms,
} from "@/lib/invoice-terms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const quantity = z.number().int().min(1).max(999);
const priceInCents = z.number().int().min(0).max(100_000_000);
const catalogItem = z.object({
  variantId: z.string().min(1),
  quantity,
  customCasePriceCents: priceInCents.nullable().optional(),
}).strict();
const customItem = z.object({
  description: z.string().trim().min(1).max(160),
  quantity,
  unitPriceCents: priceInCents,
  sellingUnit: z.enum(sellingUnits),
  unitsPerCase: z.number().int().min(1).max(100_000),
  hdcpTaxProfile: z.enum(hdcpTaxProfiles),
  hdcpTaxValue: z.number().min(0).max(1_000_000),
}).strict();

const invoiceFields = {
  customerId: z.string().min(1),
  invoiceLocationId: z.string().min(1).max(160).optional(),
  shippingAddress: shippingAddressSchema.optional(),
  salesRepId: z.string().optional().nullable(),
  fulfillmentMethod: z.enum(["PICKUP", "DELIVERY", "SHIP"]),
  purchaseOrder: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(4000).default(""),
  customerInvoiceNotes: z.string().trim().max(4000).optional(),
  shippingCents: z.number().int().min(0).max(10_000_000).default(0),
  paymentTerms: z.enum(paymentTerms).default("DUE_IN_FULL"),
  cardFeeRatePercent: z.number().min(0).max(3).default(0),
  invoiceFee: invoiceFeeSchema.nullable().optional(),
  items: z.array(z.union([catalogItem, customItem])).min(1).max(100),
};
const createSchema = z.object({ action: z.literal("create"), ...invoiceFields });
const updateSchema = z.object({
  action: z.literal("update"),
  id: z.string().min(1),
  expectedRevision: z.string().max(60).optional(),
  issueCustomerOrder: z.boolean().default(false),
  ...invoiceFields,
});
const voidSchema = z.object({ action: z.literal("void"), id: z.string().min(1) });
const input = z.discriminatedUnion("action", [createSchema, updateSchema, voidSchema]);

type CatalogRow = {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string;
  units_per_case: number;
  selling_unit: SellingUnit;
  case_price_cents: number | null;
  hdcp_tax_profile: HdcpTaxProfile;
  hdcp_tax_value: number | string;
};

export async function GET() {
  const staff = await getStaffIdentity();
  if (!staff) return NextResponse.json({ ok: false }, { status: 401 });
  const database = await getDatabase();
  const repFilter = staff.role === "SALES_REP";
  const [profile, customers, products, reps, invoices] = await Promise.all([
    repFilter
      ? database.query(
          "SELECT commission_rate_bps,custom_pricing_enabled FROM sales_rep_profiles WHERE user_id=$1",
          [staff.id],
        )
      : Promise.resolve({ rows: [{ commission_rate_bps: 0, custom_pricing_enabled: true }] }),
    database.query(
      `SELECT o.id,o.display_name,owner.email,owner.display_name AS contact_name,
              ${organizationInvoiceLocationsSql} AS invoice_locations
         FROM organizations o
         JOIN LATERAL (
           SELECT COALESCE(u.retired_original_email,u.email) AS email,u.display_name FROM organization_memberships m
           JOIN users u ON u.id=m.user_id AND u.system_role='BUYER'
           WHERE m.organization_id=o.id
           ORDER BY CASE WHEN m.membership_role='OWNER' THEN 0 ELSE 1 END,m.created_at LIMIT 1
         ) owner ON TRUE
        WHERE o.organization_type='WHOLESALE_BUYER' AND o.status='APPROVED'
          AND ($1::boolean=FALSE OR EXISTS (
            SELECT 1 FROM sales_rep_customer_assignments a
            WHERE a.sales_rep_user_id=$2 AND a.organization_id=o.id
          ))
        ORDER BY o.display_name`,
      [repFilter, staff.id],
    ),
    database.query<CatalogRow>(`${catalogQuery} ORDER BY LOWER(p.name),LOWER(v.variant_name),v.id`),
    repFilter
      ? Promise.resolve({ rows: [] })
      : database.query(
          `SELECT u.id,u.display_name,COALESCE(p.commission_rate_bps,0)::int AS commission_rate_bps
             FROM users u LEFT JOIN sales_rep_profiles p ON p.user_id=u.id
            WHERE u.system_role='SALES_REP' AND u.status='ACTIVE' ORDER BY u.display_name`,
        ),
    database.query(
      `SELECT r.id,r.order_number,r.invoice_number,r.organization_id,r.sales_rep_user_id,r.fulfillment_method,
              r.purchase_order_number,r.shipping_cents,r.shipping_address_json,r.invoice_location_json,
              r.invoice_notes,r.customer_invoice_notes,
              r.invoice_status,r.invoice_issued_at,r.invoice_expires_at,r.payment_due_at,
              r.payment_terms,r.deposit_percent_bps,r.minimum_installment_percent_bps,
              r.card_fee_rate_bps,r.card_fee_paid_cents,r.amount_paid_cents,
              r.invoice_fee_name,r.invoice_fee_rate_bps,r.invoice_fee_cents,
              r.estimated_total_cents,r.payment_status,r.commission_rate_bps,r.state,r.amount_refunded_cents,
              r.commission_earned_cents,r.order_source,r.updated_at::text AS revision,r.submitted_at,
              o.display_name AS customer,rep.display_name AS sales_rep,
              CURRENT_TIMESTAMP<r.invoice_expires_at AND r.invoice_status<>'VOID' AS invoice_available,
              (${payableInvoiceSql}) AS link_available,
              (${unpaidEditableOrderSql} AND ${orderEditBlockersSql}) AS can_edit,
              (SELECT COALESCE(jsonb_agg(CASE WHEN i.product_snapshot_json->>'lineType'='CUSTOM'
                THEN jsonb_build_object(
                  'description',i.product_name_snapshot,'quantity',i.quantity_cases,
                  'unitPriceCents',i.case_price_cents,'sellingUnit',i.product_snapshot_json->>'sellingUnit',
                  'unitsPerCase',i.hdcp_tax_snapshot_json->>'unitsPerCase',
                  'hdcpTaxProfile',i.hdcp_tax_profile,'hdcpTaxValue',i.hdcp_tax_value
                ) ELSE jsonb_build_object(
                'variantId',COALESCE(i.product_snapshot_json->>'variantId',split_part(i.catalog_product_id,':',2)),
                'quantity',i.quantity_cases,
                'savedPriceCents',i.case_price_cents,
                'customCasePriceCents',CASE WHEN i.product_snapshot_json->>'customPrice'='true'
                  THEN i.case_price_cents ELSE NULL END
              ) END ORDER BY (i.product_snapshot_json->>'linePosition')::int NULLS LAST,i.created_at,i.id),'[]'::jsonb)
              FROM order_request_items i WHERE i.order_request_id=r.id) AS items
         FROM order_requests r JOIN organizations o ON o.id=r.organization_id
         LEFT JOIN users rep ON rep.id=r.sales_rep_user_id
        WHERE (r.order_source='MANUAL_INVOICE' AND ($1::boolean=FALSE OR r.sales_rep_user_id=$2))
           OR (r.order_source='BUYER_CHECKOUT' AND $1::boolean=FALSE
             AND ${unpaidEditableOrderSql})
        ORDER BY r.submitted_at DESC LIMIT 200`,
      [repFilter, staff.id],
    ),
  ]);
  return NextResponse.json({
    ok: true,
    role: staff.role,
    profile: profile.rows[0] ?? { commission_rate_bps: 0, custom_pricing_enabled: false },
    customers: customers.rows,
    products: products.rows,
    reps: reps.rows,
    invoices: invoices.rows,
    cardFeeChargingEnabled: cardFeeChargingEnabled(),
  });
}

export async function POST(request: Request) {
  if (!hasValidRequestOrigin(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const staff = await getStaffIdentity();
  if (!staff) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ ok: false, message: "Review the invoice details." }, { status: 422 });
  const database = await getDatabase();
  if (parsed.data.action === "void") {
    const scope = staff.role === "SALES_REP" ? "AND sales_rep_user_id=$2" : "";
    const params = staff.role === "SALES_REP" ? [parsed.data.id, staff.id] : [parsed.data.id];
    const result = await database.transaction(async (transaction) => {
      await transaction.query(`SELECT id FROM order_requests WHERE id=$1 ${scope} FOR UPDATE`, params);
      return transaction.query(
        `UPDATE order_requests r SET invoice_status='VOID',state='DECLINED',updated_at=CURRENT_TIMESTAMP
          WHERE id=$1 AND order_source='MANUAL_INVOICE' AND payment_status='UNPAID'
            AND invoice_status='ISSUED' AND ${orderEditBlockersSql} ${scope} RETURNING id`,
        params,
      );
    });
    if (!result.rows[0])
      return NextResponse.json({ ok: false, message: "Only an unpaid, issued invoice can be voided." }, { status: 422 });
    return NextResponse.json({ ok: true });
  }

  const data = parsed.data;
  if (staff.role === "SALES_REP" && data.invoiceFee !== undefined)
    return NextResponse.json({ ok: false, message: "Only administrators can change invoice fees." }, { status: 403 });
  const cardFeeRateBps = Math.round(data.cardFeeRatePercent * 100);
  if (cardFeeRateBps > 0 && !cardFeeChargingEnabled())
    return NextResponse.json({
      ok: false,
      message: "Credit-card fees remain disabled until the merchant processor confirms surcharge eligibility.",
    }, { status: 422 });
  const depositPercentBps = data.paymentTerms === "NET_15" ? NET_15_DEPOSIT_BPS : 10000;
  const minimumInstallmentPercentBps = data.paymentTerms === "NET_15"
    ? NET_15_MINIMUM_INSTALLMENT_BPS : 10000;
  const customer = await database.query<{ id: string; email: string; buyer_user_id: string }>(
    `SELECT o.id,owner.email,owner.id AS buyer_user_id FROM organizations o
       JOIN LATERAL (
         SELECT u.id,COALESCE(u.retired_original_email,u.email) AS email FROM organization_memberships m JOIN users u ON u.id=m.user_id
         WHERE m.organization_id=o.id AND u.system_role='BUYER'
         ORDER BY CASE WHEN m.membership_role='OWNER' THEN 0 ELSE 1 END,m.created_at LIMIT 1
       ) owner ON TRUE
      WHERE o.id=$1 AND o.organization_type='WHOLESALE_BUYER' AND o.status='APPROVED'`,
    [data.customerId],
  );
  if (!customer.rows[0])
    return NextResponse.json({ ok: false, message: "Choose an approved customer." }, { status: 422 });

  const salesRepId: string | null = staff.role === "SALES_REP" ? staff.id : data.salesRepId ?? null;
  let commissionRateBps = 0;
  let customPricingEnabled = staff.role !== "SALES_REP";
  if (salesRepId) {
    const rep = await database.query<{ commission_rate_bps: number; custom_pricing_enabled: boolean; assigned: boolean }>(
      `SELECT COALESCE(p.commission_rate_bps,0)::int AS commission_rate_bps,
              COALESCE(p.custom_pricing_enabled,FALSE) AS custom_pricing_enabled,
              EXISTS (SELECT 1 FROM sales_rep_customer_assignments a WHERE a.sales_rep_user_id=u.id AND a.organization_id=$2) AS assigned
         FROM users u LEFT JOIN sales_rep_profiles p ON p.user_id=u.id
        WHERE u.id=$1 AND u.system_role='SALES_REP' AND u.status='ACTIVE'`,
      [salesRepId, data.customerId],
    );
    if (!rep.rows[0] || (staff.role === "SALES_REP" && !rep.rows[0].assigned))
      return NextResponse.json({ ok: false, message: "This customer is not assigned to the sales representative." }, { status: 403 });
    commissionRateBps = rep.rows[0].commission_rate_bps;
    customPricingEnabled = staff.role === "SALES_REP" ? rep.rows[0].custom_pricing_enabled : true;
  }

  const catalogItems = data.items.filter((item) => "variantId" in item);
  const ids = [...new Set(catalogItems.map((item) => item.variantId))];
  const [catalog, priorItems] = await Promise.all([
    database.query<CatalogRow>(`${catalogQuery} AND v.id = ANY($1::text[]) ORDER BY LOWER(p.name),LOWER(v.variant_name),v.id`, [ids]),
    data.action === "update"
      ? database.query<{ variant_id: string; case_price_cents: number }>(
          `SELECT COALESCE(i.product_snapshot_json->>'variantId',split_part(i.catalog_product_id,':',2)) AS variant_id,
                  i.case_price_cents
             FROM order_request_items i JOIN order_requests r ON r.id=i.order_request_id
            WHERE r.id=$1 AND ${unpaidEditableOrderSql}
              AND ($3::boolean=FALSE OR (r.order_source='MANUAL_INVOICE' AND r.sales_rep_user_id=$2))`,
          [data.id, staff.id, staff.role === "SALES_REP"],
        )
      : Promise.resolve({ rows: [] }),
  ]);
  const byId = new Map(catalog.rows.map((row) => [row.variant_id, row]));
  const priorPriceByVariant = new Map(priorItems.rows.map((row) => [row.variant_id, row.case_price_cents]));
  if (byId.size !== ids.length)
    return NextResponse.json({ ok: false, message: "A selected product is no longer available." }, { status: 422 });

  if (!customPricingEnabled && data.items.some((item) => "description" in item || item.customCasePriceCents != null))
    return NextResponse.json({ ok: false, message: "Custom pricing is not enabled for this sales representative." }, { status: 403 });
  if (catalogItems.some((item) => byId.get(item.variantId)!.case_price_cents === null &&
      item.customCasePriceCents == null && priorPriceByVariant.get(item.variantId) == null))
    return NextResponse.json({ ok: false, message: "A selected item requires a selling price." }, { status: 422 });

  const priced: PricedInvoiceItem[] = data.items.map((item) => {
    if ("description" in item) {
      const tax = calculateHdcpTax({
        profile: item.hdcpTaxProfile,
        value: item.hdcpTaxProfile === "NONE" ? 0 : Math.round(item.hdcpTaxValue * 10_000) / 10_000,
        unitsPerCase: item.sellingUnit === "CASE" ? item.unitsPerCase : 1,
        quantityCases: item.quantity,
        casePriceCents: item.unitPriceCents,
      });
      return {
        description: item.description,
        quantity: item.quantity,
        price: item.unitPriceCents,
        tax,
        snapshot: { lineType: "CUSTOM", sellingUnit: item.sellingUnit },
      };
    }
    const product = byId.get(item.variantId)!;
    const price = item.customCasePriceCents ?? priorPriceByVariant.get(item.variantId) ?? product.case_price_cents!;
    const tax = calculateHdcpTax({
      profile: product.hdcp_tax_profile,
      value: Number(product.hdcp_tax_value),
      unitsPerCase: product.units_per_case,
      quantityCases: item.quantity,
      casePriceCents: price,
    });
    return {
      catalogId: `${product.product_id}:${product.variant_id}`,
      description: `${product.product_name} — ${product.variant_name}`,
      quantity: item.quantity,
      price,
      tax,
      snapshot: { productId: product.product_id, variantId: product.variant_id,
        sellingUnit: product.selling_unit, regularCasePriceCents: product.case_price_cents,
        customPrice: item.customCasePriceCents != null },
    };
  });
  const subtotalCents = priced.reduce((sum, row) => sum + row.tax.lineSubtotalCents, 0);
  const hdcpTaxCents = priced.reduce((sum, row) => sum + row.tax.totalTaxCents, 0);
  const baseCents = subtotalCents + hdcpTaxCents + data.shippingCents;
  const invalidTotal = () => NextResponse.json(
    { ok: false, message: "The invoice total must be greater than zero and within the supported amount." },
    { status: 422 },
  );
  const combinedFees = () => NextResponse.json(
    { ok: false, message: "Choose either an invoice fee or a credit-card fee." },
    { status: 422 },
  );

  if (data.action === "update") {
    const updated = await database.transaction(async (transaction) => {
      const existing = await transaction.query<{
        order_number: string;
        invoice_number: string | null;
        organization_id: string;
        sales_rep_user_id: string | null;
        fulfillment_method: string;
        purchase_order_number: string | null;
        shipping_cents: number;
        estimated_total_cents: number;
        invoice_notes: string | null;
        customer_invoice_notes: string | null;
        payment_terms: string;
        card_fee_rate_bps: number;
        sales_tax_cents: number;
        invoice_fee_name: string | null;
        invoice_fee_rate_bps: number;
        invoice_fee_cents: number;
        order_source: string;
        buyer_user_id: string | null;
        contact_email: string;
        shipping_address_json: ShippingAddress | null;
        invoice_location_json: InvoiceLocation | null;
        revision: string;
      }>(
        `SELECT order_number,invoice_number,organization_id,sales_rep_user_id,fulfillment_method,
                purchase_order_number,shipping_cents,estimated_total_cents,invoice_notes,customer_invoice_notes,
                payment_terms,card_fee_rate_bps,sales_tax_cents,
                invoice_fee_name,invoice_fee_rate_bps,invoice_fee_cents,order_source,buyer_user_id,contact_email,
                shipping_address_json,invoice_location_json,
                updated_at::text AS revision
           FROM order_requests r
          WHERE id=$1 AND ${unpaidEditableOrderSql}
            AND ($3::boolean=FALSE OR (r.order_source='MANUAL_INVOICE' AND r.sales_rep_user_id=$2))
          FOR UPDATE`,
        [data.id, staff.id, staff.role === "SALES_REP"],
      );
      const prior = existing.rows[0];
      if (!prior) return null;
      const buyerOrder = prior.order_source === "BUYER_CHECKOUT";
      if ((buyerOrder || data.expectedRevision !== undefined) && prior.revision !== data.expectedRevision)
        return "stale" as const;
      const sameCustomer = prior.organization_id === data.customerId;
      const methodChanged = prior.fulfillment_method !== data.fulfillmentMethod;
      if (buyerOrder && !sameCustomer)
        return "buyer-details" as const;
      if (buyerOrder && methodChanged && data.fulfillmentMethod === "PICKUP")
        return "pickup" as const;
      const shippingAddress = data.fulfillmentMethod === "SHIP"
        ? data.shippingAddress ?? (sameCustomer && !methodChanged ? prior.shipping_address_json : null)
        : null;
      if (data.fulfillmentMethod === "SHIP" && (methodChanged || buyerOrder) && !shippingAddress)
        return "ship-address" as const;
      const customerInvoiceNotes = data.customerInvoiceNotes ?? prior.customer_invoice_notes ?? "";
      const editable = await transaction.query(
        `SELECT 1 FROM order_requests r WHERE r.id=$1 AND ${orderEditBlockersSql}`,
        [data.id],
      );
      if (!editable.rows.length) return null;
      const store = await resolveInvoiceLocation(transaction, data.customerId, data.invoiceLocationId,
        sameCustomer ? prior.invoice_location_json : null);
      if (store.error) return { locationError: store.error };
      const issue = buyerOrder && data.issueCustomerOrder;
      const priorFee = prior.invoice_fee_name
        ? { name: prior.invoice_fee_name, rateBps: prior.invoice_fee_rate_bps }
        : null;
      const fee = data.invoiceFee === undefined
        ? priorFee
        : data.invoiceFee;
      const feeBaseCents = baseCents + prior.sales_tax_cents;
      const feeCents = invoiceFeeCents(feeBaseCents, fee);
      const totalCents = feeBaseCents + feeCents;
      if (totalCents < 1 || totalCents > MAX_INVOICE_TOTAL_CENTS) return "invalid-total" as const;
      if (feeCents > 0 && cardFeeRateBps > 0) return "combined-fees" as const;
      const invoiceNumber = issue ? await issueInvoiceNumber(transaction) : prior.invoice_number;
      const purchaserId = sameCustomer && prior.buyer_user_id ? prior.buyer_user_id : customer.rows[0].buyer_user_id;
      const recipient = sameCustomer ? prior.contact_email : customer.rows[0].email;
      await transaction.query(
        `UPDATE order_requests SET
           organization_id=$2,buyer_user_id=$3,fulfillment_method=$4,contact_email=$5,
           purchase_order_number=NULLIF($6,''),subtotal_cents=$7,hdcp_tax_cents=$8,
           shipping_cents=$9,estimated_total_cents=$10,sales_rep_user_id=$11,
           invoice_notes=NULLIF($12,''),commission_rate_bps=$13,commission_earned_cents=0,
           payment_terms=$14,deposit_percent_bps=$15,minimum_installment_percent_bps=$16,
           card_fee_rate_bps=$17,invoice_fee_name=$18,invoice_fee_rate_bps=$19,invoice_fee_cents=$20,
           customer_invoice_notes=NULLIF($21,''),
           payment_due_at=CASE WHEN $22 OR invoice_issued_at IS NOT NULL
             THEN COALESCE(invoice_issued_at,CURRENT_TIMESTAMP)+CASE WHEN $14='NET_15' THEN INTERVAL '15 days' ELSE INTERVAL '0 days' END
             ELSE payment_due_at END,
           invoice_number=$23,pricing_pending=FALSE,
           order_source=CASE WHEN $22 THEN 'MANUAL_INVOICE' ELSE order_source END,
           state=CASE WHEN $22 THEN 'READY_FOR_CHECKOUT' ELSE state END,
           invoice_status=CASE WHEN $22 THEN 'ISSUED' ELSE invoice_status END,
           invoice_issued_at=CASE WHEN $22 THEN CURRENT_TIMESTAMP ELSE invoice_issued_at END,
           invoice_expires_at=CASE WHEN $22 THEN CURRENT_TIMESTAMP+INTERVAL '30 days' ELSE invoice_expires_at END,
           created_by_user_id=CASE WHEN $22 THEN $24 ELSE created_by_user_id END,
           payment_provider=CASE WHEN $22 THEN 'AUTHORIZE_NET' ELSE payment_provider END,
           shipping_address_json=$25,invoice_location_json=$26,invoice_payment_ref=gen_random_uuid(),
           updated_at=CURRENT_TIMESTAMP
         WHERE id=$1`,
        [data.id, data.customerId, purchaserId, data.fulfillmentMethod,
          recipient, data.purchaseOrder, subtotalCents, hdcpTaxCents,
          data.shippingCents,totalCents,salesRepId,data.notes,commissionRateBps,
          data.paymentTerms,depositPercentBps,minimumInstallmentPercentBps,cardFeeRateBps,
          fee?.name ?? null,fee?.rateBps ?? 0,feeCents,customerInvoiceNotes,issue,invoiceNumber,staff.id,shippingAddress,store.location ?? null],
      );
      if (methodChanged) {
        const method = { SHIP: "UPS", DELIVERY: "DIRECT_DELIVERY", PICKUP: "PICKUP" }[data.fulfillmentMethod];
        await transaction.query(
          `UPDATE order_fulfillments SET method=$2,status='PROCESSING',tracking_number=NULL,
                  tracking_url=NULL,service_level=NULL,package_count=1,shipping_cost_cents=NULL,
                  estimated_delivery_date=NULL,last_notified_status=NULL,updated_by=$3,updated_at=CURRENT_TIMESTAMP
            WHERE order_request_id=$1 AND method<>$2`,
          [data.id, method, staff.id],
        );
      }
      await replaceInvoiceItems(transaction, data.id, priced);
      await transaction.query(
        `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,before_json,after_json)
         VALUES ($1,$2,$3,$7,'ORDER_REQUEST',$4,$5,$6)`,
        [randomUUID(), staff.id, data.customerId, data.id, prior,
          { orderNumber: prior.order_number, totalCents, salesRepId, fulfillmentMethod: data.fulfillmentMethod,
            itemCount: priced.length,paymentTerms:data.paymentTerms,cardFeeRateBps,invoiceFee:fee,invoiceFeeCents:feeCents,
            customerInvoiceNotes, invoiceNumber, shippingAddress, invoiceLocation: store.location },
          issue ? "BUYER_ORDER_INVOICE_ISSUED" : buyerOrder ? "BUYER_ORDER_UPDATED" : "MANUAL_INVOICE_UPDATED"],
      );
      const displayNumber = invoiceNumber ?? prior.order_number;
      const invoice = { id: data.id, orderNumber: displayNumber, totalCents };
      if (buyerOrder && !issue) return { invoice, orderSaved: true };
      const notification = await queueAndSendEmail(transaction, {
        templateKey: issue ? "manual_invoice_issued" : "manual_invoice_updated",
        recipient,
        subject: issue ? `HiFive invoice ${displayNumber}` : `Updated HiFive invoice ${displayNumber}`,
        text: `HiFive Supply ${issue ? "issued" : "updated"} invoice ${displayNumber} for $${(totalCents / 100).toFixed(2)}. ${await invoicePaymentInstructions(transaction, data.id, publicSiteOrigin(request))}`,
      });
      return { invoice, emailSent: notification.delivered };
    });
    if (!updated)
      return NextResponse.json({ ok: false, message: "Only an unpaid order or invoice with no payment or shipment in progress may be edited." }, { status: 409 });
    if (updated === "stale")
      return NextResponse.json({ ok: false, message: "The order changed. Reload it before saving." }, { status: 409 });
    if (updated === "buyer-details")
      return NextResponse.json({ ok: false, message: "Keep the original customer on a customer-submitted order." }, { status: 422 });
    if (updated === "pickup")
      return NextResponse.json({ ok: false, message: "Choose Delivery or Ship for this order." }, { status: 422 });
    if (updated === "ship-address")
      return NextResponse.json({ ok: false, message: "Enter a Tennessee shipping address before saving this order as Ship." }, { status: 422 });
    if (updated === "invalid-total") return invalidTotal();
    if (updated === "combined-fees") return combinedFees();
    if ("locationError" in updated)
      return NextResponse.json({ ok: false, message: updated.locationError }, { status: 422 });
    return NextResponse.json({ ok: true, ...updated });
  }

  const id = `request_${randomUUID()}`;
  const orderNumber = `HF-INV-${randomBytes(4).toString("hex").toUpperCase()}`;
  const fee = data.invoiceFee ?? null;
  const feeCents = invoiceFeeCents(baseCents, fee);
  const totalCents = baseCents + feeCents;
  if (totalCents < 1 || totalCents > MAX_INVOICE_TOTAL_CENTS) return invalidTotal();
  if (feeCents > 0 && cardFeeRateBps > 0) return combinedFees();
  const created = await database.transaction(async (transaction) => {
    const store = await resolveInvoiceLocation(transaction, data.customerId, data.invoiceLocationId);
    if (store.error) return { locationError: store.error };
    const shippingAddress = data.fulfillmentMethod === "SHIP" ? data.shippingAddress ?? null : null;
    const invoiceNumber = await issueInvoiceNumber(transaction);
    await transaction.query(
      `INSERT INTO order_requests (
         id,order_number,invoice_number,organization_id,buyer_user_id,state,fulfillment_method,contact_email,
         purchase_order_number,subtotal_cents,hdcp_tax_cents,shipping_cents,estimated_total_cents,
         pricing_pending,idempotency_key,payment_status,payment_provider,order_source,created_by_user_id,
         sales_rep_user_id,invoice_status,invoice_issued_at,invoice_expires_at,invoice_notes,commission_rate_bps,
         payment_terms,payment_due_at,deposit_percent_bps,minimum_installment_percent_bps,card_fee_rate_bps,
         invoice_fee_name,invoice_fee_rate_bps,invoice_fee_cents,customer_invoice_notes,
         shipping_address_json,invoice_location_json
       ) VALUES ($1,$2,$3,$4,$5,'READY_FOR_CHECKOUT',$6,$7,NULLIF($8,''),$9,$10,$11,$12,FALSE,$13,
         'UNPAID','AUTHORIZE_NET','MANUAL_INVOICE',$14,$15,'ISSUED',CURRENT_TIMESTAMP,
         CURRENT_TIMESTAMP+INTERVAL '30 days',NULLIF($16,''),$17,$18,
         CURRENT_TIMESTAMP+CASE WHEN $18='NET_15' THEN INTERVAL '15 days' ELSE INTERVAL '0 days' END,
         $19,$20,$21,$22,$23,$24,NULLIF($25,''),$26,$27)`,
      [id, orderNumber, invoiceNumber, data.customerId, customer.rows[0].buyer_user_id, data.fulfillmentMethod,
        customer.rows[0].email, data.purchaseOrder, subtotalCents, hdcpTaxCents, data.shippingCents,
        totalCents, randomUUID(), staff.id, salesRepId, data.notes, commissionRateBps,
        data.paymentTerms,depositPercentBps,minimumInstallmentPercentBps,cardFeeRateBps,
        fee?.name ?? null,fee?.rateBps ?? 0,feeCents,data.customerInvoiceNotes ?? "",shippingAddress,store.location ?? null],
    );
    await insertInvoiceItems(transaction, id, priced);
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,'MANUAL_INVOICE_ISSUED','ORDER_REQUEST',$4,$5)`,
      [randomUUID(), staff.id, data.customerId, id, { orderNumber, invoiceNumber, totalCents, salesRepId,
        paymentTerms:data.paymentTerms,cardFeeRateBps,invoiceFee:fee,invoiceFeeCents:feeCents,
        customerInvoiceNotes: data.customerInvoiceNotes ?? "", shippingAddress, invoiceLocation: store.location }],
    );
    const notification = await queueAndSendEmail(transaction, {
      templateKey: "manual_invoice_issued",
      recipient: customer.rows[0].email,
      subject: `HiFive invoice ${invoiceNumber}`,
      text: `HiFive Supply issued invoice ${invoiceNumber} for $${(totalCents / 100).toFixed(2)}. ${data.paymentTerms === "NET_15" ? "A 50% deposit is due now, later payments must be at least 25% of the original invoice total, and the balance is due within 15 days." : "Payment is due in full."} ${await invoicePaymentInstructions(transaction, id, publicSiteOrigin(request))}`,
    });
    return { invoice: { id, orderNumber: invoiceNumber, totalCents }, emailSent: notification.delivered };
  });
  if ("locationError" in created)
    return NextResponse.json({ ok: false, message: created.locationError }, { status: 422 });
  return NextResponse.json({ ok: true, ...created }, { status: 201 });
}

type PricedInvoiceItem = {
  catalogId?: string;
  description: string;
  quantity: number;
  price: number;
  tax: ReturnType<typeof calculateHdcpTax>;
  snapshot: {
    lineType?: "CUSTOM";
    productId?: string;
    variantId?: string;
    sellingUnit: SellingUnit;
    regularCasePriceCents?: number | null;
    customPrice?: boolean;
  };
};

async function replaceInvoiceItems(database: Database, invoiceId: string, items: PricedInvoiceItem[]) {
  await database.query("DELETE FROM order_request_items WHERE order_request_id=$1", [invoiceId]);
  await insertInvoiceItems(database, invoiceId, items);
}

async function insertInvoiceItems(database: Database, invoiceId: string, items: PricedInvoiceItem[]) {
  for (const [linePosition, row] of items.entries()) {
    const lineId = randomUUID();
    await database.query(
      `INSERT INTO order_request_items (
         id,order_request_id,catalog_product_id,product_name_snapshot,quantity_cases,case_price_cents,
         line_subtotal_cents,hdcp_tax_profile,hdcp_tax_value,hdcp_tax_cents,hdcp_tax_snapshot_json,product_snapshot_json
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [lineId, invoiceId, row.catalogId ?? `custom:${lineId}`,row.description,row.quantity,row.price,
        row.tax.lineSubtotalCents, row.tax.profile, row.tax.configuredValue, row.tax.totalTaxCents,
        row.tax, { ...row.snapshot, linePosition }],
    );
  }
}

const catalogQuery = `SELECT v.id AS variant_id,p.id AS product_id,p.name AS product_name,
  v.variant_name,COALESCE(v.units_per_case,1)::int AS units_per_case,v.selling_unit,
  COALESCE(s.sale_price_cents,v.wholesale_price_cents) AS case_price_cents,
  COALESCE(v.hdcp_tax_profile,p.hdcp_tax_profile)::text AS hdcp_tax_profile,
  COALESCE(v.hdcp_tax_value,p.hdcp_tax_value)::numeric AS hdcp_tax_value
  FROM product_variants v JOIN products p ON p.id=v.product_id
  LEFT JOIN LATERAL (SELECT sale_price_cents FROM product_variant_sales s
    WHERE s.product_variant_id=v.id AND s.canceled_at IS NULL
      AND s.starts_at<=CURRENT_TIMESTAMP AND s.ends_at>CURRENT_TIMESTAMP
    ORDER BY s.starts_at DESC LIMIT 1) s ON TRUE
  WHERE p.status='PUBLISHED' AND v.online_sellable=TRUE`;
