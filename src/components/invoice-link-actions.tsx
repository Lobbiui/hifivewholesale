"use client";

import { useState } from "react";
import { Link2, Send } from "lucide-react";

export function InvoiceLinkActions({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [manualCopy, setManualCopy] = useState("");
  async function share(action: "copy" | "resend") {
    setBusy(true);
    setManualCopy("");
    setMessage("");
    try {
      const response = await fetch(`/api/admin/manual-invoices/${encodeURIComponent(id)}/payment-link`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) return setMessage(result.message || "Refresh the invoice list and try again.");
      if (action === "resend") return setMessage("Payment link emailed to the invoice contact.");
      try {
        await navigator.clipboard.writeText(result.url);
        setMessage("Payment link copied.");
      } catch {
        setManualCopy(result.url);
        setMessage("Select the link below and copy it.");
      }
    } catch {
      setMessage("Could not confirm the request. Refresh before trying again.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="invoice-link-actions">
    <button className="admin-button" type="button" disabled={busy} onClick={() => void share("copy")}><Link2 />Copy payment link</button>
    <button className="admin-button" type="button" disabled={busy} onClick={() => void share("resend")}><Send />Resend payment link</button>
    <small role="status">{message}</small>
    {manualCopy && <input readOnly aria-label="Private payment link" value={manualCopy} onFocus={(event) => event.target.select()} />}
  </div>;
}
