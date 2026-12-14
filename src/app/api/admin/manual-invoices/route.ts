import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { calculateHdcpTax, hdcpTaxProfiles, type HdcpTaxProfile } from "@/lib/hdcp-tax";
import { getStaffIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getDatabase, type Database } from "@/lib/server/database";
import { queueAndSendEmail } from "@/lib/server/email";
import { issueInvoiceNumber } from "@/lib/server/invoice-number";
import { publicSiteOrigin } from "@/lib/server/public-origin";
import { sellingUnits, type SellingUnit } from "@/lib/selling-unit";
import { invoiceFeeCents, invoiceFeeSchema, MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";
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
const updateSchema = z.object({ action: z.literal("update"), id: z.string().min(1), ...invoiceFields });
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
      `SELECT o.id,o.display_name,owner.email,owner.display_name AS contact_name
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
              r.purchase_order_number,r.shipping_cents,r.invoice_notes,r.customer_invoice_notes,
              r.invoice_status,r.invoice_issued_at,r.invoice_expires_at,r.payment_due_at,
              r.payment_terms,r.deposit_percent_bps,r.minimum_installment_percent_bps,
              r.card_fee_rate_bps,r.card_fee_paid_cents,r.amount_paid_cents,
              r.invoice_fee_name,r.invoice_fee_rate_bps,r.invoice_fee_cents,
              r.estimated_total_cents,r.payment_status,r.commission_rate_bps,r.state,r.amount_refunded_cents,
              r.commission_earned_cents,o.display_name AS customer,rep.display_name AS sales_rep,
              CURRENT_TIMESTAMP<r.invoice_expires_at AND r.invoice_status<>'VOID' AS invoice_available,
              CURRENT_TIMESTAMP<r.invoice_expires_at AND r.invoice_status='ISSUED'
                AND r.payment_status='UNPAID'
                AND NOT EXISTS (
                  SELECT 1 FROM payment_transactions pending
                  WHERE pending.order_request_id=r.id AND pending.status='PENDING'
                ) AS can_edit,
              (SELECT COALESCE(jsonb_agg(CASE WHEN i.product_snapshot_json->>'lineType'='CUSTOM'
                THEN jsonb_build_object(
                  'description',i.product_name_snapshot,'quantity',i.quantity_cases,
                  'unitPriceCents',i.case_price_cents,'sellingUnit',i.product_snapshot_json->>'sellingUnit',
                  'unitsPerCase',i.hdcp_tax_snapshot_json->>'unitsPerCase',
                  'hdcpTaxProfile',i.hdcp_tax_profile,'hdcpTaxValue',i.hdcp_tax_value
                ) ELSE jsonb_build_object(
                'variantId',COALESCE(i.product_snapshot_json->>'variantId',split_part(i.catalog_product_id,':',2)),
                'quantity',i.quantity_cases,
                'customCasePriceCents',CASE WHEN i.product_snapshot_json->>'customPrice'='true'
                  THEN i.case_price_cents ELSE NULL END
              ) END ORDER BY (i.product_snapshot_json->>'linePosition')::int NULLS LAST,i.created_at,i.id),'[]'::jsonb)
              FROM order_request_items i WHERE i.order_request_id=r.id) AS items
         FROM order_requests r JOIN organizations o ON o.id=r.organization_id
         LEFT JOIN users rep ON rep.id=r.sales_rep_user_id
        WHERE r.order_source='MANUAL_INVOICE'
          AND ($1::boolean=FALSE OR r.sales_rep_user_id=$2)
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
    const result = await database.query(
      `UPDATE order_requests SET invoice_status='VOID',state='DECLINED',updated_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND order_source='MANUAL_INVOICE' AND payment_status='UNPAID'
          AND invoice_status='ISSUED' ${scope} RETURNING id`,
      staff.role === "SALES_REP" ? [parsed.data.id, staff.id] : [parsed.data.id],
    );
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
            WHERE r.id=$1 AND r.order_source='MANUAL_INVOICE' AND r.invoice_status='ISSUED'
              AND r.payment_status='UNPAID' AND CURRENT_TIMESTAMP<r.invoice_expires_at
              AND NOT EXISTS (SELECT 1 FROM payment_transactions pending
                WHERE pending.order_request_id=r.id AND pending.status='PENDING')
              AND ($3::boolean=FALSE OR r.sales_rep_user_id=$2)`,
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
  if (catalogItems.some((item) => byId.get(item.variantId)!.case_price_cents === null && item.customCasePriceCents == null))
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
      }>(
        `SELECT order_number,invoice_number,organization_id,sales_rep_user_id,fulfillment_method,
                purchase_order_number,shipping_cents,estimated_total_cents,invoice_notes,customer_invoice_notes,
                payment_terms,card_fee_rate_bps,sales_tax_cents,
                invoice_fee_name,invoice_fee_rate_bps,invoice_fee_cents
           FROM order_requests
          WHERE id=$1 AND order_source='MANUAL_INVOICE' AND invoice_status='ISSUED'
            AND payment_status='UNPAID' AND CURRENT_TIMESTAMP<invoice_expires_at
            AND ($3::boolean=FALSE OR sales_rep_user_id=$2)
          FOR UPDATE`,
        [data.id, staff.id, staff.role === "SALES_REP"],
      );
      const prior = existing.rows[0];
      if (!prior) return null;
      const customerInvoiceNotes = data.customerInvoiceNotes ?? prior.customer_invoice_notes ?? "";
      const pendingPayment = await transaction.query(
        "SELECT 1 FROM payment_transactions WHERE order_request_id=$1 AND status='PENDING' LIMIT 1",
        [data.id],
      );
      if (pendingPayment.rows.length) return null;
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
      await transaction.query(
        `UPDATE order_requests SET
           organization_id=$2,buyer_user_id=$3,fulfillment_method=$4,contact_email=$5,
           purchase_order_number=NULLIF($6,''),subtotal_cents=$7,hdcp_tax_cents=$8,
           shipping_cents=$9,estimated_total_cents=$10,sales_rep_user_id=$11,
           invoice_notes=NULLIF($12,''),commission_rate_bps=$13,commission_earned_cents=0,
           payment_terms=$14,deposit_percent_bps=$15,minimum_installment_percent_bps=$16,
           card_fee_rate_bps=$17,invoice_fee_name=$18,invoice_fee_rate_bps=$19,invoice_fee_cents=$20,
           customer_invoice_notes=NULLIF($21,''),
           payment_due_at=invoice_issued_at+CASE WHEN $14='NET_15' THEN INTERVAL '15 days' ELSE INTERVAL '0 days' END,
           updated_at=CURRENT_TIMESTAMP
         WHERE id=$1`,
        [data.id, data.customerId, customer.rows[0].buyer_user_id, data.fulfillmentMethod,
          customer.rows[0].email, data.purchaseOrder, subtotalCents, hdcpTaxCents,
          data.shippingCents,totalCents,salesRepId,data.notes,commissionRateBps,
          data.paymentTerms,depositPercentBps,minimumInstallmentPercentBps,cardFeeRateBps,
          fee?.name ?? null,fee?.rateBps ?? 0,feeCents,customerInvoiceNotes],
      );
      await replaceInvoiceItems(transaction, data.id, priced);
      await transaction.query(
        `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,before_json,after_json)
         VALUES ($1,$2,$3,'MANUAL_INVOICE_UPDATED','ORDER_REQUEST',$4,$5,$6)`,
        [randomUUID(), staff.id, data.customerId, data.id, prior,
          { orderNumber: prior.order_number, totalCents, salesRepId, fulfillmentMethod: data.fulfillmentMethod,
            itemCount: priced.length,paymentTerms:data.paymentTerms,cardFeeRateBps,invoiceFee:fee,invoiceFeeCents:feeCents,
            customerInvoiceNotes }],
      );
      const displayNumber = prior.invoice_number ?? prior.order_number;
      const notification = await queueAndSendEmail(transaction, {
        templateKey: "manual_invoice_updated",
        recipient: customer.rows[0].email,
        subject: `Updated HiFive invoice ${displayNumber}`,
        text: `HiFive Supply updated invoice ${displayNumber}. The revised total is $${(totalCents / 100).toFixed(2)}. Sign in to your buyer account to review and pay it before the original expiration date: ${publicSiteOrigin(request)}/account`,
      });
      return { invoice: { id: data.id, orderNumber: displayNumber, totalCents }, emailSent: notification.delivered };
    });
    if (!updated)
      return NextResponse.json({ ok: false, message: "Only an unpaid, active invoice may be edited." }, { status: 422 });
    if (updated === "invalid-total") return invalidTotal();
    if (updated === "combined-fees") return combinedFees();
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
    const invoiceNumber = await issueInvoiceNumber(transaction);
    await transaction.query(
      `INSERT INTO order_requests (
         id,order_number,invoice_number,organization_id,buyer_user_id,state,fulfillment_method,contact_email,
         purchase_order_number,subtotal_cents,hdcp_tax_cents,shipping_cents,estimated_total_cents,
         pricing_pending,idempotency_key,payment_status,payment_provider,order_source,created_by_user_id,
         sales_rep_user_id,invoice_status,invoice_issued_at,invoice_expires_at,invoice_notes,commission_rate_bps,
         payment_terms,payment_due_at,deposit_percent_bps,minimum_installment_percent_bps,card_fee_rate_bps,
         invoice_fee_name,invoice_fee_rate_bps,invoice_fee_cents,customer_invoice_notes
       ) VALUES ($1,$2,$3,$4,$5,'READY_FOR_CHECKOUT',$6,$7,NULLIF($8,''),$9,$10,$11,$12,FALSE,$13,
         'UNPAID','AUTHORIZE_NET','MANUAL_INVOICE',$14,$15,'ISSUED',CURRENT_TIMESTAMP,
         CURRENT_TIMESTAMP+INTERVAL '30 days',NULLIF($16,''),$17,$18,
         CURRENT_TIMESTAMP+CASE WHEN $18='NET_15' THEN INTERVAL '15 days' ELSE INTERVAL '0 days' END,
         $19,$20,$21,$22,$23,$24,NULLIF($25,''))`,
      [id, orderNumber, invoiceNumber, data.customerId, customer.rows[0].buyer_user_id, data.fulfillmentMethod,
        customer.rows[0].email, data.purchaseOrder, subtotalCents, hdcpTaxCents, data.shippingCents,
        totalCents, randomUUID(), staff.id, salesRepId, data.notes, commissionRateBps,
        data.paymentTerms,depositPercentBps,minimumInstallmentPercentBps,cardFeeRateBps,
        fee?.name ?? null,fee?.rateBps ?? 0,feeCents,data.customerInvoiceNotes ?? ""],
    );
    await insertInvoiceItems(transaction, id, priced);
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,'MANUAL_INVOICE_ISSUED','ORDER_REQUEST',$4,$5)`,
      [randomUUID(), staff.id, data.customerId, id, { orderNumber, invoiceNumber, totalCents, salesRepId,
        paymentTerms:data.paymentTerms,cardFeeRateBps,invoiceFee:fee,invoiceFeeCents:feeCents,
        customerInvoiceNotes: data.customerInvoiceNotes ?? "" }],
    );
    const notification = await queueAndSendEmail(transaction, {
      templateKey: "manual_invoice_issued",
      recipient: customer.rows[0].email,
      subject: `HiFive invoice ${invoiceNumber}`,
      text: `HiFive Supply issued invoice ${invoiceNumber} for $${(totalCents / 100).toFixed(2)}. ${data.paymentTerms === "NET_15" ? "A 50% deposit is due now, later payments must be at least 25% of the original invoice total, and the balance is due within 15 days." : "Payment is due in full."} Sign in to review and pay: ${publicSiteOrigin(request)}/account`,
    });
    return { invoice: { id, orderNumber: invoiceNumber, totalCents }, emailSent: notification.delivered };
  });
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
