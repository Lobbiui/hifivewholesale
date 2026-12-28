import { createHmac, timingSafeEqual } from "node:crypto";
import type { Database } from "./database";

export const payableInvoiceSql = `
  r.order_source='MANUAL_INVOICE' AND r.invoice_status IN ('ISSUED','PARTIALLY_PAID')
  AND r.payment_status IN ('UNPAID','PARTIALLY_PAID')
  AND r.state NOT IN ('DECLINED','CONVERTED')
  AND r.amount_refunded_cents=0 AND r.amount_paid_cents<r.estimated_total_cents
  AND r.invoice_expires_at>clock_timestamp() AND r.pricing_pending=FALSE
  AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.order_request_id=r.id
    AND (p.status='PENDING' OR (p.operation='CHARGE' AND p.status IN ('HELD','ERROR'))))
`;

function signature(ref: string) {
  const key = process.env.INVOICE_PAYMENT_LINK_SECRET?.trim();
  if (!key || Buffer.byteLength(key) < 32 || /^your[_ -]/i.test(key)) return null;
  return createHmac("sha256", key).update("hifive:invoice-payment:v1:" + ref).digest("base64url");
}

export function paymentLinkReference(token: string) {
  const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.([a-zA-Z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const expected = signature(match[1]);
  return expected && timingSafeEqual(Buffer.from(expected), Buffer.from(match[2])) ? match[1] : null;
}

// Never derive the destination of a bearer credential from incoming Host headers.
export function invoicePaymentUrl(ref: string) {
  const mac = signature(ref);
  if (!mac) return null;
  const origin = new URL(process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://hifivesupply.com");
  if (origin.protocol !== "https:" && !["localhost","127.0.0.1"].includes(origin.hostname)) {
    throw new Error("Invoice payments require a secure site URL.");
  }
  return `${origin.origin}/pay#${ref}.${mac}`;
}

export async function invoicePaymentInstructions(database: Database, id: string, accountOrigin: string) {
  const result = await database.query<{ invoice_payment_ref: string }>(
    `SELECT r.invoice_payment_ref FROM order_requests r WHERE r.id=$1 AND ${payableInvoiceSql}`, [id],
  );
  const url = result.rows[0] && invoicePaymentUrl(result.rows[0].invoice_payment_ref);
  return url
    ? `Review and pay this invoice without signing in: ${url}\nKeep this private link with the person responsible for payment. It expires with the invoice.`
    : `Sign in to review and pay: ${accountOrigin}/account`;
}
