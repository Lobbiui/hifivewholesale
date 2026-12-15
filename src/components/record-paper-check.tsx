"use client";

import { useRef, useState, type FormEvent } from "react";

type InvoiceRow = {
  id?: unknown;
  invoice_status?: unknown;
  payment_status?: unknown;
  state?: unknown;
  amount_paid_cents?: unknown;
  amount_refunded_cents?: unknown;
  estimated_total_cents?: unknown;
};

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function RecordPaperCheck({ invoice, reload }: { invoice: InvoiceRow; reload: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const balance = Number(invoice.estimated_total_cents ?? 0) - Number(invoice.amount_paid_cents ?? 0);
  const eligible =
    invoice.state !== "DECLINED" && Number(invoice.amount_refunded_cents ?? 0) === 0 && balance > 0 &&
    ["ISSUED", "PARTIALLY_PAID"].includes(String(invoice.invoice_status)) &&
    ["UNPAID", "PARTIALLY_PAID"].includes(String(invoice.payment_status));
  const amount = dollars.format(balance / 100);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !eligible) return;
    const checkNumber = String(new FormData(event.currentTarget).get("checkNumber") ?? "").trim();
    const body = {
      action: "RECORD_CHECK",
      orderId: String(invoice.id),
      expectedBalanceCents: balance,
      checkNumber,
    };
    const serialized = JSON.stringify(body);
    if (attempt.current?.body !== serialized)
      attempt.current = { body: serialized, key: crypto.randomUUID() };

    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/admin/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, idempotencyKey: attempt.current.key }),
      });
      const result = await response.json() as { message?: string };
      setNotice(result.message || "The check could not be recorded.");
      if (!response.ok) return;
      setOpen(false);
      attempt.current = null;
      await reload().catch(() => setNotice("Check recorded. Refresh to see the updated invoice."));
    } catch {
      setNotice("Refresh the invoice to confirm whether the check was recorded.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    {eligible && (open ? (
      <form onSubmit={submit} className="paper-check-form">
        <label>Check number (optional)<input name="checkNumber" maxLength={40} disabled={busy} /></label>
        <small>This records an already received check for the full remaining balance of {amount}.</small>
        <div className="paper-check-actions">
          <button className="admin-button primary" disabled={busy}>{busy ? "Recording…" : `Record ${amount}`}</button>
          <button type="button" className="admin-button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </form>
    ) : (
      <button type="button" className="admin-button" onClick={() => { setOpen(true); setNotice(""); }}>
        Record paper check
      </button>
    ))}
    {notice && <small role="status">{notice}</small>}
  </>;
}
