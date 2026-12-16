"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

type Row = Record<string, unknown>;
type CreditAccount = { balanceCents: number; history: Row[] };
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: unknown) => currency.format(Number(cents) / 100);
const creditUrl = (id: unknown) => `/api/admin/customers/${encodeURIComponent(String(id))}/credit`;

async function loadCredit(accountId: unknown): Promise<CreditAccount> {
  const response = await fetch(creditUrl(accountId), { cache: "no-store" });
  if (!response.ok) throw new Error("The account credit balance could not be loaded.");
  return response.json();
}

function useCreditSubmit() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  async function submit(url: string, payload: Record<string, unknown>, onSaved: () => Promise<unknown>) {
    if (busy) return;
    const body = JSON.stringify(payload);
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: attempt.current.key }),
      });
      const result = await response.json() as { message?: string };
      setMessage(result.message ?? "The credit change could not be confirmed.");
      if (response.ok) {
        attempt.current = null;
        await onSaved();
      }
    } catch {
      setMessage("Refresh the credit history or invoice to confirm whether the change was saved.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, message, setMessage, submit };
}

export function AdminAccountCredit({ accountId }: { accountId: string }) {
  const [account, setAccount] = useState<CreditAccount | null>(null);
  const { busy, message, setMessage, submit } = useCreditSubmit();
  const refresh = useCallback(async () => setAccount(await loadCredit(accountId)), [accountId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh().catch(error => setMessage(error.message)), 0);
    return () => window.clearTimeout(timer);
  }, [refresh, setMessage]);

  function adjustCredit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !account) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const amountCents = Math.round(Number(values.get("amount")) * 100);
    const reason = String(values.get("reason") ?? "").trim();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const deduction = submitter instanceof HTMLButtonElement && submitter.value === "deduct";
    if (!reason) {
      setMessage("Enter a note for this credit adjustment.");
      return;
    }
    const confirmation = deduction
      ? `Deduct ${money(amountCents)} from this customer's account credit?`
      : `Add ${money(amountCents)} to this customer's account credit?`;
    if (!window.confirm(confirmation)) return;
    void submit(creditUrl(accountId), { amountCents: deduction ? -amountCents : amountCents, reason }, async () => {
      form.reset();
      await refresh();
    });
  }

  return <section className="admin-card manual-invoice-form">
    <h3>Account credit</h3>
    {account ? <p><strong>{money(account.balanceCents)}</strong> available</p> : <p>Loading account credit…</p>}
    {message && <p role="status">{message}</p>}
    {account && <form className="paper-check-form" onSubmit={adjustCredit}>
      <label>Credit amount ($)<input name="amount" type="number" min="0.01" max="1000000" step="0.01" required /></label>
      <label>Reason or credit memo reference<input name="reason" maxLength={240} required /></label>
      <div className="paper-check-actions">
        <button className="admin-button primary" value="add" disabled={busy}>Add account credit</button>
        <button className="admin-button" value="deduct" disabled={busy || account.balanceCents <= 0}>Deduct account credit</button>
      </div>
    </form>}
    {account && account.history.length > 0 && <div className="payment-history">
      {account.history.map(entry => <div key={String(entry.id)}>
        <span><b>{money(entry.amount_cents)}</b> · {String(entry.reason)}
          {entry.order_number ? ` · Invoice ${String(entry.order_number)}` : ""}
          <small>{new Date(String(entry.created_at)).toLocaleString()} · {String(entry.staff)}</small>
        </span>
      </div>)}
    </div>}
  </section>;
}

export function ApplyAccountCredit({ invoice, reload }: { invoice: Row; reload: () => Promise<unknown> }) {
  const [available, setAvailable] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const { busy, message, setMessage, submit } = useCreditSubmit();
  const balance = Number(invoice.estimated_total_cents ?? 0) - Number(invoice.amount_paid_cents ?? 0);
  const eligible = balance > 0 && invoice.state !== "DECLINED" && !Number(invoice.amount_refunded_cents ?? 0) &&
    ["ISSUED", "PARTIALLY_PAID"].includes(String(invoice.invoice_status)) &&
    ["UNPAID", "PARTIALLY_PAID"].includes(String(invoice.payment_status));
  const maximum = Math.min(balance, available ?? 0);

  async function open() {
    setLoading(true);
    setMessage("");
    try {
      const account = await loadCredit(invoice.organization_id);
      setAvailable(account.balanceCents);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountCents = Math.round(Number(new FormData(event.currentTarget).get("amount")) * 100);
    if (!eligible || amountCents < 1 || amountCents > maximum) return;
    void submit("/api/admin/payments", {
      action: "APPLY_ACCOUNT_CREDIT", orderId: invoice.id, expectedBalanceCents: balance, amountCents,
    }, async () => { setAvailable(null); await reload(); });
  }

  return <>
    {eligible && (available === null ? (
      <button type="button" className="admin-button" disabled={loading} onClick={() => void open()}>Apply account credit</button>
    ) : (
      <form className="paper-check-form" onSubmit={apply}>
        <small>{money(available)} credit available · {money(balance)} due</small>
        {maximum > 0 && <label>Apply amount ($)
          <input name="amount" type="number" min="0.01" max={maximum / 100} step="0.01" defaultValue={(maximum / 100).toFixed(2)} required />
        </label>}
        <div className="paper-check-actions">
          {maximum > 0 && <button className="admin-button primary" disabled={busy}>Confirm credit</button>}
          <button type="button" className="admin-button" disabled={busy} onClick={() => setAvailable(null)}>Close</button>
        </div>
      </form>
    ))}
    {message && <small role="status">{message}</small>}
  </>;
}
