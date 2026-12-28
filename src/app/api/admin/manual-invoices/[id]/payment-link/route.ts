import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStaffIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getDatabase } from "@/lib/server/database";
import { queueAndSendEmail } from "@/lib/server/email";
import { invoicePaymentUrl, payableInvoiceSql } from "@/lib/server/invoice-link";

const action = z.object({ action: z.enum(["copy", "resend"]) }).strict();

function reply(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!hasValidRequestOrigin(request)) return reply({ ok: false }, 403);
  const staff = await getStaffIdentity();
  if (!staff) return reply({ ok: false }, 401);
  const input = action.safeParse(await request.json().catch(() => null));
  if (!input.success) return reply({ ok: false }, 422);
  const { id } = await context.params;
  const database = await getDatabase();
  return database.transaction(async (transaction) => {
    const { rows } = await transaction.query<{
      invoice_payment_ref: string; invoice_number: string; contact_email: string; organization_id: string;
    }>(
      `SELECT r.invoice_payment_ref,COALESCE(r.invoice_number,r.order_number) AS invoice_number,
              r.contact_email,r.organization_id
         FROM order_requests r WHERE r.id=$1 AND ${payableInvoiceSql}
          AND ($2::boolean=FALSE OR r.sales_rep_user_id=$3) FOR UPDATE OF r`,
      [id, staff.role === "SALES_REP", staff.id],
    );
    const invoice = rows[0];
    if (!invoice) return reply({ ok: false, message: "This invoice is unavailable for payment." }, 404);
    const url = invoicePaymentUrl(invoice.invoice_payment_ref);
    if (!url) return reply({ ok: false, message: "Payment links need a site signing key." }, 503);
    const resend = input.data.action === "resend";
    if (resend) {
      const delivery = await transaction.query(
        `INSERT INTO invoice_link_deliveries (order_request_id,last_sent_at) VALUES ($1,CURRENT_TIMESTAMP)
         ON CONFLICT (order_request_id) DO UPDATE SET last_sent_at=CURRENT_TIMESTAMP
         WHERE invoice_link_deliveries.last_sent_at<=CURRENT_TIMESTAMP-INTERVAL '1 minute'
         RETURNING order_request_id`, [id],
      );
      if (!delivery.rowCount) return reply({ ok: false, message: "Wait a minute before resending." }, 429);
      const email = await queueAndSendEmail(transaction, {
        templateKey: "manual_invoice_payment_link", recipient: invoice.contact_email,
        subject: `Pay HiFive invoice ${invoice.invoice_number}`,
        text: `View your balance and pay invoice ${invoice.invoice_number} without signing in:\n${url}\n\nKeep this link private. It expires with the invoice.`,
      });
      if (!email.delivered) return reply({ ok: false, message: "Email delivery failed. Copy the link to share it directly." }, 502);
    }
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id)
       VALUES ($1,$2,$3,$4,'ORDER_REQUEST',$5)`,
      [randomUUID(), staff.id, invoice.organization_id, resend ? "INVOICE_LINK_RESENT" : "INVOICE_LINK_COPIED", id],
    );
    return reply(resend ? { ok: true } : { ok: true, url });
  });
}
