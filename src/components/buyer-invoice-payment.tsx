"use client";

import { CreditCard, Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { paymentRequirements } from "@/lib/invoice-terms";

type PaymentConfig = { enabled: boolean; apiLoginId: string; publicClientKey: string; scriptUrl: string; cardFeeChargingEnabled: boolean };
type AcceptResponse = { opaqueData?: { dataDescriptor: string; dataValue: string }; messages?: { resultCode?: string; message?: { text?: string }[] } };

declare global { interface Window { hiFiveManualInvoicePayment?: (response: AcceptResponse) => void } }

type Props = {
  invoiceId: string;
  amount: number | null;
  amountPaid: number;
  paymentTerms: string;
  depositPercent: number;
  minimumInstallmentPercent: number;
  cardFeeRatePercent: number;
  payable: boolean;
  overdue: boolean;
  onPaid: () => void;
};

export function BuyerInvoicePayment({ invoiceId, amount, amountPaid, paymentTerms,
  depositPercent, minimumInstallmentPercent, cardFeeRatePercent, payable, overdue, onPaid }: Props) {
  const [config, setConfig] = useState<PaymentConfig | null>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const total = Math.round((amount ?? 0) * 100);
  const paid = Math.round(amountPaid * 100);
  const { balanceCents: balance, minimumCents: minimum } = paymentRequirements({
    totalCents: total,
    paidCents: paid,
    terms: paymentTerms === "NET_15" ? "NET_15" : "DUE_IN_FULL",
    depositBps: Math.round(depositPercent * 100),
    minimumInstallmentBps: Math.round(minimumInstallmentPercent * 100),
  });
  const [requestedPrincipal, setRequestedPrincipal] = useState<number | null>(null);
  const principal = requestedPrincipal === null
    ? minimum
    : Math.min(balance, Math.max(minimum, requestedPrincipal));
  const fee = config?.cardFeeChargingEnabled
    ? Math.round(principal * cardFeeRatePercent / 100) : 0;
  const charge = principal + fee;
  const attempt = useRef("");
  useEffect(() => { let active = true; void fetch("/api/buyer/payments/authorize-net/config", { cache: "no-store" }).then(async (response) => { if (active && response.ok) setConfig(await response.json()); }); return () => { active = false; }; }, []);
  const process = useCallback(async (opaqueData: { dataDescriptor: string; dataValue: string }) => {
    attempt.current ||= crypto.randomUUID(); setSubmitting(true); setMessage("");
    try {
      const response = await fetch(`/api/buyer/manual-invoices/${encodeURIComponent(invoiceId)}/pay`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotencyKey: attempt.current, principalAmountCents: principal, opaqueData }) });
      const result = await response.json() as { message?: string };
      setMessage(result.message || (response.ok ? "Invoice paid." : "Payment could not be completed."));
      if (response.ok) onPaid(); else if (response.status !== 502 && response.status !== 409) attempt.current = "";
    } catch { setMessage("The payment response could not be confirmed. Contact HiFive before trying again."); }
    finally { setSubmitting(false); }
  }, [invoiceId, onPaid, principal]);
  const primePaymentHandler = () => {
    window.hiFiveManualInvoicePayment = (response) => {
      if (response.messages?.resultCode === "Error" || !response.opaqueData) {
        setMessage(response.messages?.message?.[0]?.text || "The secure card form could not tokenize this payment.");
        return;
      }
      void process(response.opaqueData);
    };
  };
  useEffect(() => { if (!config?.enabled || !config.scriptUrl) return; const existing = document.getElementById("authorize-net-manual-invoice"); if (existing) return; const script = document.createElement("script"); script.id = "authorize-net-manual-invoice"; script.src = config.scriptUrl; script.async = false; script.onerror = () => setMessage("The secure Authorize.net form could not be loaded."); document.body.appendChild(script); }, [config]);
  return <div className="buyer-invoice-actions">
    <a className="button dark" href={`/api/buyer/manual-invoices/${encodeURIComponent(invoiceId)}/pdf`} download><Download/>Invoice PDF</a>
    {payable && config?.enabled ? <>
      <div className="buyer-installment-summary">
        <b>{overdue ? "Payment overdue" : paymentTerms === "NET_15" ? "Net 15 payment" : "Payment due"}</b>
        <small>Invoice balance: ${(balance / 100).toFixed(2)} · Minimum now: ${(minimum / 100).toFixed(2)}</small>
        {paymentTerms === "NET_15" && balance > minimum ? <label>Payment amount
          <input type="number" min={(minimum / 100).toFixed(2)} max={(balance / 100).toFixed(2)} step="0.01"
            value={(principal / 100).toFixed(2)}
            onChange={(event) => setRequestedPrincipal(Math.round(Number(event.target.value || 0) * 100))}/>
        </label> : null}
        {fee > 0 ? <small>Credit-card fee ({cardFeeRatePercent.toFixed(2)}%): ${(fee / 100).toFixed(2)} · Total card charge: ${(charge / 100).toFixed(2)}</small> : null}
      </div>
      <button type="button" className="AcceptUI button primary" disabled={submitting} onPointerDown={primePaymentHandler} onFocus={primePaymentHandler} data-billingaddressoptions='{"show":true,"required":true}' data-apiloginid={config.apiLoginId} data-clientkey={config.publicClientKey} data-acceptuiformbtntxt={`Pay $${(charge / 100).toFixed(2)}`} data-acceptuiformheadertxt="Pay HiFive invoice" data-paymentoptions='{"showCreditCard":true,"showBankAccount":false}' data-responsehandler="hiFiveManualInvoicePayment"><CreditCard/>{submitting ? "Processing…" : `Pay $${(charge / 100).toFixed(2)}`}</button>
    </> : null}
    {message ? <small>{message}</small> : null}
  </div>;
}
