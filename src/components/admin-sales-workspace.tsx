"use client";

import { Download, FilePlus2, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sellingUnitLabel, normalizeSellingUnit, type SellingUnit } from "@/lib/selling-unit";
import { hdcpTaxProfiles, hdcpTaxProfileLabels, hdcpTaxValueLabels, type HdcpTaxProfile } from "@/lib/hdcp-tax";
import { InvoiceFeeFields, type InvoiceFeeFieldsValue } from "@/components/invoice-fee-fields";
import { RecordOfflinePayment } from "@/components/record-offline-payment";
import { ApplyAccountCredit } from "@/components/admin-account-credit";
import type { ShippingAddress } from "@/lib/order-shipping-address";

import { InvoiceLinkActions } from "@/components/invoice-link-actions";
import { InvoiceLocationSelect } from "@/components/invoice-location-select";
import { invoiceLocationOptions, selectedInvoiceLocationId, type InvoiceLocation } from "@/lib/invoice-location";

type Row = Record<string, unknown>;
type CatalogLine = {
  kind: "catalog";
  key: string;
  variantId: string;
  quantity: number;
  customPrice: string;
  savedPriceCents?: number;
};
type CustomLine = {
  kind: "custom";
  key: string;
  description: string;
  quantity: number;
  unitPrice: string;
  sellingUnit: SellingUnit;
  unitsPerCase: number;
  hdcpTaxProfile: HdcpTaxProfile | "";
  hdcpTaxValue: string;
};
type Line = CatalogLine | CustomLine;
const blankCatalogLine = (): CatalogLine => ({
  kind: "catalog", key: crypto.randomUUID(), variantId: "", quantity: 1, customPrice: "",
});
const blankCustomLine = (): CustomLine => ({
  kind: "custom", key: crypto.randomUUID(), description: "", quantity: 1, unitPrice: "",
  sellingUnit: "UNIT", unitsPerCase: 1, hdcpTaxProfile: "", hdcpTaxValue: "",
});
const text = (value: unknown) => String(value ?? "");
const number = (value: unknown) => Number(value ?? 0);
const money = (cents: unknown) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    number(cents) / 100,
  );

export function AdminSalesWorkspace({ editOrderId = "" }: { editOrderId?: string }) {
  const [data, setData] = useState<{
    role: string;
    profile: Row;
    customers: Row[];
    products: Row[];
    reps: Row[];
    invoices: Row[];
    cardFeeChargingEnabled: boolean;
  }>({
    role: "",
    profile: {},
    customers: [],
    products: [],
    reps: [],
    invoices: [],
    cardFeeChargingEnabled: false,
  });
  const [message, setMessage] = useState("Loading sales workspace…");
  const [customerId, setCustomerId] = useState("");
  const [storeLocationId, setStoreLocationId] = useState("");
  const [savedStoreLocation, setSavedStoreLocation] = useState<InvoiceLocation | null>(null);
  const [salesRepId, setSalesRepId] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editingOrderNumber, setEditingOrderNumber] = useState("");
  const [editingRevision, setEditingRevision] = useState("");
  const [editingBuyerOrder, setEditingBuyerOrder] = useState(false);
  const [originalFulfillment, setOriginalFulfillment] = useState("");
  const [originalShippingAddress, setOriginalShippingAddress] = useState<ShippingAddress | null>(null);
  const [fulfillmentMethod, setFulfillmentMethod] = useState("DELIVERY");
  const hasShippingAddress = fulfillmentMethod === "SHIP";
  const fulfillmentChanged = Boolean(editingId) && fulfillmentMethod !== originalFulfillment;
  const [purchaseOrder, setPurchaseOrder] = useState("");
  const [shipping, setShipping] = useState("0");
  const [notes, setNotes] = useState("");
  const [customerInvoiceNotes, setCustomerInvoiceNotes] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("DUE_IN_FULL");
  const [cardFeeRate, setCardFeeRate] = useState("");
  const [invoiceFee, setInvoiceFee] = useState<InvoiceFeeFieldsValue | null>(null);
  const [saving, setSaving] = useState(false);
  const invoiceForm = useRef<HTMLFormElement>(null);
  const [lines, setLines] = useState<Line[]>(() => [blankCatalogLine()]);
  const load = useCallback(async () => {
    const response = await fetch("/api/admin/manual-invoices", {
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.message || "Sales workspace could not be loaded.");
    setData(result);
    setCardFeeRate((current) => current || (result.cardFeeChargingEnabled ? "3" : "0"));
    setCustomerId((current) => current || text(result.customers?.[0]?.id));
    setMessage("");
    return result as { invoices: Row[] };
  }, []);
  const canCustomPrice =
    data.role !== "SALES_REP" || Boolean(data.profile.custom_pricing_enabled);
  const isInvoiceAdmin = data.role === "ADMIN" || data.role === "SUPER_ADMIN";
  const customerLocations = (data.customers.find((customer) => customer.id === customerId)
    ?.invoice_locations as InvoiceLocation[] | undefined) ?? [];
  const invoiceLocations = invoiceLocationOptions(customerLocations, savedStoreLocation);
  const invoiceLocationId = selectedInvoiceLocationId(invoiceLocations, storeLocationId);
  const replaceLine = (line: Line) => setLines((current) =>
    current.map((item) => item.key === line.key ? line : item),
  );
  const sortedProducts = useMemo(() => {
    const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
    return [...data.products].sort((left, right) =>
      collator.compare(
        `${text(left.product_name)} ${text(left.variant_name)}`,
        `${text(right.product_name)} ${text(right.variant_name)}`,
      ),
    );
  }, [data.products]);
  const selected = useMemo(
    () => new Map(data.products.map((row) => [text(row.variant_id), row])),
    [data.products],
  );
  const merchandise = lines.reduce((sum, line) => {
    if (line.kind === "custom") return sum + Math.round(Number(line.unitPrice) * 100) * line.quantity;
    const row = selected.get(line.variantId);
    const cents = line.customPrice
      ? Math.round(Number(line.customPrice) * 100)
      : line.savedPriceCents ?? number(row?.case_price_cents);
    return sum + cents * line.quantity;
  }, 0);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const shippingAddress = hasShippingAddress ? {
      line1: text(form.get("shippingLine1")),
      line2: text(form.get("shippingLine2")),
      city: text(form.get("shippingCity")),
      region: "TN",
      postalCode: text(form.get("shippingPostalCode")),
    } : undefined;
    if (!customerId || lines.some((line) => line.kind === "catalog" ? !line.variantId : !line.description.trim())) {
      setMessage("Choose a customer and complete every invoice line.");
      return;
    }
    const issueCustomerOrder = editingBuyerOrder &&
      ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "issue";
    if ((issueCustomerOrder || (editingId && !editingBuyerOrder)) &&
        !window.confirm(`Save changes to ${editingOrderNumber} and email the invoice to the customer?`)) return;
    setSaving(true);
    setMessage(editingBuyerOrder && !issueCustomerOrder ? "Saving order…" : editingId ? "Updating invoice…" : "Issuing invoice…");
    try {
      const response = await fetch("/api/admin/manual-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: editingId ? "update" : "create",
          ...(editingId ? { id: editingId, expectedRevision: editingRevision || undefined, issueCustomerOrder } : {}),
          customerId,
          invoiceLocationId: invoiceLocationId || undefined,
          salesRepId: salesRepId || null,
          fulfillmentMethod,
          ...(shippingAddress && (shippingAddress.line1 || shippingAddress.line2 || shippingAddress.city || shippingAddress.postalCode)
            ? { shippingAddress }
            : {}),
          purchaseOrder: form.get("purchaseOrder"),
          notes: form.get("notes"),
          customerInvoiceNotes: form.get("customerInvoiceNotes"),
          shippingCents: Math.round(Number(form.get("shipping") || 0) * 100),
          paymentTerms,
          cardFeeRatePercent: Number(cardFeeRate || 0),
          invoiceFee: isInvoiceAdmin ? invoiceFee && {
            name: invoiceFee.name, rateBps: Math.round(Number(invoiceFee.ratePercent) * 100),
          } : undefined,
          items: lines.map((line) => line.kind === "custom" ? {
            description: line.description,
            quantity: line.quantity,
            unitPriceCents: Math.round(Number(line.unitPrice) * 100),
            sellingUnit: line.sellingUnit,
            unitsPerCase: line.unitsPerCase,
            hdcpTaxProfile: line.hdcpTaxProfile,
            hdcpTaxValue: Number(line.hdcpTaxValue || 0),
          } : {
            variantId: line.variantId,
            quantity: line.quantity,
            customCasePriceCents: line.customPrice === "" ? null : Math.round(Number(line.customPrice) * 100),
          }),
        }),
      });
      const result = (await response.json()) as {
        message?: string;
        invoice?: { orderNumber: string };
        emailSent?: boolean;
        orderSaved?: boolean;
      };
      if (!response.ok) {
        setMessage(result.message || "The invoice could not be issued.");
        return;
      }
      const invoiceNumber = result.invoice?.orderNumber || editingOrderNumber || "Invoice";
      const emailMessage = result.orderSaved ? "" : result.emailSent ? "Customer email sent." : "Customer email could not be sent.";
      resetBuilder();
      const listRefreshed = await load().then(() => true, () => false);
      setMessage(`${invoiceNumber} ${result.orderSaved ? "saved" : issueCustomerOrder || !editingId ? "issued" : "updated"}. ${emailMessage}${listRefreshed ? "" : " Reload to refresh the list."}`);
    } catch {
      setMessage("Check the invoice list to confirm whether your changes were saved.");
    } finally {
      setSaving(false);
    }
  };
  const resetBuilder = () => {
    setEditingId("");
    setEditingOrderNumber("");
    setEditingRevision("");
    setEditingBuyerOrder(false);
    setOriginalFulfillment("");
    setOriginalShippingAddress(null);
    setCustomerId(text(data.customers[0]?.id));
    setStoreLocationId("");
    setSavedStoreLocation(null);
    setSalesRepId("");
    setFulfillmentMethod("DELIVERY");
    setPurchaseOrder("");
    setShipping("0");
    setNotes("");
    setCustomerInvoiceNotes("");
    setPaymentTerms("DUE_IN_FULL");
    setCardFeeRate(data.cardFeeChargingEnabled ? "3" : "0");
    setInvoiceFee(null);
    setLines([blankCatalogLine()]);
  };
  const editInvoice = useCallback((row: Row) => {
    const invoiceItems = Array.isArray(row.items) ? row.items as Row[] : [];
    setEditingId(text(row.id));
    const displayNumber = text(row.invoice_number) || text(row.order_number);
    setEditingOrderNumber(displayNumber);
    setEditingRevision(text(row.revision));
    const buyerOrder = row.order_source === "BUYER_CHECKOUT";
    setEditingBuyerOrder(buyerOrder);
    setOriginalFulfillment(text(row.fulfillment_method));
    setOriginalShippingAddress(row.shipping_address_json as ShippingAddress | null);
    setCustomerId(text(row.organization_id));
    const invoiceLocation = row.invoice_location_json as InvoiceLocation | null;
    setSavedStoreLocation(invoiceLocation ?? null);
    setStoreLocationId(invoiceLocation?.id ?? "");
    setSalesRepId(text(row.sales_rep_user_id));
    setFulfillmentMethod(text(row.fulfillment_method) || "DELIVERY");
    setPurchaseOrder(text(row.purchase_order_number));
    setShipping((number(row.shipping_cents) / 100).toFixed(2));
    setNotes(text(row.invoice_notes));
    setCustomerInvoiceNotes(text(row.customer_invoice_notes));
    setPaymentTerms(text(row.payment_terms) || "DUE_IN_FULL");
    setCardFeeRate((number(row.card_fee_rate_bps) / 100).toFixed(2));
    setInvoiceFee(row.invoice_fee_name ? {
      name: text(row.invoice_fee_name), ratePercent: (number(row.invoice_fee_rate_bps) / 100).toFixed(2),
    } : null);
    setLines(invoiceItems.length ? invoiceItems.map((item) => item.description ? ({
      ...blankCustomLine(), description: text(item.description), quantity: number(item.quantity),
      unitPrice: (number(item.unitPriceCents) / 100).toFixed(2), sellingUnit: normalizeSellingUnit(item.sellingUnit),
      unitsPerCase: number(item.unitsPerCase) || 1, hdcpTaxProfile: item.hdcpTaxProfile as HdcpTaxProfile,
      hdcpTaxValue: text(item.hdcpTaxValue),
    }) : ({
      ...blankCatalogLine(), variantId: text(item.variantId), quantity: Math.max(1, number(item.quantity)),
      savedPriceCents: item.savedPriceCents == null ? undefined : number(item.savedPriceCents),
      customPrice: item.customCasePriceCents == null ? "" : (number(item.customCasePriceCents) / 100).toFixed(2),
    })) : [blankCatalogLine()]);
    setMessage(buyerOrder
      ? `Editing customer order ${displayNumber}.`
      : `Editing ${displayNumber}. Saving will recalculate totals and notify the customer.`);
    window.setTimeout(() => invoiceForm.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }, []);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void load().then(result => {
        if (!active || !editOrderId) return;
        const order = result.invoices.find(row => row.id === editOrderId && row.can_edit);
        if (order) editInvoice(order);
        else setMessage("This order is unavailable for editing. Refresh Orders to check its status.");
      }).catch(error => { if (active) setMessage(error.message); });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [editInvoice, editOrderId, load]);
  const voidInvoice = async (id: string) => {
    if (!window.confirm("Void this unpaid invoice?")) return;
    const response = await fetch("/api/admin/manual-invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "void", id }),
    });
    const result = (await response.json()) as { message?: string };
    setMessage(
      response.ok
        ? "Invoice voided."
        : result.message || "Invoice could not be voided.",
    );
    if (response.ok) await load();
  };
  const commissionTotal = data.invoices.reduce(
    (sum, row) => sum + number(row.commission_earned_cents),
    0,
  );
  return (
    <>
      <div className="admin-section-head">
        <div>
          <span className="eyebrow">Assigned-account sales</span>
          <h2>INVOICES & COMMISSIONS.</h2>
          <p>
            Select an approved customer, build an invoice,
            and issue it by email. Paid invoices enter the normal order and
            fulfillment workflow.
          </p>
        </div>
        <button className="admin-button" onClick={() => void load()}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {message && <div className="gate-message">{message}</div>}
      <div className="gate-message invoice-retention-notice">
        <b>30-day invoice retention</b>
        <span>
          Issued invoice PDFs and payment links expire 30 days after issuance.
          Download invoices before expiration. Order, payment, tax, refund, and
          commission history remains in reporting.
        </span>
      </div>
      <div className="report-grid">
        <article>
          <FilePlus2 />
          <small>Issued invoices</small>
          <strong>{data.invoices.length}</strong>
          <span>
            {data.role === "SALES_REP" ? "Your assigned accounts" : "All staff"}
          </span>
        </article>
        <article>
          <FilePlus2 />
          <small>Earned commission</small>
          <strong>{money(commissionTotal)}</strong>
          <span>Merchandise only, earned after full payment</span>
        </article>
      </div>
      <form ref={invoiceForm} className="admin-card manual-invoice-form" onSubmit={submit}>
        <div className="admin-section-head">
          <div>
            <span className="eyebrow">{editingId ? "Edit unpaid invoice" : "Manual invoice builder"}</span>
            <h3>{editingId ? `EDIT ${editingOrderNumber}.` : "ISSUE A CUSTOMER INVOICE."}</h3>
          </div>
          {editingId ? <button type="button" className="admin-button" onClick={resetBuilder}><X/>Cancel edit</button> : null}
        </div>
        <div className="operations-form">
          <label>
            Customer
            <select
              value={customerId}
              onChange={(event) => {
                setCustomerId(event.target.value);
                setStoreLocationId("");
                setSavedStoreLocation(null);
                setOriginalShippingAddress(null);
              }}
              required
              disabled={editingBuyerOrder}
            >
              <option value="">Choose an approved customer</option>
              {data.customers.map((row) => (
                <option key={text(row.id)} value={text(row.id)}>
                  {text(row.display_name)} · {text(row.email)}
                </option>
              ))}
            </select>
          </label>
          <InvoiceLocationSelect locations={invoiceLocations} value={invoiceLocationId} onChange={setStoreLocationId} disabled={saving} />
          {data.role !== "SALES_REP" ? (
            <label>
              Commissioned sales rep
              <select
                value={salesRepId}
                onChange={(event) => setSalesRepId(event.target.value)}
              >
                <option value="">No commission / house account</option>
                {data.reps.map((row) => (
                  <option value={text(row.id)} key={text(row.id)}>
                    {text(row.display_name)} ·{" "}
                    {(number(row.commission_rate_bps) / 100).toFixed(2)}%
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Your commission rate
              <input
                value={`${(number(data.profile.commission_rate_bps) / 100).toFixed(2)}%`}
                disabled
              />
            </label>
          )}
          <label>
            Fulfillment
            <select name="fulfillmentMethod" value={fulfillmentMethod} onChange={(event) => {
              setFulfillmentMethod(event.target.value);
              if (editingId) setShipping("");
            }}>
              <option value="DELIVERY">Delivery</option>
              <option value="PICKUP" disabled={editingBuyerOrder && originalFulfillment !== "PICKUP"}>Pickup</option>
              <option value="SHIP">Ship</option>
            </select>
          </label>
          {hasShippingAddress && <Fragment key={customerId}>
            <label>Shipping street address{!editingBuyerOrder && !fulfillmentChanged ? " (optional)" : ""}
              <input name="shippingLine1" maxLength={100} required={editingBuyerOrder || fulfillmentChanged} defaultValue={originalShippingAddress?.line1} />
            </label>
            <label>Shipping address line 2 (optional)
              <input name="shippingLine2" maxLength={100} defaultValue={originalShippingAddress?.line2} />
            </label>
            <label>Shipping city in Tennessee
              <input name="shippingCity" maxLength={100} required={editingBuyerOrder || fulfillmentChanged} defaultValue={originalShippingAddress?.city} />
            </label>
            <label>Shipping ZIP code
              <input name="shippingPostalCode" inputMode="numeric" autoComplete="shipping postal-code" pattern="[0-9]{5}(-[0-9]{4})?" required={editingBuyerOrder || fulfillmentChanged} defaultValue={originalShippingAddress?.postalCode} />
            </label>
          </Fragment>}
          <label>
            Customer PO number
            <input name="purchaseOrder" maxLength={120} value={purchaseOrder} onChange={(event) => setPurchaseOrder(event.target.value)} />
          </label>
          <label>
            Shipping charge ($)
            <input
              name="shipping"
              type="number"
              min="0"
              step="0.01"
              required={fulfillmentChanged}
              value={shipping}
              onChange={(event) => setShipping(event.target.value)}
            />
          </label>
          <label>
            Payment terms
            <select value={paymentTerms} onChange={(event) => setPaymentTerms(event.target.value)}>
              <option value="DUE_IN_FULL">Due in full</option>
              <option value="NET_15">Net 15 · 50% down · 25% minimum installments</option>
            </select>
          </label>
          {data.cardFeeChargingEnabled && <label>
            Credit-card fee (%)
            <input type="number" min="0" max="3" step="0.01" value={cardFeeRate}
              disabled={!data.cardFeeChargingEnabled}
              onChange={(event) => setCardFeeRate(event.target.value)}/>
            <small>{data.cardFeeChargingEnabled
              ? "Applied only to approved card charges; excluded from commission."
              : "Locked at 0% until merchant-processor surcharge approval is configured."}</small>
          </label>}
          {isInvoiceAdmin && <InvoiceFeeFields value={invoiceFee} onChange={(value) => {
            setInvoiceFee(value);
            if (value) setCardFeeRate("0");
          }} />}
          <label className="full-field">
            Notes to customer
            <textarea name="customerInvoiceNotes" rows={3} maxLength={4000} value={customerInvoiceNotes}
              onChange={(event) => setCustomerInvoiceNotes(event.target.value)} placeholder="Appears on the invoice PDF" />
          </label>
          <label className="full-field">
            Internal invoice notes
            <textarea name="notes" rows={3} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </label>
        </div>
        <div className="manual-invoice-lines">
          <div className="manual-line-head">
            <b>Invoice items</b>
            <div className="manual-line-actions">
              <button type="button" className="admin-button"
                onClick={() => setLines((current) => [...current, blankCatalogLine()])}>
                <Plus />Add catalog item
              </button>
              {canCustomPrice && (
                <button type="button" className="admin-button" onClick={() => setLines((current) => {
                  if (current.length === 1 && current[0].kind === "catalog" && !current[0].variantId)
                    return [blankCustomLine()];
                  return [...current, blankCustomLine()];
                })}>
                  <Plus />Add custom item
                </button>
              )}
            </div>
          </div>
          {lines.map((line, index) => (
            <div className="manual-invoice-line" key={line.key}>
              {line.kind === "custom" ? <CustomLineFields line={line} onChange={replaceLine} /> : <>
              <label>
                Product / option
                <select
                  value={line.variantId}
                  onChange={(event) =>
                    setLines((current) =>
                      current.map((item) =>
                        item.key === line.key
                          ? { ...item, variantId: event.target.value, savedPriceCents: undefined }
                          : item,
                      ),
                    )
                  }
                  required
                >
                  <option value="">Choose product</option>
                  {sortedProducts.map((row) => (
                    <option
                      key={text(row.variant_id)}
                      value={text(row.variant_id)}
                    >
                      {text(row.product_name)} — {text(row.variant_name)} ·{" "}
                      {row.case_price_cents == null
                        ? "Price required"
                        : `${money(row.case_price_cents)} / ${sellingUnitLabel(row.selling_unit)}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {sellingUnitLabel(selected.get(line.variantId)?.selling_unit, line.quantity)}
                <input
                  type="number"
                  min="1"
                  max="999"
                  value={line.quantity}
                  onChange={(event) =>
                    setLines((current) =>
                      current.map((item) =>
                        item.key === line.key
                          ? {
                              ...item,
                              quantity: Math.max(1, Number(event.target.value)),
                            }
                          : item,
                      ),
                    )
                  }
                />
              </label>
              {canCustomPrice ? (
                <label>
                  Custom {sellingUnitLabel(selected.get(line.variantId)?.selling_unit)} price ($)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Use catalog price"
                    value={line.customPrice}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item) =>
                          item.key === line.key
                            ? { ...item, customPrice: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              ) : (
                <small>Catalog pricing enforced</small>
              )}
              </>}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove item ${index + 1}`}
                disabled={lines.length === 1}
                onClick={() =>
                  setLines((current) =>
                    current.filter((item) => item.key !== line.key),
                  )
                }
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
        <div className="manual-invoice-total">
          <span>Merchandise estimate</span>
          <strong>{money(merchandise)}</strong>
          <small>
            TN HDCP tax and shipping are recalculated whenever the invoice is
            issued or an unpaid invoice is updated. Commission is calculated only
            from this merchandise subtotal after the invoice is fully paid.
          </small>
        </div>
        <button className="admin-button primary" disabled={saving}>
          <FilePlus2 />
          {editingBuyerOrder ? "Save order changes" : editingId ? "Save changes & email customer" : "Issue invoice & email customer"}
        </button>
        {editingBuyerOrder && <button className="admin-button" value="issue" disabled={saving}>Save & issue invoice</button>}
      </form>
      <div className="admin-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Customer</th>
              <th>Sales rep</th>
              <th>Total</th>
              <th>Payment / balance</th>
              <th>Commission</th>
              <th>30-day document</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {data.invoices.map((row) => {
              const active = Boolean(row.invoice_available);
              const buyerOrder = row.order_source === "BUYER_CHECKOUT";
              return (
                <tr key={text(row.id)}>
                  <td>
                    <b>{text(row.invoice_number) || text(row.order_number)}</b>
                    <small>
                      {buyerOrder ? "Customer order" : text(row.invoice_status)} ·{" "}
                      {new Date(text(row.invoice_issued_at ?? row.submitted_at)).toLocaleString()}
                    </small>
                  </td>
                  <td>{text(row.customer)}</td>
                  <td>
                    {text(row.sales_rep) || "House account"}
                    <small>
                      {(number(row.commission_rate_bps) / 100).toFixed(2)}%
                    </small>
                  </td>
                  <td>{money(row.estimated_total_cents)}
                    {number(row.invoice_fee_cents) > 0 && <small>{text(row.invoice_fee_name)} · {money(row.invoice_fee_cents)}</small>}
                  </td>
                  <td>{text(row.payment_status)}<small>{money(row.amount_paid_cents)} paid · {money(Math.max(0,number(row.estimated_total_cents)-number(row.amount_paid_cents)))} remaining</small><small>{text(row.payment_terms)==="NET_15"?`Net 15 · due ${new Date(text(row.payment_due_at)).toLocaleDateString()}`:"Due in full"}</small></td>
                  <td>{money(row.commission_earned_cents)}</td>
                  <td>
                    {active ? (
                      <>
                        <a
                          className="admin-button invoice-download"
                          href={`/api/admin/invoices/${encodeURIComponent(text(row.id))}`}
                          download
                        >
                          <Download />
                          PDF
                        </a>
                        <small>
                          Expires{" "}
                          {new Date(
                            text(row.invoice_expires_at),
                          ).toLocaleDateString()}
                        </small>
                        {text(row.payment_status) === "UNPAID" ? (
                          <button
                            className="link-button"
                            onClick={() => void voidInvoice(text(row.id))}
                          >
                            Void
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <span className="admin-pill">{buyerOrder ? "Awaiting invoice" : "Expired / void"}</span>
                    )}
                  </td>
                  <td>
                    {Boolean(row.link_available) && <InvoiceLinkActions id={text(row.id)} />}
                    {Boolean(row.can_edit) ? <button type="button" className="admin-button" onClick={() => editInvoice(row)}><Pencil/>{buyerOrder ? "Edit order" : "Edit"}</button> : <small>Editing unavailable</small>}
                    {isInvoiceAdmin && <RecordOfflinePayment invoice={row} reload={load} />}
                    {isInvoiceAdmin && <ApplyAccountCredit invoice={row} reload={load} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CustomLineFields({ line, onChange }: { line: CustomLine; onChange: (line: CustomLine) => void }) {
  const hasTaxValue = line.hdcpTaxProfile !== "" && line.hdcpTaxProfile !== "NONE";
  const sellingUnit = sellingUnitLabel(line.sellingUnit);
  return (
    <div className="custom-invoice-item">
      <label className="full-field">
        Item description
        <input value={line.description} maxLength={160} required
          onChange={(event) => onChange({ ...line, description: event.target.value })} />
      </label>
      <label>
        Sold by
        <select value={line.sellingUnit} onChange={(event) => onChange({
          ...line, sellingUnit: normalizeSellingUnit(event.target.value), unitsPerCase: 1,
        })}>
          <option value="UNIT">Unit</option>
          <option value="CASE">Case</option>
        </select>
      </label>
      <label>
        Quantity
        <input type="number" min="1" max="999" required value={line.quantity || ""}
          onChange={(event) => onChange({ ...line, quantity: Number(event.target.value) })} />
      </label>
      <label>
        Price per {sellingUnit} ($)
        <input type="number" min="0" max="1000000" step="0.01" required value={line.unitPrice}
          onChange={(event) => onChange({ ...line, unitPrice: event.target.value })} />
      </label>
      {line.sellingUnit === "CASE" && (
        <label>
          Units per case
          <input type="number" min="1" max="100000" required value={line.unitsPerCase || ""}
            onChange={(event) => onChange({ ...line, unitsPerCase: Number(event.target.value) })} />
        </label>
      )}
      <label>
        TN HDCP tax treatment
        <select required value={line.hdcpTaxProfile} onChange={(event) => onChange({
          ...line, hdcpTaxProfile: event.target.value as CustomLine["hdcpTaxProfile"], hdcpTaxValue: "",
        })}>
          <option value="">Choose tax treatment</option>
          {hdcpTaxProfiles.map((profile) => (
            <option value={profile} key={profile}>
              {profile === "FIXED_PER_CASE" ? `Fixed amount per ${sellingUnit}` : hdcpTaxProfileLabels[profile]}
            </option>
          ))}
        </select>
      </label>
      {hasTaxValue && line.hdcpTaxProfile && (
        <label>
          {line.hdcpTaxProfile === "FIXED_PER_CASE" ? `Tax dollars per ${sellingUnit}` : hdcpTaxValueLabels[line.hdcpTaxProfile]}
          <input type="number" min="0" max="1000000" step="0.0001" required value={line.hdcpTaxValue}
            onChange={(event) => onChange({ ...line, hdcpTaxValue: event.target.value })} />
        </label>
      )}
    </div>
  );
}
