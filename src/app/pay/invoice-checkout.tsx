"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, LockKeyhole, ShieldCheck } from "lucide-react";
import { BuyerInvoicePayment } from "@/components/buyer-invoice-payment";
import type { PayableInvoice } from "@/lib/payable-invoice";

const money = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const date = (value: string) => new Date(value).toLocaleDateString("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago",
});
const unavailable = "This invoice is unavailable for payment. If you still owe a balance, request a current link from HiFive Supply.";

function Address({ title, name, address, company }: { title: string; name: string; address: string[]; company?: string }) {
  return <section>
    <h2>{title}</h2>
    <strong>{name}</strong>
    {company && company !== name && <div>{company}</div>}
    {address.map((part, index) => <div key={index}>{part}</div>)}
  </section>;
}

function InvoiceDetail({ invoice }: { invoice: PayableInvoice }) {
  const rows = [
    ["Merchandise", invoice.subtotal], ["TN HDCP tax", invoice.hdcpTax],
    ...(invoice.salesTax ? [["Sales tax", invoice.salesTax]] as const : []),
    [invoice.method === "SHIP" ? "Shipping" : invoice.method === "PICKUP" ? "Pickup" : "Delivery", invoice.shipping],
    ...(invoice.invoiceFee ? [[invoice.invoiceFee.name, invoice.invoiceFee.cents]] as const : []),
    ["Invoice total", invoice.total],
    ...(invoice.paid > invoice.credit ? [["Prior payments", invoice.paid - invoice.credit]] as const : []),
    ...(invoice.credit ? [["Account credit applied", invoice.credit]] as const : []),
    ...(invoice.cardFeesPaid ? [["Card fees already paid", invoice.cardFeesPaid]] as const : []),
  ] as const;
  return <article className="pay-sheet">
    <div className="pay-heading">
      <h1>Invoice #{invoice.number}</h1>
      <span>{invoice.paid > 0 ? "Partially paid" : "Unpaid"}</span>
    </div>
    <p>Issued {date(invoice.issuedAt)}{invoice.purchaseOrder && <> · PO {invoice.purchaseOrder}</>}</p>
    <div className="pay-addresses">
      <Address title="Bill to" name={invoice.storeName || invoice.company} company={invoice.company} address={invoice.billTo} />
      {invoice.shipTo.length > 0 && <Address title="Ship to" name={invoice.shipTo[0]} address={invoice.shipTo.slice(1)} />}
    </div>
    <section className="pay-lines">
      <h2>Invoice items</h2>
      {invoice.items.map((item, index) => {
        const unit = item.unit === "UNIT" ? "unit" : "case";
        return <div key={index} className="pay-line">
          <div>
            <strong>{item.name}</strong>
            <div>{item.quantity} {unit}{item.quantity === 1 ? "" : "s"} × {money(item.price)}</div>
            {item.tax > 0 && <small>Includes {money(item.tax)} TN HDCP tax</small>}
          </div>
          <b>{money(item.subtotal + item.tax)}</b>
        </div>;
      })}
    </section>
    <dl className="pay-totals">
      {rows.map(([name, cents], index) => <div key={index}><dt>{name}</dt><dd>{money(cents)}</dd></div>)}
      <div><dt>Remaining balance</dt><dd>{money(invoice.balance)}</dd></div>
    </dl>
    {invoice.customerNotes && <section className="pay-notes"><h2>Notes from HiFive</h2>{invoice.customerNotes}</section>}
  </article>;
}

export function InvoiceCheckout() {
  const [invoice, setInvoice] = useState<(PayableInvoice & { token: string; overdue: boolean }) | null>(null);
  const [notice, setNotice] = useState("Opening your invoice…");
  const [paid, setPaid] = useState(false);
  const token = useRef("");
  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  const review = useCallback(async (receipt = "") => {
    const current = ++generation.current;
    const value = token.current;
    try {
      const response = await fetch("/api/invoice-payment", {
        method: "POST", headers: { "Content-Type": "application/json" },
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        body: JSON.stringify({ action: "view", token: value }),
      });
      const result = await response.json();
      if (generation.current !== current) return;
      if (!response.ok || !result.invoice) {
        setInvoice(null);
        setNotice(receipt || unavailable);
        return;
      }
      setInvoice({ ...result.invoice, token: value,
        overdue: result.invoice.terms === "NET_15" && Date.parse(result.invoice.dueAt) < Date.now() });
      setNotice(receipt);
    } catch {
      if (generation.current === current) {
        setInvoice(null);
        setNotice(receipt || "The invoice could not be loaded. Reopen your payment link to try again.");
      }
    }
  }, []);

  useEffect(() => {
    function openLink() {
      // Strip the fragment before loading the hosted card script. Never persist it in browser storage.
      const value = window.location.hash.slice(1);
      if (!value && token.current) return;
      window.history.replaceState(window.history.state, "", "/pay");
      token.current = value;
      setInvoice(null);
      setPaid(false);
      if (value) void review();
      else setNotice(unavailable);
    }
    const timer = window.setTimeout(openLink, 0);
    window.addEventListener("hashchange", openLink);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("hashchange", openLink);
      invalidate();
    };
  }, [invalidate, review]);

  useEffect(() => {
    if (!invoice) return;
    const clear = () => {
      generation.current++;
      setInvoice(null);
      setNotice(unavailable);
    };
    const expiry = window.setInterval(() => {
      if (Date.now() >= Date.parse(invoice.expiresAt)) clear();
    }, 1000);
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) void review(); };
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.clearInterval(expiry);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", onShow);
    };
  }, [invoice, review]);

  return <main className="pay-page">
    <header className="pay-brand">
      <div><Image src="/images/hifive-logo.png" width={56} height={56} alt="" unoptimized />HiFive Supply</div>
      <span><LockKeyhole size={16} /> Secure payment</span>
    </header>
    {invoice ? <div className="pay-layout">
      <InvoiceDetail invoice={invoice}/>
      <aside className="pay-panel">
        <h2>Balance due</h2>
        <strong>{money(invoice.balance)}</strong>
        <p>{invoice.terms === "NET_15" ? "Net 15" : "Due in full"} · Due {date(invoice.dueAt)}</p>
        {notice && <p role="status">{notice}</p>}
        {invoice.terms === "NET_15" && <p>{invoice.paid === 0
          ? `A ${invoice.depositBps / 100}% deposit is due now.`
          : `Each installment must cover ${invoice.minimumInstallmentBps / 100}% of the original total or the remaining balance, whichever is less.`}</p>}
        {!invoice.available ? <p role="alert">Some items are out of stock. Please contact HiFive before paying.</p>
          : !invoice.config.enabled ? <p role="alert">Online payment is currently unavailable. Please contact HiFive.</p>
          : <BuyerInvoicePayment key={invoice.revision} revision={invoice.revision}
              guest={{ token: invoice.token, config: invoice.config }}
              amount={invoice.total / 100} amountPaid={invoice.paid / 100}
              depositPercent={invoice.depositBps / 100} minimumInstallmentPercent={invoice.minimumInstallmentBps / 100}
              paymentTerms={invoice.terms} cardFeeRatePercent={invoice.cardFeeBps / 100}
              payable overdue={invoice.overdue}
              onPaid={(result, status) => {
                setInvoice(null);
                const message = result.message || "Check your invoice balance before retrying.";
                if (status === 201 && !result.fullyPaid) void review(message);
                else {
                  token.current = "";
                  setPaid(Boolean(result.fullyPaid));
                  setNotice(result.fullyPaid ? `HiFive invoice #${invoice.number} is paid in full.` : message);
                }
              }} />}
        <div className="pay-assurance"><ShieldCheck size={20}/>Card details are entered securely through Authorize.net.</div>
      </aside>
    </div> : <section className="pay-sheet pay-result" role="status">
      {paid && <CheckCircle2 size={42}/>}
      <h1>{paid ? "Payment received" : "Invoice payment"}</h1>
      <p>{notice}</p>
    </section>}
    <footer>Questions about your invoice? <a href="tel:+16158408105">(615) 840-8105</a></footer>
  </main>;
}
