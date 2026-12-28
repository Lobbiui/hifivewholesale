import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getDatabase } from "@/lib/server/database";
import { queueAndSendEmail } from "@/lib/server/email";
import { issueInvoiceNumber } from "@/lib/server/invoice-number";
import { invoicePaymentInstructions } from "@/lib/server/invoice-link";
import { publicSiteOrigin } from "@/lib/server/public-origin";
import { canIssueDeliveryInvoice, type DeliveryInvoiceCandidate } from "@/lib/delivery-quote";
import { invoiceFeeCents, invoiceFeeSchema, MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";
import type { InvoiceLocation } from "@/lib/invoice-location";
import { resolveInvoiceLocation } from "@/lib/server/invoice-location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const input = z.object({
  orderId: z.string().min(1).max(200),
  invoiceLocationId: z.string().min(1).max(160).optional(),
  shippingCents: z.number().int().min(0).max(10_000_000),
  notes: z.string().trim().max(4000).default(""),
  customerInvoiceNotes: z.string().trim().max(4000).default(""),
  invoiceFee: invoiceFeeSchema.nullable().optional(),
}).strict();

type IssuedInvoice = {
  id: string;
  order_number: string;
  invoice_number: string;
  contact_email: string;
  organization_id: string;
  estimated_total_cents: number;
};

export async function POST(request: Request) {
  if (!hasValidRequestOrigin(request)) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, message: "Review the fulfillment charge and invoice fee." },
      { status: 422 },
    );
  }

  const database = await getDatabase();
  const issued = await database.transaction(async (transaction) => {
    const candidate = await transaction.query<DeliveryInvoiceCandidate & {
      subtotal_cents: number; hdcp_tax_cents: number; sales_tax_cents: number;
      organization_id: string; invoice_location_json: InvoiceLocation | null;
    }>(
      `SELECT fulfillment_method AS "fulfillmentMethod", order_source AS "orderSource",
              payment_status AS "paymentStatus", state, subtotal_cents, hdcp_tax_cents, sales_tax_cents,
              organization_id, invoice_location_json
         FROM order_requests
        WHERE id=$1
        FOR UPDATE`,
      [parsed.data.orderId],
    );
    const order = candidate.rows[0];
    if (!order || !canIssueDeliveryInvoice(order)) return null;
    const store = await resolveInvoiceLocation(transaction, order.organization_id,
      parsed.data.invoiceLocationId, order.invoice_location_json);
    if (store.error) return { locationError: store.error };
    const { shippingCents, invoiceFee = null } = parsed.data;
    const baseCents = order.subtotal_cents + order.hdcp_tax_cents + order.sales_tax_cents + shippingCents;
    const feeCents = invoiceFeeCents(baseCents, invoiceFee);
    const totalCents = baseCents + feeCents;
    if (totalCents > MAX_INVOICE_TOTAL_CENTS) return "invalid-total" as const;
    const ship = order.fulfillmentMethod === "SHIP";
    const chargeLabel = ship ? "shipping" : "delivery";
    const invoiceNumber = await issueInvoiceNumber(transaction);
    const updated = await transaction.query<IssuedInvoice>(
      `UPDATE order_requests
          SET order_source='MANUAL_INVOICE',created_by_user_id=$2,
              state='READY_FOR_CHECKOUT',shipping_cents=$3,
              estimated_total_cents=$6,invoice_fee_name=$7,invoice_fee_rate_bps=$8,invoice_fee_cents=$9,
              pricing_pending=FALSE,payment_status='UNPAID',payment_provider='AUTHORIZE_NET',
              invoice_status='ISSUED',invoice_issued_at=CURRENT_TIMESTAMP,
              invoice_expires_at=CURRENT_TIMESTAMP+INTERVAL '30 days',
              invoice_notes=NULLIF($4,''),customer_invoice_notes=NULLIF($10,''),
              invoice_number=$5,invoice_location_json=$11,updated_at=CURRENT_TIMESTAMP
        WHERE id=$1
      RETURNING id,order_number,invoice_number,contact_email,organization_id,estimated_total_cents`,
      [parsed.data.orderId, admin.id, shippingCents, parsed.data.notes, invoiceNumber,
        totalCents, invoiceFee?.name ?? null, invoiceFee?.rateBps ?? 0, feeCents, parsed.data.customerInvoiceNotes, store.location ?? null],
    );
    const invoice = updated.rows[0];
    if (!invoice) return null;
    await transaction.query(
      `INSERT INTO audit_events (
         id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json
       ) VALUES ($1,$2,$3,$4,'ORDER_REQUEST',$5,$6)`,
      [randomUUID(), admin.id, invoice.organization_id,
        ship ? "SHIP_INVOICE_ISSUED" : "DELIVERY_INVOICE_ISSUED", invoice.id, {
        invoiceNumber: invoice.invoice_number,
        shippingCents,
        invoiceFee,
        invoiceFeeCents: feeCents,
        invoiceLocation: store.location,
        totalCents: invoice.estimated_total_cents,
      }],
    );
    const notification = await queueAndSendEmail(transaction, {
      templateKey: ship ? "shipping_invoice_issued" : "delivery_invoice_issued",
      recipient: invoice.contact_email,
      subject: `HiFive ${chargeLabel} invoice ${invoice.invoice_number}`,
      text: `HiFive Supply confirmed your ${chargeLabel} charge and issued invoice ${invoice.invoice_number} for $${(invoice.estimated_total_cents / 100).toFixed(2)}. ${await invoicePaymentInstructions(transaction, invoice.id, publicSiteOrigin(request))}`,
    });
    return { invoice, emailSent: notification.delivered };
  });

  if (!issued) {
    return NextResponse.json(
      {
        ok: false,
        message:
          "Only an unpaid shipping or delivery quote can be converted into an invoice. Refresh the order before trying again.",
      },
      { status: 409 },
    );
  }
  if (issued === "invalid-total")
    return NextResponse.json({ ok: false, message: "The invoice total is above the supported amount." }, { status: 422 });
  if ("locationError" in issued)
    return NextResponse.json({ ok: false, message: issued.locationError }, { status: 422 });
  return NextResponse.json(
    {
      ok: true,
      emailSent: issued.emailSent,
      invoice: {
        id: issued.invoice.id,
        orderNumber: issued.invoice.invoice_number,
        totalCents: issued.invoice.estimated_total_cents,
      },
    },
    { status: 201 },
  );
}
