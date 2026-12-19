"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type Purchaser = {
  id: string;
  display_name: string;
  email: string;
  status: string;
  membership_role: string;
  login_retired_at: string | null;
};

export function AdminCustomerPurchasers({ accountId, approved }: { accountId: string; approved: boolean }) {
  const [purchasers, setPurchasers] = useState<Purchaser[]>([]);
  const [message, setMessage] = useState("");
  const [activationUrl, setActivationUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = `/api/admin/customers/${encodeURIComponent(accountId)}/purchasers`;

  const load = useCallback(async () => {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error("Purchasers could not be loaded.");
    const { purchasers } = await response.json() as { purchasers: Purchaser[] };
    setPurchasers(purchasers);
  }, [endpoint]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load().catch(error => setMessage(error.message)), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function createLink(data: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true);
    setMessage("");
    setActivationUrl("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json() as { message?: string; activationUrl?: string };
      if (!response.ok || !result.activationUrl) {
        setMessage(result.message ?? "The activation link could not be created.");
        return false;
      }
      setActivationUrl(result.activationUrl);
      await load().catch(() => setMessage("Refresh to see the updated purchaser list."));
      return true;
    } catch {
      setMessage("Refresh the purchaser list to confirm whether the invitation was saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    if (await createLink({ action: "invite", name: values.get("name"), email: values.get("email") })) form.reset();
  }

  return <section className="admin-card manual-invoice-form">
    <h3>Purchasers</h3>
    {message && <p role="status">{message}</p>}
    {activationUrl && <div className="gate-message activation-link">
      <b>Share this activation link within 7 days</b>
      <span>{activationUrl}</span>
      <button type="button" className="admin-button" onClick={() => {
        void navigator.clipboard.writeText(activationUrl).then(
          () => setMessage("Activation link copied."),
          () => setMessage("Select and copy the activation link above."),
        );
      }}>Copy activation link</button>
    </div>}
    {approved && <form className="paper-check-form" onSubmit={invite}>
      <label>Purchaser name<input name="name" required minLength={2} maxLength={160} /></label>
      <label>Purchaser email<input name="email" type="email" required maxLength={320} /></label>
      <div><button className="admin-button primary" disabled={busy}>Create purchaser invitation</button></div>
    </form>}
    {purchasers.length > 0 && <div className="payment-history">
      {purchasers.map(purchaser => <div key={purchaser.id}>
        <span><b>{purchaser.display_name}</b><small>{purchaser.email} · {purchaser.membership_role === "OWNER" ? "Primary contact" : "Purchaser"}</small></span>
        <span className="admin-pill">{purchaser.login_retired_at ? "Retired" : purchaser.status === "INVITED" ? "Invitation pending" : purchaser.status}</span>
        {approved && purchaser.membership_role === "BUYER" && purchaser.status === "INVITED" && !purchaser.login_retired_at &&
          <button className="admin-button" type="button" disabled={busy}
            onClick={() => void createLink({ action: "renew", purchaserId: purchaser.id })}>New activation link</button>}
      </div>)}
    </div>}
  </section>;
}
