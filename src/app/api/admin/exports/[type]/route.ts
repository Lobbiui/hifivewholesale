import { getAdminIdentity } from "@/lib/server/admin-auth";
import { getDatabase } from "@/lib/server/database";
import { csvCell } from "@/lib/server/csv-cell";
export const runtime="nodejs";export const dynamic="force-dynamic";
const queries:Record<string,string>={
 orders:`SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,r.state,r.fulfillment_method,o.display_name AS customer,r.contact_email,r.purchase_order_number,r.subtotal_cents,r.hdcp_tax_cents,r.sales_tax_cents,r.shipping_cents,r.estimated_total_cents,r.payment_terms,r.payment_due_at,r.payment_status,r.amount_paid_cents,r.card_fee_paid_cents,r.amount_refunded_cents,r.payment_provider,r.payment_provider_reference,r.paid_at,r.submitted_at,r.invoice_fee_name,r.invoice_fee_rate_bps,r.invoice_fee_cents FROM order_requests r JOIN organizations o ON o.id=r.organization_id ORDER BY r.submitted_at DESC`,
 "order-history":`SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,r.submitted_at,o.display_name AS customer,r.contact_email,
   r.purchase_order_number,r.fulfillment_method,r.state,
   i.product_name_snapshot AS product,i.quantity_cases,COALESCE(i.product_snapshot_json->>'sellingUnit','CASE') AS selling_unit,i.case_price_cents,
   i.line_subtotal_cents,i.hdcp_tax_profile,i.hdcp_tax_value,i.hdcp_tax_cents,
   CASE WHEN i.line_subtotal_cents IS NULL THEN NULL ELSE i.line_subtotal_cents+i.hdcp_tax_cents END AS line_total_cents,
   r.subtotal_cents,r.hdcp_tax_cents AS order_hdcp_tax_cents,r.sales_tax_cents,r.shipping_cents,
   r.estimated_total_cents,r.payment_status,r.amount_paid_cents,r.amount_refunded_cents,
   r.payment_provider,r.payment_provider_reference,r.paid_at,
   r.invoice_fee_name,r.invoice_fee_rate_bps,r.invoice_fee_cents
   FROM order_requests r
   JOIN organizations o ON o.id=r.organization_id
   LEFT JOIN order_request_items i ON i.order_request_id=r.id
   ORDER BY r.submitted_at DESC,i.created_at`,
 "hdcp-tax":`SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,r.submitted_at,o.display_name AS customer,
   i.product_name_snapshot AS product,i.quantity_cases,i.hdcp_tax_profile,
   i.hdcp_tax_value,i.line_subtotal_cents,i.hdcp_tax_cents,
   i.hdcp_tax_snapshot_json
   FROM order_request_items i
   JOIN order_requests r ON r.id=i.order_request_id
   JOIN organizations o ON o.id=r.organization_id
   ORDER BY r.submitted_at DESC,i.created_at`,
  customers:`SELECT o.display_name,o.status,o.resale_id,o.resale_document_status,o.resale_document_reviewed_at,o.primary_territory,u.display_name AS contact,COALESCE(u.retired_original_email,u.email) AS email,o.created_at FROM organizations o LEFT JOIN LATERAL (
      SELECT member.display_name,member.retired_original_email,member.email
      FROM organization_memberships m JOIN users member ON member.id=m.user_id AND member.system_role='BUYER'
      WHERE m.organization_id=o.id ORDER BY (m.membership_role='OWNER') DESC,m.created_at LIMIT 1
    ) u ON TRUE WHERE o.organization_type='WHOLESALE_BUYER' ORDER BY o.created_at DESC`,
 inventory:`SELECT p.name,p.brand,p.category,p.status,v.sku,v.upc,v.variant_name,v.selling_unit,v.units_per_case,v.wholesale_price_cents,COALESCE(v.hdcp_tax_profile,p.hdcp_tax_profile) AS hdcp_tax_profile,COALESCE(v.hdcp_tax_value,p.hdcp_tax_value) AS hdcp_tax_value,v.safety_stock_units,COALESCE((SELECT on_hand_units FROM inventory_snapshots s WHERE s.product_variant_id=v.id ORDER BY observed_at DESC LIMIT 1),0) AS on_hand_units FROM products p JOIN product_variants v ON v.product_id=p.id ORDER BY p.brand,p.name`,
 shipments:`SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,o.display_name AS customer,r.contact_email,f.method,f.status,
   f.tracking_number,f.service_level,f.package_count,f.shipping_cost_cents,
   f.estimated_delivery_date,f.shipped_at,f.delivered_at,f.driver_notes,f.customer_notes,
   f.proof_filename,f.updated_at
   FROM order_fulfillments f
   JOIN order_requests r ON r.id=f.order_request_id
   JOIN organizations o ON o.id=r.organization_id
   ORDER BY f.updated_at DESC`,
 commissions:`SELECT rep.display_name AS sales_rep,rep.email,COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,o.display_name AS customer,
   r.invoice_issued_at,r.invoice_expires_at,r.invoice_status,r.payment_terms,r.payment_due_at,r.payment_status,r.subtotal_cents,r.estimated_total_cents,
   r.amount_paid_cents,r.amount_refunded_cents,r.commission_rate_bps,r.commission_earned_cents
   FROM order_requests r JOIN users rep ON rep.id=r.sales_rep_user_id
   JOIN organizations o ON o.id=r.organization_id WHERE r.order_source='MANUAL_INVOICE'
   ORDER BY rep.display_name,r.invoice_issued_at DESC`,
 "manual-invoices":`SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,r.order_number,o.display_name AS customer,rep.display_name AS sales_rep,
   r.invoice_status,r.invoice_issued_at,r.invoice_expires_at,r.payment_terms,r.payment_due_at,r.fulfillment_method,
   r.subtotal_cents,r.hdcp_tax_cents,r.shipping_cents,r.estimated_total_cents,r.payment_status,
   r.amount_paid_cents,r.card_fee_rate_bps,r.card_fee_paid_cents,r.amount_refunded_cents,r.purchase_order_number,
   r.invoice_fee_name,r.invoice_fee_rate_bps,r.invoice_fee_cents
   FROM order_requests r JOIN organizations o ON o.id=r.organization_id
   LEFT JOIN users rep ON rep.id=r.sales_rep_user_id WHERE r.order_source='MANUAL_INVOICE'
   ORDER BY r.invoice_issued_at DESC`,
 audit:`SELECT a.created_at,u.email AS actor,a.action,a.aggregate_type,a.aggregate_id,a.reason FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT 10000`};
export async function GET(_request: Request, { params }: { params: Promise<{ type: string }> }) {
  if (!await getAdminIdentity()) return new Response("Unauthorized", { status: 401 });
  const { type } = await params;
  const query = queries[type];
  if (!query) return new Response("Unknown export", { status: 404 });
  const rows = (await (await getDatabase()).query(query)).rows;
  const headers = Object.keys(rows[0] ?? {});
  const csv = [headers.map(csvCell).join(","), ...rows.map((row) =>
    headers.map((key) => csvCell(row[key])).join(","),
  )].join("\r\n");
  return new Response(csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="hifive-${type}-${new Date().toISOString().slice(0,10)}.csv"`,
  } });
}
