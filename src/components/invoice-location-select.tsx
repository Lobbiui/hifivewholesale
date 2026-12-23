import { invoiceLocationAddress, type InvoiceLocation } from "@/lib/invoice-location";

export function InvoiceLocationSelect({ locations, value, onChange, disabled = false }: {
  locations: InvoiceLocation[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  if (!locations.length) return null;
  return (
    <label>
      Store location (Bill To)
      <select value={value} onChange={(event) => onChange(event.target.value)} required disabled={disabled}>
        {!value && <option value="">Choose a store location</option>}
        {locations.map((location) => (
          <option key={location.id} value={location.id}>
            {location.name} · {invoiceLocationAddress(location).join(", ")}
          </option>
        ))}
      </select>
    </label>
  );
}
