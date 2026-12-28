import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";
import { cardFeeCents, cardFeeChargingEnabled, paymentRequirements, type PaymentTerms } from "@/lib/invoice-terms";
import type { InvoiceLocation } from "@/lib/invoice-location";
import type { ShippingAddress } from "@/lib/order-shipping-address";
import { canProcessAuthorizeNetFor, chargeAuthorizeNet, type AuthorizeNetResult } from "./authorize-net";
import type { Database } from "./database";
import { payableInvoiceSql } from "./invoice-link";

export const invoicePaymentInput = z.object({
  idempotencyKey: z.string().uuid(),
  principalAmountCents: z.number().int().min(1).max(MAX_INVOICE_TOTAL_CENTS),
  expectedChargeCents: z.number().int().positive(),
  revision: z.string().min(1).max(120),
  opaqueData: z.object({
    dataDescriptor: z.literal("COMMON.ACCEPT.INAPP.PAYMENT"),
    dataValue: z.string().min(20).max(4096),
  }).strict(),
}).strict();

type InvoiceAccess = { linkRef: string } | { id: string; buyerId: string; buyerEmail: string; organizationId: string };
type Invoice = {
  id: string; order_number: string; invoice_number: string | null; organization_id: string;
  contact_email: string; purchase_order_number: string | null; estimated_total_cents: number;
  commission_rate_bps: number; subtotal_cents: number; amount_paid_cents: number;
  payment_terms: PaymentTerms; deposit_percent_bps: number; minimum_installment_percent_bps: number;
  card_fee_rate_bps: number; invoice_version: string; hdcp_tax_cents: number; sales_tax_cents: number;
  shipping_cents: number; invoice_fee_cents: number; invoice_fee_name: string | null;
  invoice_location_json: InvoiceLocation | null; shipping_address_json: ShippingAddress | null;
  fulfillment_method: string; payment_due_at: Date; invoice_issued_at: Date; invoice_expires_at: Date;
  customer_invoice_notes: string | null; card_fee_paid_cents: number; payment_status: string;
};

export async function findPayableInvoice(database: Database, access: InvoiceAccess) {
  const scope = "linkRef" in access
    ? { sql: "r.invoice_payment_ref=$1", values: [access.linkRef] }
    : { sql: "r.id=$1 AND r.buyer_user_id=$2 AND r.organization_id=$3",
        values: [access.id, access.buyerId, access.organizationId] };
  const result = await database.query<Invoice>(
    `SELECT r.id,r.order_number,r.invoice_number,r.organization_id,r.contact_email,r.purchase_order_number,
            r.estimated_total_cents,r.payment_status,r.commission_rate_bps,r.subtotal_cents,r.amount_paid_cents,
            r.payment_terms,r.deposit_percent_bps,r.minimum_installment_percent_bps,r.card_fee_rate_bps,
            r.updated_at::text AS invoice_version,r.hdcp_tax_cents,r.sales_tax_cents,r.shipping_cents,
            r.invoice_fee_cents,r.invoice_fee_name,r.invoice_location_json,r.shipping_address_json,
            r.fulfillment_method,r.payment_due_at,r.invoice_issued_at,r.invoice_expires_at,
            r.customer_invoice_notes,r.card_fee_paid_cents
       FROM order_requests r WHERE ${scope.sql} AND ${payableInvoiceSql} FOR UPDATE OF r`,
    scope.values,
  );
  return result.rows[0];
}

export function paymentLimits(invoice: Invoice) {
  return paymentRequirements({
    totalCents: invoice.estimated_total_cents, paidCents: invoice.amount_paid_cents,
    terms: invoice.payment_terms, depositBps: invoice.deposit_percent_bps,
    minimumInstallmentBps: invoice.minimum_installment_percent_bps,
  });
}

// Use the prices on the issued invoice. Recheck current variant availability, combining
// repeated lines for the same SKU. Custom charges have no inventory record.
export async function invoiceLines(database: Database, invoice: Invoice) {
  const { rows } = await database.query<{
    name: string; quantity: number; price: number; subtotal: number; tax: number; unit: string;
    variant: string | null; available: number | null;
  }>(
    `SELECT i.product_name_snapshot AS name,i.quantity_cases AS quantity,i.case_price_cents AS price,
            i.line_subtotal_cents AS subtotal,i.hdcp_tax_cents AS tax,
            COALESCE(i.product_snapshot_json->>'sellingUnit','CASE') AS unit,
            CASE WHEN i.product_snapshot_json->>'lineType'='CUSTOM' THEN NULL
              ELSE COALESCE(i.product_snapshot_json->>'variantId',split_part(i.catalog_product_id,':',2)) END AS variant,
            CASE WHEN v.online_sellable AND p.status='PUBLISHED'
              THEN FLOOR(COALESCE(stock.on_hand_units,0)::numeric /
                CASE WHEN v.selling_unit='UNIT' THEN 1 ELSE GREATEST(v.units_per_case,1) END)::int END AS available
       FROM order_request_items i
       LEFT JOIN product_variants v ON v.id=COALESCE(i.product_snapshot_json->>'variantId',split_part(i.catalog_product_id,':',2))
         AND v.product_id=COALESCE(i.product_snapshot_json->>'productId',split_part(i.catalog_product_id,':',1))
       LEFT JOIN products p ON p.id=v.product_id
       LEFT JOIN LATERAL (
         SELECT s.on_hand_units FROM inventory_snapshots s
          WHERE s.location_id='loc_hifive_warehouse' AND s.product_variant_id=v.id
          ORDER BY s.observed_at DESC,s.id DESC LIMIT 1
       ) stock ON TRUE
       WHERE i.order_request_id=$1
       ORDER BY (i.product_snapshot_json->>'linePosition')::int NULLS LAST,i.created_at,i.id`,
    [invoice.id],
  );
  const requested = new Map<string, number>();
  let subtotal = 0;
  let tax = 0;
  let stockAvailable = true;
  for (const row of rows) {
    if (row.variant !== null) {
      const total = (requested.get(row.variant) ?? 0) + row.quantity;
      requested.set(row.variant, total);
      if (row.available === null || total > row.available) stockAvailable = false;
    }
    if (row.price == null || row.price * row.quantity !== row.subtotal) return null;
    subtotal += row.subtotal;
    tax += row.tax;
  }
  const total = subtotal + tax + invoice.sales_tax_cents + invoice.shipping_cents + invoice.invoice_fee_cents;
  if (!rows.length || subtotal !== invoice.subtotal_cents || tax !== invoice.hdcp_tax_cents ||
      total !== invoice.estimated_total_cents || total > MAX_INVOICE_TOTAL_CENTS) return null;
  return { stockAvailable, items: rows.map(({ name, quantity, price, tax, unit, subtotal }) =>
    ({ name, quantity, price, tax, unit, subtotal })) };
}

function failure(status: number, message: string) {
  return { status, body: { ok: false, message } };
}

export async function payInvoice(
  database: Database, access: InvoiceAccess, input: z.infer<typeof invoicePaymentInput>,
) {
  const { principalAmountCents, opaqueData, idempotencyKey } = input;
  const actorId = "buyerId" in access ? access.buyerId : null;
  const attemptId = `payment_${randomUUID()}`;
  const reserved = await database.transaction(async (transaction) => {
    const invoice = await findPayableInvoice(transaction, access);
    if (!invoice) return failure(404, "This invoice is unavailable for payment.");
    const email = "buyerEmail" in access ? access.buyerEmail : invoice.contact_email;
    if (!canProcessAuthorizeNetFor(email))
      return failure(503, "Online payment is unavailable. Contact HiFive.");
    if (input.revision !== invoice.invoice_version)
      return failure(409, "The invoice changed. Review the current balance before paying.");
    const limit = paymentLimits(invoice);
    if (principalAmountCents < limit.minimumCents || principalAmountCents > limit.balanceCents)
      return failure(422, "Choose a payment within the displayed limits.");
    const feeCents = cardFeeCents(principalAmountCents, invoice.card_fee_rate_bps, cardFeeChargingEnabled());
    const chargeAmountCents = principalAmountCents + feeCents;
    if (chargeAmountCents !== input.expectedChargeCents)
      return failure(409, "The card total changed. Review the invoice before paying.");
    const lines = await invoiceLines(transaction, invoice);
    if (!lines) return failure(409, "HiFive needs to verify the invoice total before payment.");
    if (!lines.stockAvailable) return failure(409, "There is insufficient stock for this invoice. Contact HiFive.");
    // The row lock and this fresh check also serialize card attempts against edits,
    // paper checks, cash and account credit. Keep the gateway call outside this transaction.
    const reservation = await transaction.query(
      `INSERT INTO payment_transactions (
         id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
         idempotency_key,initiated_by_user_id
       ) SELECT $1,r.id,'CHARGE','PENDING',$3,$4,$5,$6,$7 FROM order_requests r
          WHERE r.id=$2 AND ${payableInvoiceSql}
            AND (SELECT COUNT(*) FROM payment_transactions p WHERE p.order_request_id=r.id
              AND p.operation='CHARGE' AND p.status='DECLINED'
              AND p.created_at>CURRENT_TIMESTAMP-INTERVAL '15 minutes')<5
       ON CONFLICT DO NOTHING RETURNING id`,
      [attemptId, invoice.id, chargeAmountCents, principalAmountCents, feeCents, idempotencyKey, actorId],
    );
    if (!reservation.rows.length) return failure(409, "Payment unavailable. Check the balance or contact HiFive before retrying.");
    return { invoice, feeCents, chargeAmountCents };
  });
  if ("status" in reserved) return reserved;
  const { invoice, feeCents, chargeAmountCents } = reserved;
  const organizationId = invoice.organization_id;
  const displayNumber = invoice.invoice_number ?? invoice.order_number;
  let result: AuthorizeNetResult;
  try {
    result = await chargeAuthorizeNet({
      amountCents: chargeAmountCents, ...opaqueData, orderNumber: displayNumber,
      description: `HiFive invoice ${displayNumber}`,
      purchaseOrder: invoice.purchase_order_number ?? "",
      customerId: organizationId, customerEmail: invoice.contact_email,
    });
  } catch {
    result = { status: "ERROR", transactionId: null, responseCode: null, reasonCode: null,
      message: "Authorize.net communication failed.", authorizationCode: null, accountType: null,
      maskedAccountNumber: null };
  }
  await database.transaction(async (transaction) => {
    await transaction.query("SELECT id FROM order_requests WHERE id=$1 FOR UPDATE", [invoice.id]);
    await transaction.query(
      `UPDATE payment_transactions SET status=$2,provider_transaction_id=$3,response_code=$4,
       response_reason_code=$5,response_message=$6,authorization_code=$7,account_type=$8,
       masked_account_number=$9,updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [attemptId, result.status, result.transactionId, result.responseCode, result.reasonCode,
        result.message, result.authorizationCode, result.accountType, result.maskedAccountNumber],
    );
    const newPaidCents = invoice.amount_paid_cents + principalAmountCents;
    const fullyPaid = newPaidCents >= invoice.estimated_total_cents;
    const paymentStatus = result.status === "APPROVED"
      ? fullyPaid ? "PAID" : "PARTIALLY_PAID"
      : result.status === "HELD" ? "HELD" : invoice.payment_status;
    const state = result.status === "APPROVED" && fullyPaid
      ? "CONVERTED" : result.status === "HELD" ? "PRICING_REVIEW" : "READY_FOR_CHECKOUT";
    if (result.status === "APPROVED" || result.status === "HELD") await transaction.query(
      `UPDATE order_requests SET state=$2,payment_status=$3,
       amount_paid_cents=CASE WHEN $5 THEN amount_paid_cents+$6 ELSE amount_paid_cents END,
       card_fee_paid_cents=CASE WHEN $5 THEN card_fee_paid_cents+$7 ELSE card_fee_paid_cents END,
       payment_provider_reference=COALESCE($4,payment_provider_reference),
       paid_at=CASE WHEN $3='PAID' THEN CURRENT_TIMESTAMP ELSE paid_at END,
       invoice_status=CASE WHEN $3='PAID' THEN 'PAID' WHEN $3='PARTIALLY_PAID' THEN 'PARTIALLY_PAID' ELSE invoice_status END,
       commission_earned_cents=CASE WHEN $3='PAID' THEN ROUND(subtotal_cents*commission_rate_bps/10000.0)::int ELSE 0 END,
       updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [invoice.id, state, paymentStatus, result.transactionId, result.status === "APPROVED",
        principalAmountCents, feeCents],
    );
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,$4,'ORDER_REQUEST',$5,$6)`,
      [randomUUID(), actorId, organizationId, `MANUAL_INVOICE_PAYMENT_${result.status}`, invoice.id,
        { principalAmountCents,cardFeeCents:feeCents,chargeAmountCents,
          transactionId: result.transactionId,fullyPaid: fullyPaid && result.status === "APPROVED", source: actorId ? "BUYER" : "INVOICE_LINK" }],
    );
  });
  const ok = result.status === "APPROVED" || result.status === "HELD";
  return { body: { ok, fullyPaid: result.status === "APPROVED" && principalAmountCents + invoice.amount_paid_cents >= invoice.estimated_total_cents, message: result.status === "APPROVED"
    ? principalAmountCents + invoice.amount_paid_cents >= invoice.estimated_total_cents
      ? "Invoice paid in full and order confirmed."
      : "Payment received. The remaining invoice balance is still payable."
    : result.status === "HELD" ? "The payment is being reviewed."
      : result.status === "DECLINED" ? "The payment was declined." : "The payment could not be confirmed." },
    status: result.status === "APPROVED" ? 201 : result.status === "HELD" ? 202 : result.status === "DECLINED" ? 402 : 502 };
}
