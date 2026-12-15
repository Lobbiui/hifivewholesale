"use client";

import { BarChart3, Download, RefreshCw, ReceiptText, RotateCcw, WalletCards } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { sellingUnitLabel } from "@/lib/selling-unit";
import { offlinePaymentLabels } from "@/lib/offline-payment";

type Row = Record<string, unknown>;
type ReportData = {
  summary: { grossPaidCents: number; refundedCents: number; netSalesCents: number; paidInvoices: number; cardFeeCents: number; accountCreditCents: number };
  sales: Row[];
  customers: { id: string; name: string }[];
  categories: string[];
  timezone: string;
};
const empty: ReportData = { summary: { grossPaidCents: 0, refundedCents: 0, netSalesCents: 0, paidInvoices: 0, cardFeeCents: 0, accountCreditCents: 0 }, sales: [], customers: [], categories: [], timezone: "America/Chicago" };
const periods = [
  ["TODAY", "Today"], ["YESTERDAY", "Yesterday"], ["THIS_WEEK", "This week"],
  ["LAST_7_DAYS", "Last 7 days"], ["LAST_30_DAYS", "Last 30 days"],
  ["THIS_MONTH", "This month"], ["LAST_MONTH", "Last month"], ["ALL", "All time"],
] as const;
const paymentLabels: Record<string, string> = { ...offlinePaymentLabels, ACCOUNT_CREDIT: "Account credit" };
const text = (value: unknown) => String(value ?? "");
const money = (value: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value ?? 0) / 100);
const paidDate = (value: unknown) => value ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }).format(new Date(String(value))) : "—";

export function AdminSalesReports() {
  const [period, setPeriod] = useState("TODAY");
  const [customerId, setCustomerId] = useState("");
  const [item, setItem] = useState("");
  const [category, setCategory] = useState("");
  const [data, setData] = useState<ReportData>(empty);
  const [message, setMessage] = useState("Loading today's paid sales…");
  const query = useMemo(() => {
    const params = new URLSearchParams({ period });
    if (customerId) params.set("customerId", customerId);
    if (item.trim()) params.set("item", item.trim());
    if (category) params.set("category", category);
    return params;
  }, [category, customerId, item, period]);
  const load = useCallback(async () => {
    setMessage("Loading paid sales…");
    const response = await fetch(`/api/admin/sales-reports?${query}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "The sales report could not be loaded.");
    setData(result);
    setMessage("");
  }, [query]);
  useEffect(() => { const timer = window.setTimeout(() => void load().catch((error) => setMessage(error.message)), 250); return () => window.clearTimeout(timer); }, [load]);
  const reset = () => { setPeriod("TODAY"); setCustomerId(""); setItem(""); setCategory(""); };
  const csvUrl = `/api/admin/sales-reports?${new URLSearchParams([...query.entries(), ["format", "csv"]])}`;
  const periodLabel = periods.find(([value]) => value === period)?.[1] ?? "Sales";
  const exports = [["orders","Order summary"],["order-history","Detailed order history"],["manual-invoices","Manual invoices"],["commissions","Sales commissions"],["hdcp-tax","TN HDCP tax ledger"],["shipments","Shipments"],["customers","Customers"],["inventory","Inventory"],["audit","Audit log"]];
  return <>
    <div className="admin-section-head"><div><span className="eyebrow">Paid sales reporting</span><h2>{period === "TODAY" ? "TODAY'S SALES." : `${periodLabel.toUpperCase()} SALES.`}</h2><p>Filter paid invoices by period, customer, product or option, and category. All dates use Central Time.</p></div><button className="admin-button" onClick={() => void load()}><RefreshCw/>Refresh</button></div>
    {message && <div className="gate-message">{message}</div>}
    <div className="report-grid sales-report-summary">
      <article><WalletCards/><small>{period === "TODAY" ? "Today's invoice payments" : "Invoice payments"}</small><strong>{money(data.summary.grossPaidCents)}</strong><span>{period === "TODAY" ? "Invoice principal settled today" : `${periodLabel} invoice principal`} · {money(data.summary.cardFeeCents)} card fees · {money(data.summary.accountCreditCents)} account credit</span></article>
      <article><RotateCcw/><small>Refunded</small><strong>{money(data.summary.refundedCents)}</strong><span>Refunds attached to matching sales</span></article>
      <article><BarChart3/><small>Net sales</small><strong>{money(data.summary.netSalesCents)}</strong><span>Paid less refunded</span></article>
      <article><ReceiptText/><small>Paid invoices</small><strong>{data.summary.paidInvoices}</strong><span>Matching completed payments</span></article>
    </div>
    <div className="admin-card operations-form sales-report-filters">
      <label>Time period<select value={period} onChange={(event) => setPeriod(event.target.value)}>{periods.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      <label>Customer<select value={customerId} onChange={(event) => setCustomerId(event.target.value)}><option value="">All customers</option>{data.customers.map((customer) => <option value={customer.id} key={customer.id}>{customer.name}</option>)}</select></label>
      <label>Product / option<input value={item} onChange={(event) => setItem(event.target.value)} placeholder="All products and options"/></label>
      <label>Category<select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">All categories</option>{data.categories.map((value) => <option key={value}>{value}</option>)}</select></label>
      <button type="button" className="admin-button" onClick={reset}><RotateCcw/>Reset filters</button>
      <a className="admin-button primary" href={csvUrl}><Download/>Download filtered CSV</a>
    </div>
    <div className="admin-table-wrap"><table><thead><tr><th>Paid</th><th>Invoice</th><th>Customer</th><th>Items</th><th>Principal</th><th>Card fee</th><th>Recorded</th></tr></thead><tbody>{data.sales.length ? data.sales.map((row) => <tr key={text(row.id)}><td>{paidDate(row.paid_at)}</td><td><b>{text(row.invoice_number)}</b><small>{text(row.fulfillment_method).replaceAll("_", " ")}</small></td><td>{text(row.customer)}</td><td>{(Array.isArray(row.items) ? row.items as Row[] : []).map((line, index) => <small key={`${text(line.name)}-${index}`}>{text(line.name)} · {text(line.quantity)} {sellingUnitLabel(line.sellingUnit, Number(line.quantity))}</small>)}</td><td>{money(row.principal_amount_cents)}</td><td>{money(row.card_fee_cents)}</td><td><b>{money(row.amount_paid_cents)}</b><small>{paymentLabels[text(row.provider)] ?? "Card payment"}</small></td></tr>) : <tr><td colSpan={7}>No paid sales match these filters.</td></tr>}</tbody></table></div>
    <div className="gate-message invoice-retention-notice"><b>Accounting history remains available</b><span>Invoice PDFs expire after 30 days, but paid sales, refunds, product details, and exports remain in this report.</span></div>
    <div className="admin-card export-list"><h3>Additional CSV exports</h3>{exports.map(([type,label]) => <a className="setting-row" href={`/api/admin/exports/${type}`} key={type}><span>{label}</span><b>Download CSV</b></a>)}</div>
  </>;
}
