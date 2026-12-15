import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminIdentity } from "@/lib/server/admin-auth";
import { getDatabase, type SqlValue } from "@/lib/server/database";
import { csvCell } from "@/lib/server/csv-cell";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const periods = ["TODAY", "YESTERDAY", "THIS_WEEK", "LAST_7_DAYS", "LAST_30_DAYS", "THIS_MONTH", "LAST_MONTH", "ALL"] as const;
const input = z.object({
  period: z.enum(periods).default("TODAY"),
  customerId: z.string().trim().max(200).default(""),
  item: z.string().trim().max(200).default(""),
  category: z.string().trim().max(120).default(""),
  format: z.enum(["json", "csv"]).default("json"),
});

const centralDay = `date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')`;
const centralWeek = `date_trunc('week',CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')`;
const centralMonth = `date_trunc('month',CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')`;
const periodSql: Record<(typeof periods)[number], string> = {
  TODAY: `t.updated_at>=(${centralDay} AT TIME ZONE 'America/Chicago') AND t.updated_at<((${centralDay}+INTERVAL '1 day') AT TIME ZONE 'America/Chicago')`,
  YESTERDAY: `t.updated_at>=((${centralDay}-INTERVAL '1 day') AT TIME ZONE 'America/Chicago') AND t.updated_at<(${centralDay} AT TIME ZONE 'America/Chicago')`,
  THIS_WEEK: `t.updated_at>=(${centralWeek} AT TIME ZONE 'America/Chicago') AND t.updated_at<((${centralWeek}+INTERVAL '1 week') AT TIME ZONE 'America/Chicago')`,
  LAST_7_DAYS: `t.updated_at>=((${centralDay}-INTERVAL '6 days') AT TIME ZONE 'America/Chicago') AND t.updated_at<((${centralDay}+INTERVAL '1 day') AT TIME ZONE 'America/Chicago')`,
  LAST_30_DAYS: `t.updated_at>=((${centralDay}-INTERVAL '29 days') AT TIME ZONE 'America/Chicago') AND t.updated_at<((${centralDay}+INTERVAL '1 day') AT TIME ZONE 'America/Chicago')`,
  THIS_MONTH: `t.updated_at>=(${centralMonth} AT TIME ZONE 'America/Chicago') AND t.updated_at<((${centralMonth}+INTERVAL '1 month') AT TIME ZONE 'America/Chicago')`,
  LAST_MONTH: `t.updated_at>=((${centralMonth}-INTERVAL '1 month') AT TIME ZONE 'America/Chicago') AND t.updated_at<(${centralMonth} AT TIME ZONE 'America/Chicago')`,
  ALL: "TRUE",
};

type ReportRow = {
  id: string;
  invoice_number: string;
  paid_at: Date | string;
  customer: string;
  fulfillment_method: string;
  amount_paid_cents: number;
  amount_refunded_cents: number;
  principal_amount_cents: number;
  card_fee_cents: number;
  provider: string;
  items: unknown;
};

type ReportSummary = {
  gross_paid_cents: number | string;
  refunded_cents: number | string;
  net_sales_cents: number | string;
  paid_invoices: number | string;
  card_fee_cents: number | string;
  account_credit_cents: number | string;
};

export async function GET(request: Request) {
  if (!(await getAdminIdentity()))
    return NextResponse.json({ ok: false }, { status: 401 });
  const url = new URL(request.url);
  const parsed = input.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success)
    return NextResponse.json({ ok: false, message: "The sales report filters are invalid." }, { status: 422 });

  const data = parsed.data;
  const values: SqlValue[] = [];
  const where = ["t.status='APPROVED'", periodSql[data.period]];
  if (data.customerId) {
    values.push(data.customerId);
    where.push(`r.organization_id=$${values.length}`);
  }
  const itemFilters: string[] = [];
  if (data.item) {
    values.push(`%${data.item}%`);
    itemFilters.push(`i.product_name_snapshot ILIKE $${values.length}`);
  }
  if (data.category) {
    values.push(data.category);
    itemFilters.push(`p.category=$${values.length}`);
  }
  if (itemFilters.length)
    where.push(`EXISTS (
      SELECT 1 FROM order_request_items i
      LEFT JOIN products p ON p.id=COALESCE(i.product_snapshot_json->>'productId',split_part(i.catalog_product_id,':',1))
      WHERE i.order_request_id=r.id AND ${itemFilters.join(" AND ")}
    )`);

  const database = await getDatabase();
  const [sales, summary, customers, categories] = await Promise.all([
    database.query<ReportRow>(
      `SELECT t.id,r.id AS order_id,COALESCE(r.invoice_number,r.order_number) AS invoice_number,t.updated_at AS paid_at,
              o.display_name AS customer,r.fulfillment_method,t.amount_cents AS amount_paid_cents,
              0 AS amount_refunded_cents,t.principal_amount_cents,t.card_fee_cents,t.provider,
              COALESCE(jsonb_agg(jsonb_build_object(
                'name',i.product_name_snapshot,'quantity',i.quantity_cases,
                'sellingUnit',COALESCE(i.product_snapshot_json->>'sellingUnit','CASE'),
                'subtotalCents',i.line_subtotal_cents,'taxCents',i.hdcp_tax_cents
              ) ORDER BY i.created_at) FILTER (WHERE i.id IS NOT NULL),'[]'::jsonb) AS items
         FROM payment_transactions t JOIN order_requests r ON r.id=t.order_request_id
         JOIN organizations o ON o.id=r.organization_id
         LEFT JOIN order_request_items i ON i.order_request_id=r.id
        WHERE t.operation='CHARGE' AND ${where.join(" AND ")}
        GROUP BY t.id,r.id,o.display_name
        ORDER BY t.updated_at DESC
        ${data.format === "json" ? "LIMIT 500" : ""}`,
      values,
    ),
    database.query<ReportSummary>(
      `SELECT COALESCE(SUM(CASE WHEN t.operation='CHARGE' THEN t.principal_amount_cents ELSE 0 END),0) AS gross_paid_cents,
              COALESCE(SUM(CASE WHEN t.operation='REFUND' THEN t.principal_amount_cents ELSE 0 END),0) AS refunded_cents,
              COALESCE(SUM(CASE WHEN t.operation='CHARGE' THEN t.principal_amount_cents WHEN t.operation='REFUND' THEN -t.principal_amount_cents ELSE 0 END),0) AS net_sales_cents,
              COUNT(DISTINCT r.id) FILTER (WHERE t.operation='CHARGE') AS paid_invoices,
              COALESCE(SUM(CASE WHEN t.operation='CHARGE' THEN t.card_fee_cents ELSE 0 END),0) AS card_fee_cents,
              COALESCE(SUM(t.principal_amount_cents) FILTER (WHERE t.provider='ACCOUNT_CREDIT' AND t.operation='CHARGE'),0) AS account_credit_cents
         FROM payment_transactions t JOIN order_requests r ON r.id=t.order_request_id
        WHERE ${where.join(" AND ")}`,
      values,
    ),
    database.query<{ id: string; name: string }>(
      `SELECT o.id,o.display_name AS name FROM organizations o
        WHERE o.organization_type='WHOLESALE_BUYER' ORDER BY o.display_name`,
    ),
    database.query<{ category: string }>(
      `SELECT DISTINCT category FROM products WHERE status<>'ARCHIVED' AND category<>'' ORDER BY category`,
    ),
  ]);

  if (data.format === "csv") return csvResponse(sales.rows, data.period);
  const totals = summary.rows[0];
  return NextResponse.json({
    ok: true,
    period: data.period,
    timezone: "America/Chicago",
    summary: {
      grossPaidCents: Number(totals?.gross_paid_cents ?? 0),
      refundedCents: Number(totals?.refunded_cents ?? 0),
      netSalesCents: Number(totals?.net_sales_cents ?? 0),
      paidInvoices: Number(totals?.paid_invoices ?? 0),
      cardFeeCents: Number(totals?.card_fee_cents ?? 0),
      accountCreditCents: Number(totals?.account_credit_cents ?? 0),
    },
    sales: sales.rows,
    customers: customers.rows,
    categories: categories.rows.map((row) => row.category),
  });
}

function csvResponse(rows: ReportRow[], period: string) {
  const lines = [
    ["Invoice", "Paid at", "Customer", "Fulfillment", "Invoice principal", "Card fee", "Total recorded", "Items", "Payment method"].map(csvCell).join(","),
    ...rows.map((row) => {
      const items = Array.isArray(row.items)
        ? row.items.map((item) => `${String((item as Record<string, unknown>).name ?? "")} x${String((item as Record<string, unknown>).quantity ?? "")}`).join("; ")
        : "";
      return [row.invoice_number, new Date(row.paid_at).toISOString(), row.customer, row.fulfillment_method,
        (Number(row.principal_amount_cents) / 100).toFixed(2), (Number(row.card_fee_cents) / 100).toFixed(2),
        (Number(row.amount_paid_cents) / 100).toFixed(2), items, row.provider.replaceAll("_", " ")].map(csvCell).join(",");
    }),
  ];
  return new Response(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="hifive-sales-${period.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
