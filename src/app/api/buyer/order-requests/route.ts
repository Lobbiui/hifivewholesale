import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getBuyerIdentity } from "@/lib/server/buyer-auth";
import { getDatabase } from "@/lib/server/database";
import { getStorefrontProductsByIds } from "@/lib/server/catalog";
import { priceRequestedCatalogItems, stockIssue } from "@/lib/server/order-pricing";
import { buyerFulfillmentMethods, pickupAuthorizationError } from "@/lib/pickup-policy";
import { shippingAddressSchema } from "@/lib/order-shipping-address";
import { resolveInvoiceLocation } from "@/lib/server/invoice-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const submitSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.string().min(1).max(160),
            variantId: z.string().min(1).max(160).optional(),
            quantity: z.number().int().min(1).max(999),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    method: z.enum(buyerFulfillmentMethods),
    shippingAddress: z.unknown().optional(),
    invoiceLocationId: z.string().min(1).max(160).optional(),
    contactEmail: z.string().trim().toLowerCase().email().max(254),
    purchaseOrder: z.string().trim().max(120),
    idempotencyKey: z.string().uuid(),
    expectedTotalCents: z.number().int().min(0).nullable().optional(),
  })
  .strict();

type OrderRequestRow = {
  id: string;
  order_number: string;
  invoice_number?: string | null;
  invoice_revision?: string;
  state: string;
  fulfillment_method: string;
  estimated_total_cents: number | null;
  pricing_pending: boolean;
  submitted_at: Date | string;
  item_count?: number;
  shipping_method?: string | null;
  shipping_status?: string | null;
  tracking_number?: string | null;
  tracking_url?: string | null;
  service_level?: string | null;
  package_count?: number | null;
  estimated_delivery_date?: Date | string | null;
  shipped_at?: Date | string | null;
  delivered_at?: Date | string | null;
  customer_notes?: string | null;
  payment_status?: string;
  amount_paid_cents?: number;
  amount_refunded_cents?: number;
  order_source?: string;
  invoice_status?: string | null;
  invoice_expires_at?: Date | string | null;
  payment_terms?: "DUE_IN_FULL" | "NET_15";
  payment_due_at?: Date | string | null;
  deposit_percent_bps?: number;
  minimum_installment_percent_bps?: number;
  card_fee_rate_bps?: number;
  card_fee_paid_cents?: number;
  invoice_fee_name?: string | null;
  invoice_fee_cents?: number;
};

export async function GET() {
  const buyer = await getBuyerIdentity();
  if (!buyer) return NextResponse.json({ ok: false }, { status: 401 });
  const database = await getDatabase();
  const result = await database.query<OrderRequestRow>(
    `SELECT r.id, r.order_number, r.invoice_number, r.updated_at::text AS invoice_revision, r.state, r.fulfillment_method, r.estimated_total_cents,
            r.pricing_pending, r.submitted_at, r.payment_status, r.amount_paid_cents,
            r.amount_refunded_cents,r.order_source,r.invoice_status,r.invoice_expires_at,
            r.payment_terms,r.payment_due_at,r.deposit_percent_bps,
            r.minimum_installment_percent_bps,r.card_fee_rate_bps,r.card_fee_paid_cents,
            r.invoice_fee_name,r.invoice_fee_cents,
            COALESCE(SUM(i.quantity_cases), 0)::int AS item_count,
            f.method AS shipping_method, f.status AS shipping_status, f.tracking_number,
            f.tracking_url, f.service_level, f.package_count, f.estimated_delivery_date,
            f.shipped_at, f.delivered_at, f.customer_notes
       FROM order_requests r
       LEFT JOIN order_request_items i ON i.order_request_id = r.id
       LEFT JOIN order_fulfillments f ON f.order_request_id = r.id
      WHERE r.buyer_user_id = $1
      GROUP BY r.id, f.id
      ORDER BY r.submitted_at DESC`,
    [buyer.id],
  );
  return NextResponse.json({
    ok: true,
    orders: result.rows.map(serializeOrder),
  });
}

export async function POST(request: Request) {
  if (!hasValidRequestOrigin(request))
    return NextResponse.json({ ok: false }, { status: 403 });
  const buyer = await getBuyerIdentity();
  if (!buyer)
    return NextResponse.json(
      { ok: false, message: "Approved buyer access is required." },
      { status: 401 },
    );
  if (buyer.mustChangePassword) return NextResponse.json({ok:false,message:"Change the temporary password before submitting an order."},{status:403});
  const parsed = submitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { ok: false, message: "Review the order details and try again." },
      { status: 422 },
    );
  const pickupError = pickupAuthorizationError(parsed.data.method, buyer.pickupAllowed);
  if (pickupError)
    return NextResponse.json(
      {
        ok: false,
        message: pickupError,
      },
      { status: 403 },
    );
  const shippingAddress = parsed.data.method === "ship"
    ? shippingAddressSchema.safeParse(parsed.data.shippingAddress)
    : null;
  if (shippingAddress && !shippingAddress.success)
    return NextResponse.json(
      { ok: false, message: "Enter a Tennessee shipping address with a street, city, and valid ZIP code." },
      { status: 422 },
    );

  const database = await getDatabase();
  const existingOrderQuery =
    "SELECT id, order_number, state, fulfillment_method, estimated_total_cents, pricing_pending, submitted_at FROM order_requests WHERE idempotency_key = $1 AND buyer_user_id = $2";
  const existingOrderParams = [parsed.data.idempotencyKey, buyer.id];
  const existingOrder = await database.query<OrderRequestRow>(existingOrderQuery, existingOrderParams);
  if (existingOrder.rows[0])
    return NextResponse.json({ ok: true, order: serializeOrder(existingOrder.rows[0]) }, { status: 201 });

  const products = await getStorefrontProductsByIds(
    parsed.data.items.map((item) => item.id),
  );
  const pricing = priceRequestedCatalogItems(products, parsed.data.items);
  const requested = pricing.items;
  const unavailable = stockIssue(requested);
  if (unavailable)
    return NextResponse.json(
      { ok: false, message: `${unavailable} Review your cart before submitting.` },
      { status: 409 },
    );
  if (parsed.data.method === "ship" && pricing.pricingPending)
    return NextResponse.json(
      { ok: false, message: "An item still needs account pricing. Contact HiFive for pricing and a shipping quote." },
      { status: 422 },
    );
  if (
    parsed.data.expectedTotalCents !== undefined &&
    parsed.data.expectedTotalCents !== null &&
    pricing.totalCents !== parsed.data.expectedTotalCents
  )
    return NextResponse.json(
      {
        ok: false,
        pricingChanged: true,
        message:
          "A sale or catalog price changed. Your cart has been refreshed; review the new total before submitting.",
      },
      { status: 409 },
    );

  const saved = await database.transaction(async (transaction) => {
    const store = await resolveInvoiceLocation(transaction, buyer.organizationId, parsed.data.invoiceLocationId);
    if (store.error) return { locationError: store.error };
    const id = `request_${randomUUID()}`;
    const orderNumber = `HF-${randomBytes(5).toString("hex").toUpperCase()}`;
    const pricingPending = pricing.pricingPending;
    const estimatedTotalCents = pricing.totalCents;
    const inserted = await transaction.query<OrderRequestRow>(
      `INSERT INTO order_requests (
         id, order_number, organization_id, buyer_user_id, fulfillment_method, contact_email,
         purchase_order_number, subtotal_cents, hdcp_tax_cents,
         estimated_total_cents, pricing_pending, idempotency_key, shipping_address_json, invoice_location_json
       ) VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, ''), $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id, order_number, state, fulfillment_method, estimated_total_cents, pricing_pending, submitted_at`,
      [
        id,
        orderNumber,
        buyer.organizationId,
        buyer.id,
        parsed.data.method.toUpperCase(),
        parsed.data.contactEmail,
        parsed.data.purchaseOrder,
        pricing.subtotalCents ?? 0,
        pricing.hdcpTaxCents ?? 0,
        estimatedTotalCents,
        pricingPending,
        parsed.data.idempotencyKey,
        shippingAddress?.data ?? null,
        store.location ?? null,
      ],
    );
    if (!inserted.rows[0]) {
      const concurrent = await transaction.query<OrderRequestRow>(
        existingOrderQuery,
        existingOrderParams,
      );
      return concurrent.rows[0] ?? null;
    }
    for (const item of requested) {
      await transaction.query(
        `INSERT INTO order_request_items (
           id, order_request_id, catalog_product_id, product_name_snapshot, quantity_cases,
           case_price_cents, line_subtotal_cents, hdcp_tax_profile,
           hdcp_tax_value, hdcp_tax_cents, hdcp_tax_snapshot_json,
           product_snapshot_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          randomUUID(),
          id,
          `${item.product!.id}:${item.product!.variantId ?? "default"}`,
          `${item.product!.name} — ${item.product!.flavor}`,
          item.quantity,
          item.product!.casePrice === null
            ? null
            : Math.round(item.product!.casePrice * 100),
          item.tax?.lineSubtotalCents ?? null,
          item.tax?.profile ?? "NONE",
          item.tax?.configuredValue ?? 0,
          item.tax?.totalTaxCents ?? 0,
          item.tax ?? {},
          item.product!,
        ],
      );
    }
    const cart = await transaction.query<{ id: string }>(
      "SELECT id FROM carts WHERE buyer_user_id = $1 AND status = 'ACTIVE'",
      [buyer.id],
    );
    if (cart.rows[0]) {
      await transaction.query(
        "UPDATE carts SET status = 'CONVERTED', updated_at = CURRENT_TIMESTAMP WHERE id = $1",
        [cart.rows[0].id],
      );
    }
    return inserted.rows[0];
  });
  if (!saved)
    return NextResponse.json(
      { ok: false, message: "This order could not be saved. Reload checkout and try again." },
      { status: 409 },
    );
  if ("locationError" in saved)
    return NextResponse.json({ ok: false, message: saved.locationError }, { status: 422 });
  return NextResponse.json(
    { ok: true, order: serializeOrder(saved) },
    { status: 201 },
  );
}

function serializeOrder(row: OrderRequestRow) {
  const invoiceFeeCents = row.invoice_fee_cents ?? 0;
  return {
    id: row.id,
    orderNumber: row.invoice_number ?? row.order_number,
    status: row.state
      .replaceAll("_", " ")
      .toLowerCase()
      .replace(/^./, (value) => value.toUpperCase()),
    method: row.fulfillment_method.toLowerCase(),
    shippingQuotePending:
      row.fulfillment_method === "SHIP" &&
      (row.order_source ?? "BUYER_CHECKOUT") === "BUYER_CHECKOUT" &&
      (row.payment_status ?? "UNPAID") === "UNPAID" &&
      !["CONVERTED", "DECLINED"].includes(row.state),
    estimatedTotal:
      row.estimated_total_cents === null
        ? null
        : row.estimated_total_cents / 100,
    pricingPending: row.pricing_pending,
    paymentStatus: (row.payment_status ?? "UNPAID")
      .replaceAll("_", " ")
      .toLowerCase()
      .replace(/^./, (value) => value.toUpperCase()),
    amountPaid: (row.amount_paid_cents ?? 0) / 100,
    amountRefunded: (row.amount_refunded_cents ?? 0) / 100,
    cardFeesPaid: (row.card_fee_paid_cents ?? 0) / 100,
    invoiceFee: row.invoice_fee_name && invoiceFeeCents > 0
      ? { name: row.invoice_fee_name, amount: invoiceFeeCents / 100 }
      : null,
    remainingBalance: Math.max(0,
      Number(row.estimated_total_cents ?? 0) - Number(row.amount_paid_cents ?? 0),
    ) / 100,
    paymentTerms: row.payment_terms ?? "DUE_IN_FULL",
    paymentDueAt: row.payment_due_at ? new Date(row.payment_due_at).toISOString() : null,
    depositPercent: Number(row.deposit_percent_bps ?? 10000) / 100,
    minimumInstallmentPercent: Number(row.minimum_installment_percent_bps ?? 10000) / 100,
    cardFeeRatePercent: Number(row.card_fee_rate_bps ?? 0) / 100,
    overdue: Boolean(row.payment_due_at) &&
      new Date(row.payment_due_at!).getTime() < Date.now() &&
      Number(row.amount_paid_cents ?? 0) < Number(row.estimated_total_cents ?? 0),
    manualInvoice: row.order_source === "MANUAL_INVOICE",
    invoiceStatus: row.invoice_status,
    invoiceExpiresAt: row.invoice_expires_at
      ? new Date(row.invoice_expires_at).toISOString()
      : null,
    invoiceRevision: row.invoice_revision,
    invoicePayable:
      row.order_source === "MANUAL_INVOICE" &&
      ["ISSUED", "PARTIALLY_PAID"].includes(row.invoice_status ?? "") &&
      ["UNPAID", "PARTIALLY_PAID"].includes(row.payment_status ?? "UNPAID") &&
      Boolean(row.invoice_expires_at) &&
      new Date(row.invoice_expires_at!).getTime() > Date.now(),
    invoiceAvailable:
      row.order_source === "MANUAL_INVOICE" &&
      row.invoice_status !== "VOID" &&
      Boolean(row.invoice_expires_at) &&
      new Date(row.invoice_expires_at!).getTime() > Date.now(),
    submitted: new Date(row.submitted_at).toISOString(),
    itemCount: row.item_count ?? 0,
    shipment: row.shipping_method ? {
      method: row.shipping_method,
      status: row.shipping_status,
      trackingNumber: row.tracking_number,
      trackingUrl: row.tracking_url,
      serviceLevel: row.service_level,
      packageCount: row.package_count,
      estimatedDeliveryDate: row.estimated_delivery_date
        ? new Date(row.estimated_delivery_date).toISOString().slice(0, 10)
        : null,
      shippedAt: row.shipped_at ? new Date(row.shipped_at).toISOString() : null,
      deliveredAt: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
      customerNotes: row.customer_notes,
    } : null,
  };
}
