"use client";

import { CreditCard, Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cardFeeCents, paymentRequirements } from "@/lib/invoice-terms";

type PaymentConfig = { enabled: boolean; apiLoginId: string; publicClientKey: string; scriptUrl: string; cardFeeChargingEnabled: boolean };
type AcceptResponse = { opaqueData?: { dataDescriptor: string; dataValue: string }; messages?: { resultCode?: string; message?: { text?: string }[] } };

declare global { interface Window { hiFiveManualInvoicePayment?: (response: AcceptResponse) => void } }

type Props = {
  invoiceId?: string;
  revision: string;
  guest?: { token: string; config: PaymentConfig };
  amount: number | null;
  amountPaid: number;
  paymentTerms: string;
  depositPercent: number;
  minimumInstallmentPercent: number;
  cardFeeRatePercent: number;
  payable: boolean;
  overdue: boolean;
  onPaid: (result: { message?: string; fullyPaid?: boolean }, status: number) => void;
};

export function BuyerInvoicePayment({ invoiceId, revision, guest, amount, amountPaid, paymentTerms,
  depositPercent, minimumInstallmentPercent, cardFeeRatePercent, payable, overdue, onPaid }: Props) {
  const [config, setConfig] = useState<PaymentConfig | null>(guest?.config ?? null);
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
  const [requestedPrincipal, setRequestedPrincipal] = useState("");
  const amountValid = !requestedPrincipal || (Number.isFinite(Number(requestedPrincipal)) &&
    Math.round(Number(requestedPrincipal) * 100) >= minimum && Math.round(Number(requestedPrincipal) * 100) <= balance);
  const principal = !requestedPrincipal || !amountValid ? minimum : Math.round(Number(requestedPrincipal) * 100);
  const fee = cardFeeCents(principal, Math.round(cardFeeRatePercent * 100), Boolean(config?.cardFeeChargingEnabled));
  const charge = principal + fee;
  const attempt = useRef("");
  const inFlight = useRef(false);
  useEffect(() => { if (guest) return; let active = true; void fetch("/api/buyer/payments/authorize-net/config", { cache: "no-store" }).then(async (response) => { if (active && response.ok) setConfig(await response.json()); }); return () => { active = false; }; }, [guest]);
  const process = useCallback(async (opaqueData: { dataDescriptor: string; dataValue: string }) => {
    if (inFlight.current) return;
    inFlight.current = true;
    attempt.current ||= crypto.randomUUID(); setSubmitting(true); setMessage("");
    try {
      const payment = { idempotencyKey: attempt.current, principalAmountCents: principal, expectedChargeCents: charge, opaqueData, revision };
      const response = await fetch(guest ? "/api/invoice-payment" : `/api/buyer/manual-invoices/${encodeURIComponent(invoiceId!)}/pay`, {
        method: "POST", cache: "no-store", credentials: guest ? "omit" : "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(guest ? { action: "pay", token: guest.token, payment } : payment),
      });
      const result = await response.json() as { message?: string; fullyPaid?: boolean };
      setMessage(result.message || (response.ok ? "Invoice paid." : "Payment could not be completed."));
      if (response.ok || (guest && [404, 409, 502].includes(response.status))) onPaid(result, response.status);
      else if (response.status !== 502 && response.status !== 409) {
        attempt.current = "";
        inFlight.current = false;
      }
    } catch { setMessage("The payment response could not be confirmed. Contact HiFive before trying again."); }
    finally { if (!inFlight.current) setSubmitting(false); }
  }, [invoiceId, onPaid, principal, charge, guest, revision]);
  const primePaymentHandler = () => {
    window.hiFiveManualInvoicePayment = (response) => {
      if (response.messages?.resultCode === "Error" || !response.opaqueData) {
        setMessage(response.messages?.message?.[0]?.text || "The secure card form could not tokenize this payment.");
        return;
      }
      void process(response.opaqueData);
    };
  };
  useEffect(() => { if (!config?.enabled || !config.scriptUrl) return; const existing = document.getElementById("authorize-net-manual-invoice"); if (existing) return; const script = document.createElement("script"); script.id = "authorize-net-manual-invoice"; script.src = config.scriptUrl; script.async = false; script.onerror = () => setMessage("The secure Authorize.net form could not be loaded."); document.body.appendChild(script); return () => { script.remove(); delete window.hiFiveManualInvoicePayment; }; }, [config]);
  return <div className="buyer-invoice-actions">
    {invoiceId && !guest && <a className="button dark" href={`/api/buyer/manual-invoices/${encodeURIComponent(invoiceId)}/pdf`} download><Download/>Invoice PDF</a>}
    {payable && config?.enabled ? <>
      <div className="buyer-installment-summary">
        <b>{overdue ? "Payment overdue" : paymentTerms === "NET_15" ? "Net 15 payment" : "Payment due"}</b>
        <small>Invoice balance: ${(balance / 100).toFixed(2)} · Minimum now: ${(minimum / 100).toFixed(2)}</small>
        {paymentTerms === "NET_15" && balance > minimum ? <label>Payment amount
          <input type="number" min={(minimum / 100).toFixed(2)} max={(balance / 100).toFixed(2)} step="0.01"
            placeholder={(minimum / 100).toFixed(2)} value={requestedPrincipal}
            onChange={(event) => setRequestedPrincipal(event.target.value)}/>
        </label> : null}
        {!amountValid && <small role="alert">Enter an amount between the minimum and balance.</small>}
        {fee > 0 ? <small>Credit-card fee ({cardFeeRatePercent.toFixed(2)}%): ${(fee / 100).toFixed(2)} · Total card charge: ${(charge / 100).toFixed(2)}</small> : null}
      </div>
      <button type="button" className="AcceptUI button primary" disabled={submitting || !amountValid} onClickCapture={primePaymentHandler} onPointerDown={primePaymentHandler} onFocus={primePaymentHandler} data-billingaddressoptions='{"show":true,"required":true}' data-apiloginid={config.apiLoginId} data-clientkey={config.publicClientKey} data-acceptuiformbtntxt={`Pay $${(charge / 100).toFixed(2)}`} data-acceptuiformheadertxt="Pay HiFive invoice" data-paymentoptions='{"showCreditCard":true,"showBankAccount":false}' data-responsehandler="hiFiveManualInvoicePayment"><CreditCard/>{submitting ? "Processing…" : `Pay $${(charge / 100).toFixed(2)}`}</button>
    </> : null}
    {message ? <small role="status">{message}</small> : null}
  </div>;
}
