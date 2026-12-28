import { z } from "zod";
import { hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getDatabase } from "@/lib/server/database";
import { paymentLinkReference } from "@/lib/server/invoice-link";
import { findPayableInvoice, invoiceLines, invoicePaymentInput, paymentLimits, payInvoice } from "@/lib/server/invoice-payment";
import { canProcessAuthorizeNetFor, getAuthorizeNetConfig } from "@/lib/server/authorize-net";
import { cardFeeChargingEnabled } from "@/lib/invoice-terms";
import { invoiceLocationAddress, type InvoiceLocation } from "@/lib/invoice-location";
import { shippingAddressLines } from "@/lib/order-shipping-address";
import type { PayableInvoice } from "@/lib/payable-invoice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const token = z.string().max(80);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), token }).strict(),
  z.object({ action: z.literal("pay"), token, payment: invoicePaymentInput }).strict(),
]);

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: {
    "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  } });
}

export async function POST(request: Request) {
  if (!hasValidRequestOrigin(request) || !request.headers.get("content-type")?.startsWith("application/json"))
    return reply({ ok: false }, 403);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ ok: false, message: "Invalid invoice payment request." }, 422);
  const linkRef = paymentLinkReference(parsed.data.token);
  const unavailable = () => reply({ ok: false, message: "This invoice is unavailable for payment." }, 404);
  if (!linkRef) return unavailable();
  const database = await getDatabase();
  if (parsed.data.action === "pay") {
    const result = await payInvoice(database, { linkRef }, parsed.data.payment);
    return reply(result.body, result.status);
  }
  const summary = await database.transaction(async (transaction): Promise<PayableInvoice | null> => {
    const order = await findPayableInvoice(transaction, { linkRef });
    if (!order) return null;
    const lines = await invoiceLines(transaction, order);
    if (!lines) return null;
    const details = await transaction.query<{ company: string; location: InvoiceLocation | null; credit: number }>(
      `SELECT o.display_name AS company,
         (SELECT jsonb_build_object('line1',c.line1,'line2',c.line2,'city',c.city,'region',c.region,'postal_code',c.postal_code)
            FROM customer_locations c WHERE c.organization_id=o.id ORDER BY is_primary DESC,created_at LIMIT 1) AS location,
         (SELECT COALESCE(SUM(p.principal_amount_cents),0)::int FROM payment_transactions p
           WHERE p.order_request_id=$2 AND p.provider='ACCOUNT_CREDIT'
             AND p.operation='CHARGE' AND p.status='APPROVED') AS credit
       FROM organizations o WHERE o.id=$1`,
      [order.organization_id, order.id],
    );
    const { company, location, credit } = details.rows[0];
    const store = order.invoice_location_json ?? location;
    const config = getAuthorizeNetConfig();
    const enabled = canProcessAuthorizeNetFor(order.contact_email);
    const limits = paymentLimits(order);
    return {
      number: order.invoice_number ?? order.order_number, revision: order.invoice_version,
      issuedAt: new Date(order.invoice_issued_at).toISOString(),
      dueAt: new Date(order.payment_due_at ?? order.invoice_issued_at).toISOString(),
      expiresAt: new Date(order.invoice_expires_at).toISOString(),
      company, storeName: order.invoice_location_json?.name ?? null,
      billTo: store ? invoiceLocationAddress(store) : [],
      shipTo: order.fulfillment_method === "SHIP" && order.shipping_address_json
        ? shippingAddressLines(order.shipping_address_json) : [],
      method: order.fulfillment_method, purchaseOrder: order.purchase_order_number,
      items: lines.items, subtotal: order.subtotal_cents, hdcpTax: order.hdcp_tax_cents,
      shipping: order.shipping_cents, salesTax: order.sales_tax_cents,
      invoiceFee: order.invoice_fee_cents ? { name: order.invoice_fee_name || "Invoice fee", cents: order.invoice_fee_cents } : null,
      total: order.estimated_total_cents, paid: order.amount_paid_cents, credit, cardFeesPaid: order.card_fee_paid_cents,
      balance: limits.balanceCents, minimum: limits.minimumCents, cardFeeBps: order.card_fee_rate_bps,
      terms: order.payment_terms, depositBps: order.deposit_percent_bps,
      minimumInstallmentBps: order.minimum_installment_percent_bps, customerNotes: order.customer_invoice_notes,
      available: lines.stockAvailable,
      config: { enabled, apiLoginId: enabled ? config.apiLoginId : "", publicClientKey: enabled ? config.publicClientKey : "",
        scriptUrl: enabled ? config.scriptUrl : "", cardFeeChargingEnabled: cardFeeChargingEnabled() },
    };
  });
  return summary ? reply({ ok: true, invoice: summary }) : unavailable();
}
