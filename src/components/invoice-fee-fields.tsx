"use client";

import { DEFAULT_INVOICE_FEE_NAME, MAX_INVOICE_FEE_PERCENT } from "@/lib/invoice-fee";

export type InvoiceFeeFieldsValue = { name: string; ratePercent: string };

export function InvoiceFeeFields({
  value, onChange,
}: {
  value: InvoiceFeeFieldsValue | null;
  onChange: (value: InvoiceFeeFieldsValue | null) => void;
}) {
  return (
    <fieldset className="invoice-fee-fields full-field">
      <legend>Invoice fee</legend>
      <label className="invoice-fee-toggle">
        <input
          type="checkbox"
          checked={value !== null}
          onChange={(event) => onChange(event.target.checked
            ? { name: DEFAULT_INVOICE_FEE_NAME, ratePercent: String(MAX_INVOICE_FEE_PERCENT) }
            : null)}
        />
        Add invoice fee
      </label>
      {value && (
        <div className="invoice-fee-inputs">
          <label>
            Fee name
            <input value={value.name} onChange={(event) => onChange({ ...value, name: event.target.value })} required maxLength={80} />
          </label>
          <label>
            Fee rate (%)
            <input type="number" min="0" max={MAX_INVOICE_FEE_PERCENT} step="0.01" value={value.ratePercent}
              onChange={(event) => onChange({ ...value, ratePercent: event.target.value })} required />
          </label>
        </div>
      )}
      <small>Applies once to the invoice subtotal, tax, and shipping. It is excluded from commission.</small>
    </fieldset>
  );
}
