import "server-only";
import type { Database } from "./database";
import { generateInvoicePdf } from "./invoice-pdf";
import { shippingAddressLines, type ShippingAddress } from "@/lib/order-shipping-address";
import { invoiceLocationAddress, type InvoiceLocation } from "@/lib/invoice-location";

type InvoiceOrder = {
  order_number: string; invoice_number: string | null; submitted_at: Date | string; invoice_expires_at: Date | string | null;
  contact_email: string; purchase_order_number: string | null; fulfillment_method: string;
  estimated_total_cents: number | null; subtotal_cents: number; hdcp_tax_cents: number;
  sales_tax_cents: number; shipping_cents: number; payment_status: string;
  amount_paid_cents: number; amount_refunded_cents: number; payment_provider_reference: string | null;
  payment_due_at: Date | string | null; payment_terms: string; card_fee_rate_bps: number; card_fee_paid_cents: number;
  company_name: string; contact_name: string | null; line1: string | null; line2: string | null;
  city: string | null; region: string | null; postal_code: string | null;
  shipping_address_json: ShippingAddress | null;
  invoice_location_json: InvoiceLocation | null;
  invoice_fee_name: string | null; invoice_fee_cents: number;
  customer_invoice_notes: string | null;
  account_credit_cents: number | string;
};

export async function createOrderInvoice(database: Database, orderId: string) {
  const [orders, items] = await Promise.all([
    database.query<InvoiceOrder>(
      `SELECT r.order_number,r.invoice_number,COALESCE(r.invoice_issued_at,r.submitted_at) AS submitted_at,
              r.invoice_expires_at,r.contact_email,r.purchase_order_number,
              r.fulfillment_method,r.estimated_total_cents,r.subtotal_cents,r.hdcp_tax_cents,
              r.sales_tax_cents,r.shipping_cents,r.payment_status,r.amount_paid_cents,
              r.amount_refunded_cents,r.payment_provider_reference,r.payment_due_at,r.payment_terms,
              r.card_fee_rate_bps,r.card_fee_paid_cents,o.display_name AS company_name,
              purchaser.display_name AS contact_name,location.line1,location.line2,location.city,
              location.region,location.postal_code,r.shipping_address_json,r.invoice_location_json,
              r.invoice_fee_name,r.invoice_fee_cents,r.customer_invoice_notes,
              (SELECT COALESCE(SUM(p.principal_amount_cents),0) FROM payment_transactions p
                WHERE p.order_request_id=r.id AND p.provider='ACCOUNT_CREDIT'
                  AND p.operation='CHARGE' AND p.status='APPROVED') AS account_credit_cents
         FROM order_requests r JOIN organizations o ON o.id=r.organization_id
         LEFT JOIN LATERAL (SELECT u.display_name FROM organization_memberships m
           JOIN users u ON u.id=m.user_id AND u.system_role='BUYER' WHERE m.organization_id=o.id
           ORDER BY (u.id IS NOT DISTINCT FROM r.buyer_user_id) DESC,
                    (m.membership_role='OWNER') DESC,m.created_at LIMIT 1) purchaser ON TRUE
         LEFT JOIN LATERAL (SELECT line1,line2,city,region,postal_code FROM customer_locations
           WHERE organization_id=o.id ORDER BY is_primary DESC,created_at LIMIT 1) location ON TRUE
        WHERE r.id=$1`,
      [orderId],
    ),
    database.query<{ product_name_snapshot: string; quantity_cases: number; case_price_cents: number | null; hdcp_tax_cents: number; selling_unit: string }>(
      `SELECT product_name_snapshot,quantity_cases,case_price_cents,hdcp_tax_cents,
              COALESCE(product_snapshot_json->>'sellingUnit','CASE') AS selling_unit
         FROM order_request_items WHERE order_request_id=$1
        ORDER BY (product_snapshot_json->>'linePosition')::int NULLS LAST,created_at,id`,
      [orderId],
    ),
  ]);
  const order = orders.rows[0];
  if (!order) return null;
  const submittedAt = new Date(order.submitted_at);
  const expiresAt = order.invoice_expires_at
    ? new Date(order.invoice_expires_at)
    : new Date(submittedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  if (Date.now() >= expiresAt.getTime()) return { expired: true as const, expiresAt };
  const invoiceLocation = order.invoice_location_json;
  const address = invoiceLocation ? invoiceLocationAddress(invoiceLocation) : [order.line1, order.line2,
    [order.city, order.region].filter(Boolean).join(", ") + (order.postal_code ? ` ${order.postal_code}` : "")]
    .filter((line): line is string => Boolean(line?.trim()));
  const displayNumber = order.invoice_number ?? order.order_number;
  const pdf = await generateInvoicePdf({
    orderNumber: displayNumber, submittedAt, expiresAt,
    dueAt: order.payment_due_at ? new Date(order.payment_due_at) : submittedAt,
    paymentTerms: order.payment_terms, cardFeeRateBps: order.card_fee_rate_bps,
    cardFeePaidCents: order.card_fee_paid_cents, companyName: order.company_name,
    storeName: invoiceLocation?.name,
    contactName: order.contact_name ?? "", contactEmail: order.contact_email,
    purchaseOrderNumber: order.purchase_order_number, fulfillmentMethod: order.fulfillment_method,
    paymentStatus: order.payment_status, paymentReference: order.payment_provider_reference,
    estimatedTotalCents: order.estimated_total_cents, subtotalCents: order.subtotal_cents,
    hdcpTaxCents: order.hdcp_tax_cents, salesTaxCents: order.sales_tax_cents,
    shippingCents: order.shipping_cents, amountPaidCents: order.amount_paid_cents,
    accountCreditCents: Number(order.account_credit_cents),
    invoiceFee: order.invoice_fee_name && order.invoice_fee_cents > 0
      ? { name: order.invoice_fee_name, cents: order.invoice_fee_cents }
      : undefined,
    amountRefundedCents: order.amount_refunded_cents, address,
    customerNotes: order.customer_invoice_notes,
    shippingAddress: order.fulfillment_method === "SHIP" && order.shipping_address_json
      ? shippingAddressLines(order.shipping_address_json)
      : undefined,
    items: items.rows.map((item) => ({ name: item.product_name_snapshot,
      quantityCases: item.quantity_cases, casePriceCents: item.case_price_cents,
      hdcpTaxCents: item.hdcp_tax_cents, sellingUnit: item.selling_unit })),
  });
  return { expired: false as const, expiresAt, pdf,
    filename: `HiFive-invoice-${displayNumber.replace(/[^A-Za-z0-9-]/g, "-")}.pdf` };
}
