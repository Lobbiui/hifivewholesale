"use client";
import { FormEvent,useCallback,useEffect,useState } from "react";
import { ChevronDown,Download,ExternalLink,Gift,Globe2,Mail,PackageCheck,Plus,Tag,Trash2,Truck,Upload } from "lucide-react";
import { AdminCustomerAccounts } from "@/components/admin-customer-accounts";
import { AdminSalesReports } from "@/components/admin-sales-reports";
import { canIssueDeliveryInvoice, requiresFulfillmentQuote } from "@/lib/delivery-quote";
import { shippingAddressLines, type ShippingAddress } from "@/lib/order-shipping-address";
import { InvoiceFeeFields, type InvoiceFeeFieldsValue } from "@/components/invoice-fee-fields";
import { RecordOfflinePayment } from "@/components/record-offline-payment";
import { ApplyAccountCredit } from "@/components/admin-account-credit";
import { offlinePaymentLabels } from "@/lib/offline-payment";
import { InvoiceLocationSelect } from "@/components/invoice-location-select";
import { invoiceLocationAddress, invoiceLocationOptions, selectedInvoiceLocationId, type InvoiceLocation } from "@/lib/invoice-location";
type Row=Record<string,unknown>;type Data={orders:Row[];customers:Row[];brands:Row[];loyalty:Row|null;promotions:Row[];blogs:Row[];distributors:Row[];tiers:Row[];markets:Row[];emails:Row[];contacts:Row[]};
const empty:Data={orders:[],customers:[],brands:[],loyalty:null,promotions:[],blogs:[],distributors:[],tiers:[],markets:[],emails:[],contacts:[]};
function useOperations(){const [data,setData]=useState<Data>(empty),[message,setMessage]=useState("Loading…");const load=useCallback(async()=>{const response=await fetch("/api/admin/operations",{cache:"no-store"});const result=await response.json() as Data;if(!response.ok)throw new Error();setData(result);setMessage("")},[]);useEffect(()=>{const initial=window.setTimeout(()=>void load().catch(()=>setMessage("Operational records could not be loaded.")),0);return()=>window.clearTimeout(initial)},[load]);const mutate=async(payload:Row)=>{const response=await fetch("/api/admin/operations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});if(!response.ok){setMessage("The change could not be saved.");return false}setMessage("Saved.");await load();return true};return{data,message,mutate,load}}
function Head({eyebrow,title,copy}:{eyebrow:string;title:string;copy:string}){return <div className="admin-section-head"><div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2><p>{copy}</p></div></div>}
const text=(value:unknown)=>String(value??"");const date=(value:unknown)=>value?new Date(String(value)).toLocaleString():"—";const money=(value:unknown)=>value==null?"Pending":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(Number(value)/100);
const approvedOfflinePayment = (payment: Row) =>
  (payment.provider === "PAPER_CHECK" || payment.provider === "CASH") && payment.status === "APPROVED";
const paymentLabels: Record<string, string> = { ...offlinePaymentLabels, ACCOUNT_CREDIT: "Account credit" };
export function LiveOrders({editOrder}:{editOrder:(id:string)=>void}){
  const {data,message,mutate,load}=useOperations();
  const [expanded,setExpanded]=useState("");
  const locationsByCustomer = new Map(data.customers.map((customer) => [customer.id, customer.invoice_locations as InvoiceLocation[]]));
  const note=(row:Row)=>{const value=window.prompt("Internal order note",text(row.latest_note));if(value?.trim())void mutate({action:"order_note",id:row.id,note:value.trim()})};
  return <>
    <Head eyebrow="Orders & fulfillment" title="EVERY ORDER. ONE FLOW." copy="Manage order review, UPS shipments, direct delivery, pickup, buyer notifications, and proof of delivery."/>
    {message&&<div className="gate-message">{message}</div>}
    <div className="gate-message invoice-retention-notice"><b>30-day internal invoice retention</b><span>Internal customer invoices are deleted after 30 days. Download invoices before their expiration date for bookkeeping. Order, payment, refund, and audit history remains available in reporting.</span></div>
    <div className="admin-table-wrap fulfillment-table"><table><thead><tr><th>Order / invoice</th><th>Customer</th><th>Quantity</th><th>Total</th><th>Payment</th><th>Order status</th><th>Shipment</th><th>Manage</th></tr></thead><tbody>{data.orders.map(row=><FragmentOrder key={text(row.id)} row={row} locations={locationsByCustomer.get(row.organization_id) ?? []} open={expanded===text(row.id)} toggle={()=>setExpanded(current=>current===text(row.id)?"":text(row.id))} mutate={mutate} note={note} reload={load} editOrder={()=>editOrder(text(row.id))}/>)}</tbody></table></div>
  </>
}

function FragmentOrder({row,locations,open,toggle,mutate,note,reload,editOrder}:{row:Row;locations:InvoiceLocation[];open:boolean;toggle:()=>void;mutate:(payload:Row)=>Promise<boolean>;note:(row:Row)=>void;reload:()=>Promise<void>;editOrder:()=>void}){
  const payments = Array.isArray(row.payment_transactions) ? row.payment_transactions as Row[] : [];
  const offlinePayment = payments.find(approvedOfflinePayment);
  return <>
    <tr>
      <td><b>{text(row.invoice_number)||text(row.order_number)}</b><small>{date(row.submitted_at)} · PO {text(row.purchase_order_number)||"—"}</small></td>
      <td>{text(row.customer)}<small>{text(row.contact_email)}</small></td>
      <td>{text(row.cases)}</td><td>{money(row.estimated_total_cents)}<small>{money(row.subtotal_cents)} merchandise · {money(row.hdcp_tax_cents)} TN HDCP tax{Number(row.shipping_cents??0)>0?` · ${money(row.shipping_cents)} shipping`:""}</small>
        {Number(row.invoice_fee_cents) > 0 && <small>{text(row.invoice_fee_name)} · {money(row.invoice_fee_cents)}</small>}
      </td><td><b>{text(row.payment_status).replaceAll("_"," ")||"UNPAID"}</b><small>{text(row.payment_account_type)} {text(row.payment_masked_account)}</small>
        {offlinePayment && <button type="button" className="link-button" onClick={toggle} aria-expanded={open}>{offlinePayment.provider === "CASH" ? "Review cash payment" : "Review paper check"}</button>}
      </td>
      <td><select value={text(row.state)} onChange={event=>void mutate({action:"order_status",id:row.id,state:event.target.value})}><option>SUBMITTED_FOR_REVIEW</option><option>PRICING_REVIEW</option><option>READY_FOR_CHECKOUT</option><option>CONVERTED</option><option>DECLINED</option></select></td>
      <td><b>{text(row.shipping_status).replaceAll("_"," ")||"Not scheduled"}</b><small>{text(row.shipping_method).replaceAll("_"," ")||text(row.fulfillment_method)}</small></td>
      <td>{row.can_edit?<button className="admin-button" type="button" onClick={editOrder}>Edit order</button>:null}<button className="admin-button fulfillment-manage" onClick={toggle} aria-expanded={open}>Fulfillment <ChevronDown className={open?"rotate":""}/></button>{row.invoice_available?<a className="link-button invoice-download-link" href={`/api/admin/invoices/${encodeURIComponent(text(row.id))}`} download><Download/>Invoice PDF</a>:<small>Invoice expired</small>}<button className="link-button" onClick={()=>note(row)}>{text(row.latest_note)||"Add note"}</button></td>
    </tr>
    {open?<tr className="fulfillment-editor-row"><td colSpan={8}><PaymentManager row={row} reload={reload}/><DeliveryInvoiceIssuer row={row} locations={locations} reload={reload}/><FulfillmentEditor row={row} reload={reload}/></td></tr>:null}
  </>
}

function PaymentManager({ row, reload }: { row: Row; reload: () => Promise<void> }) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const paid = Number(row.amount_paid_cents ?? 0);
  const refunded = Number(row.amount_refunded_cents ?? 0);
  const status = text(row.payment_status) || "UNPAID";
  const transactions = Array.isArray(row.payment_transactions) ? row.payment_transactions as Row[] : [];
  const charge = transactions.find(item =>
    item.provider === "AUTHORIZE_NET" && item.operation === "CHARGE" &&
    item.status === "APPROVED" && item.transactionId
  );
  const cardRefunded = charge ? transactions
    .filter(item => item.referenceTransactionId === charge.transactionId &&
      item.provider === "AUTHORIZE_NET" && item.status === "APPROVED" &&
      (item.operation === "REFUND" || item.operation === "VOID"))
    .reduce((total, item) => total + Number(item.principalCents), 0) : 0;
  const refundable = Math.min(paid - refunded, Number(charge?.principalCents ?? 0) - cardRefunded);
  const canVoid = status === "PAID" && refundable === paid && !transactions.some(approvedOfflinePayment);
  const canReverseOfflinePayment = status === "PAID" && row.invoice_status === "PAID" &&
    row.order_source === "MANUAL_INVOICE" && row.state !== "DECLINED" && refunded === 0;

  async function act(action: "VOID" | "REFUND") {
    let amountCents: number | undefined;
    if (action === "VOID") {
      if (!window.confirm(`Void the unsettled Authorize.net transaction for ${text(row.order_number)}?`)) return;
    } else {
      const maximum = (refundable / 100).toFixed(2);
      const value = window.prompt(`Card refund amount in dollars. Maximum ${maximum}`, maximum);
      if (value === null) return;
      amountCents = Math.round(Number(value) * 100);
      if (!Number.isFinite(amountCents) || amountCents < 1 || amountCents > refundable) {
        setNotice("Enter a valid refund amount within the card balance.");
        return;
      }
      if (!window.confirm(`Submit a live card refund of ${money(amountCents)}?`)) return;
    }
    await submitPaymentAction({ action, ...(amountCents ? { amountCents } : {}) });
  }

  function undoOfflinePayment(payment: Row) {
    const invoiceNumber = text(row.invoice_number) || text(row.order_number);
    const cash = payment.provider === "CASH";
    const label = cash ? "cash payment" : "paper check";
    if (window.confirm(`Undo the ${money(payment.amountCents)} ${label} entry for invoice ${invoiceNumber}? Confirm this entry was recorded by mistake.`))
      void submitPaymentAction({ action: cash ? "REVERSE_CASH" : "REVERSE_CHECK", paymentId: payment.id });
  }

  async function submitPaymentAction(payload: Row) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/admin/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, orderId: row.id }),
      });
      const result = await response.json() as { message?: string };
      setNotice(result.message || "Payment action completed.");
      if (response.ok) await reload();
    } catch {
      setNotice("Refresh the order to confirm the payment status.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="payment-manager">
    <div>
      <span className="eyebrow">Payments</span>
      <h3>{status.replaceAll("_", " ")}</h3>
      <p>{money(paid)} paid · {money(refunded)} returned</p>
      {row.payment_provider_reference ? <small>{text(row.payment_account_type)} {text(row.payment_masked_account)} · Transaction {text(row.payment_provider_reference)}</small> : null}
    </div>
    {notice && <div className="gate-message" role="status">{notice}</div>}
    {transactions.length > 0 && <div className="payment-history">
      {transactions.map(item => <div key={text(item.id)}>
        <span>
          <b>{paymentLabels[text(item.provider)] ?? text(item.operation)}</b> · {money(item.amountCents)}
          <small>{date(item.createdAt)} · {text(item.message)}</small>
        </span>
        <div className="paper-check-actions">
          <span className="admin-pill">{text(item.status)}{item.transactionId ? ` · ${text(item.transactionId)}` : ""}</span>
          {canReverseOfflinePayment && approvedOfflinePayment(item) && <button type="button" className="admin-button" disabled={busy} onClick={() => undoOfflinePayment(item)}>{item.provider === "CASH" ? "Undo cash payment" : "Undo paper check"}</button>}
        </div>
      </div>)}
    </div>}
    <RecordOfflinePayment invoice={row} reload={reload} />
    <ApplyAccountCredit invoice={row} reload={reload} />
    {refundable > 0 && status !== "VOIDED" && <div className="fulfillment-actions">
      {canVoid && <button type="button" className="admin-button danger" disabled={busy} onClick={() => void act("VOID")}>Void unsettled payment</button>}
      <button type="button" className="admin-button" disabled={busy} onClick={() => void act("REFUND")}>Refund payment</button>
    </div>}
  </section>;
}
function DeliveryInvoiceIssuer({row,locations,reload}:{row:Row;locations:InvoiceLocation[];reload:()=>Promise<void>}){
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [invoiceFee,setInvoiceFee]=useState<InvoiceFeeFieldsValue | null>(null);
  const [storeLocationId,setStoreLocationId]=useState("");
  const savedLocation = row.invoice_location_json as InvoiceLocation | null;
  const invoiceLocations = invoiceLocationOptions(locations, savedLocation);
  const invoiceLocationId = selectedInvoiceLocationId(invoiceLocations, storeLocationId || savedLocation?.id || "");
  const fulfillmentMethod = text(row.fulfillment_method);
  if (!requiresFulfillmentQuote(fulfillmentMethod)) return null;
  const shipping = fulfillmentMethod === "SHIP";
  const chargeLabel = shipping ? "shipping" : "delivery";
  const address = row.shipping_address_json as ShippingAddress | null | undefined;
  const issued = text(row.order_source) === "MANUAL_INVOICE";
  const eligible = canIssueDeliveryInvoice({
    fulfillmentMethod,
    orderSource: text(row.order_source),
    paymentStatus: text(row.payment_status),
    state: text(row.state),
  });
  if (!eligible && !issued && !address) return null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const shippingCents = Math.round(Number(form.get("fulfillmentCharge")) * 100);
    if (!Number.isFinite(shippingCents) || shippingCents < 0) {
      setNotice(`Enter a valid ${chargeLabel} charge.`);
      return;
    }
    if (!window.confirm(`Issue the final ${chargeLabel} invoice for ${text(row.order_number)}? The buyer can pay it from their account.`)) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/admin/delivery-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: row.id, shippingCents, notes: form.get("invoiceNotes"),
          invoiceLocationId: invoiceLocationId || undefined,
          customerInvoiceNotes: form.get("customerInvoiceNotes"),
          invoiceFee: invoiceFee && { name: invoiceFee.name, rateBps: Math.round(Number(invoiceFee.ratePercent) * 100) },
        }),
      });
      const result = await response.json() as { message?: string; emailSent?: boolean; invoice?: { orderNumber: string; totalCents: number } };
      if (!response.ok || !result.invoice) {
        setNotice(result.message || `The ${chargeLabel} invoice could not be issued.`);
        return;
      }
      const emailNotice = result.emailSent ? "Buyer email sent." : "Buyer email could not be sent. The invoice is available in their account.";
      setNotice(`Invoice ${result.invoice.orderNumber} issued for ${money(result.invoice.totalCents)}. ${emailNotice}`);
      await reload();
    } catch {
      setNotice("Refresh the order to confirm whether the invoice was issued.");
    } finally {
      setBusy(false);
    }
  };
  return <section className="delivery-invoice-issuer">
    <div>
      <span className="eyebrow">{shipping ? "Shipping quote & payment" : "Delivery quote & payment"}</span>
      <h3>{issued ? "Final invoice issued" : eligible ? `Confirm ${chargeLabel} cost` : "Shipping request"}</h3>
      {issued && <p>Invoice total is {money(row.estimated_total_cents)}, including {money(row.shipping_cents)} for {chargeLabel}.</p>}
      {issued && savedLocation && <p><strong>Bill to</strong><br />{savedLocation.name}<br />{invoiceLocationAddress(savedLocation).join(", ")}</p>}
      {shipping && address && (
        <p><strong>Ship to</strong>{shippingAddressLines(address).map((line, index) => <span key={index}><br />{line}</span>)}</p>
      )}
    </div>
    {notice && <div className="gate-message" role="status">{notice}</div>}
    {eligible && <form className="delivery-invoice-form" onSubmit={submit}>
      <InvoiceLocationSelect locations={invoiceLocations} value={invoiceLocationId} onChange={setStoreLocationId} disabled={busy} />
      <label>Customer {chargeLabel} charge ($)<input name="fulfillmentCharge" type="number" min="0" max="100000" step="0.01" required placeholder="0.00" /></label>
      <label>Notes to customer<textarea name="customerInvoiceNotes" maxLength={4000} placeholder="Appears on the invoice PDF" /></label>
      <label className="full-field">Internal invoice notes<textarea name="invoiceNotes" maxLength={4000} /></label>
      <InvoiceFeeFields value={invoiceFee} onChange={setInvoiceFee} />
      <button className="admin-button primary" disabled={busy}><Truck />{busy ? "Issuing…" : "Issue final invoice"}</button>
    </form>}
  </section>
}

function FulfillmentEditor({row,reload}:{row:Row;reload:()=>Promise<void>}){
  const [notice,setNotice]=useState("");
  const [saving,setSaving]=useState(false);
  const [method,setMethod]=useState(text(row.shipping_method)||"UPS");
  const [status,setStatus]=useState(text(row.shipping_status)||"PROCESSING");
  const save=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();setSaving(true);setNotice("");const form=new FormData(event.currentTarget);
    const response = await fetch("/api/admin/fulfillments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: row.id,
        method,
        status,
        trackingNumber: text(form.get("trackingNumber")),
        serviceLevel: form.get("serviceLevel"),
        packageCount: Number(form.get("packageCount")),
        shippingCost: form.get("shippingCost") === "" ? null : Number(form.get("shippingCost")),
        estimatedDeliveryDate: form.get("estimatedDeliveryDate"),
        driverNotes: form.get("driverNotes"),
        customerNotes: form.get("customerNotes"),
      }),
    });
    const result=await response.json() as {message?:string;notification?:string};setSaving(false);
    if(!response.ok){setNotice(result.message||"Fulfillment could not be saved.");return}
    setNotice(result.notification==="sent"?"Saved and customer email sent.":result.notification==="configuration_required"?"Saved. Connect the email service before customer notifications can be delivered.":result.notification==="delivery_failed"?"Saved, but the customer email could not be delivered. Check Operations for details.":"Fulfillment saved.");await reload();
  };
  const uploadProof=async(file:File|null)=>{if(!file)return;setNotice("Uploading proof…");const form=new FormData();form.set("orderId",text(row.id));form.set("file",file);const response=await fetch("/api/admin/fulfillments/proof",{method:"POST",body:form});const result=await response.json() as {message?:string};if(!response.ok){setNotice(result.message||"Proof could not be uploaded.");return}setNotice("Proof of delivery uploaded.");await reload()};
  const removeProof=async()=>{if(!window.confirm("Remove this proof of delivery?"))return;const response=await fetch(`/api/admin/fulfillments/proof?orderId=${encodeURIComponent(text(row.id))}`,{method:"DELETE"});if(response.ok){setNotice("Proof removed.");await reload()}};
  const initialDate=row.estimated_delivery_date?new Date(String(row.estimated_delivery_date)).toISOString().slice(0,10):"";
  return <form className="fulfillment-editor" onSubmit={save}>
    <div className="fulfillment-editor-head"><div><Truck/><span><b>{text(row.order_number)}</b><small>Manual shipping and delivery control</small></span></div>{text(row.last_notified_status)?<span className="admin-pill">Buyer notified: {text(row.last_notified_status).replaceAll("_"," ")}</span>:null}</div>
    {notice?<div className="gate-message">{notice}</div>:null}
    <div className="fulfillment-fields">
      <label>Method<select value={method} onChange={event=>setMethod(event.target.value)}><option value="UPS">UPS</option><option value="DIRECT_DELIVERY">Direct Delivery</option><option value="PICKUP">Pickup</option></select></label>
      <label>Status<select value={status} onChange={event=>setStatus(event.target.value)}><option value="PROCESSING">Processing</option><option value="READY_TO_SHIP">Ready to ship</option><option value="SHIPPED">Shipped</option><option value="OUT_FOR_DELIVERY">Out for delivery</option><option value="DELIVERED">Delivered</option><option value="DELIVERY_EXCEPTION">Delivery exception</option></select></label>
      <label>UPS tracking number<input name="trackingNumber" defaultValue={text(row.tracking_number)} disabled={method!=="UPS"} placeholder="1Z…"/></label>
      <label>Service level<input name="serviceLevel" defaultValue={text(row.service_level)} placeholder={method==="UPS"?"UPS Ground":"Local route"}/></label>
      <label>Packages<input name="packageCount" type="number" min="1" max="999" defaultValue={Number(row.package_count??1)}/></label>
      <label>Fulfillment cost <small>(internal)</small><input name="shippingCost" type="number" min="0" step="0.01" defaultValue={row.shipping_cost_cents==null?"":Number(row.shipping_cost_cents)/100}/></label>
      <label>Estimated delivery<input name="estimatedDeliveryDate" type="date" defaultValue={initialDate}/></label>
      <label className="fulfillment-wide">Customer message<textarea name="customerNotes" defaultValue={text(row.customer_notes)} placeholder="Visible to the buyer and included in status emails."/></label>
      <label className="fulfillment-wide">Internal driver / delivery notes<textarea name="driverNotes" defaultValue={text(row.driver_notes)} placeholder="Admin-only receiving instructions, driver, or exception details."/></label>
    </div>
    <div className="fulfillment-actions"><button className="admin-button primary" disabled={saving}><PackageCheck/>{saving?"Saving…":"Save fulfillment"}</button>{text(row.tracking_url)?<a className="admin-button" href={text(row.tracking_url)} target="_blank" rel="noreferrer">Open UPS tracking <ExternalLink/></a>:null}<label className="admin-button proof-upload"><Upload/>Upload delivery proof<input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={event=>void uploadProof(event.target.files?.[0]??null)}/></label>{text(row.proof_filename)?<><a className="admin-button" href={`/api/admin/fulfillments/proof?orderId=${encodeURIComponent(text(row.id))}`} target="_blank">View {text(row.proof_filename)}</a><button type="button" className="admin-button danger" onClick={()=>void removeProof()}><Trash2/>Remove proof</button></>:null}</div>
  </form>
}
export function LiveCustomers(){return <AdminCustomerAccounts/>}
export function LiveBrands(){const {data,message,mutate}=useOperations();return <><Head eyebrow="Brand partnerships" title="FIND THE NEXT FAST MOVER." copy="Brand introductions are stored centrally for review, samples, notes, and approval."/>{message&&<div className="gate-message">{message}</div>}<div className="admin-table-wrap"><table><thead><tr><th>Brand</th><th>Contact</th><th>Categories</th><th>Markets</th><th>Status</th></tr></thead><tbody>{data.brands.map(row=><tr key={text(row.id)}><td><b>{text(row.brand)}</b><small><a href={text(row.website)}>Website</a></small></td><td>{text(row.contact)}<small>{text(row.email)}</small></td><td>{text(row.categories)}</td><td>{text(row.markets)}</td><td><select value={text(row.status)} onChange={event=>void mutate({action:"brand_status",id:row.id,status:event.target.value})}><option>NEW</option><option>REVIEW</option><option>SAMPLES_REQUESTED</option><option>APPROVED</option><option>DECLINED</option></select></td></tr>)}</tbody></table></div></>}
export function LiveLoyalty(){const {data,message,mutate}=useOperations();const rule=data.loyalty??{};const submit=(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();const form=new FormData(event.currentTarget);void mutate({action:"loyalty_rules",pointsPerDollar:Number(form.get("points")),multiplier:Number(form.get("multiplier")),redemptionCents:Number(form.get("redemption"))})};const promo=(form:FormData)=>void mutate({action:"promotion_create",code:form.get("code"),description:form.get("description"),discountType:form.get("type"),value:Number(form.get("value")),status:"DRAFT"});return <><Head eyebrow="Retention engine" title="LOYALTY & PROMOTIONS." copy="Persistent earning, redemption, multiplier, tier, and promotion rules."/>{message&&<div className="gate-message">{message}</div>}<div className="admin-grid"><form className="admin-card" onSubmit={submit}><h3><Gift/>Program rules</h3><label>Points per dollar<input name="points" type="number" step="0.01" defaultValue={Number(rule.points_per_dollar??1)}/></label><label>Promotional multiplier<input name="multiplier" type="number" step="0.01" defaultValue={Number(rule.promotional_multiplier??1)}/></label><label>Redemption cents per point<input name="redemption" type="number" step="0.01" defaultValue={Number(rule.redemption_cents_per_point??1)}/></label><button className="admin-button primary">Save rules</button></form><form className="admin-card" action={promo}><h3><Tag/>New promotion</h3><label>Code<input name="code" required/></label><label>Description<input name="description" required/></label><label>Type<select name="type"><option>PERCENT</option><option>FIXED</option><option>FREE_FREIGHT</option><option>POINTS_MULTIPLIER</option></select></label><label>Value<input name="value" type="number" step="0.01" defaultValue="0"/></label><button className="admin-button primary"><Plus/>Create draft</button></form></div><div className="admin-card export-list">{data.promotions.map(row=><div className="setting-row" key={text(row.id)}><span>{text(row.code)} · {text(row.description)}</span><b>{text(row.status)}</b></div>)}</div></>}
export function LiveBlog(){const {data,message,mutate}=useOperations();const create=(form:FormData)=>void mutate({action:"blog_create",title:form.get("title"),tag:form.get("tag"),excerpt:form.get("excerpt"),body:form.get("body"),status:"DRAFT"});return <><Head eyebrow="Content studio" title="PUBLISH WITH A PULSE." copy="Database-backed blog drafts and publishing. Social scheduling is intentionally out of scope."/>{message&&<div className="gate-message">{message}</div>}<form className="admin-card operations-form" action={create}><label>Title<input name="title" required/></label><label>Tag<input name="tag" required/></label><label>Excerpt<textarea name="excerpt" required/></label><label>Article<textarea name="body" rows={8} required/></label><button className="admin-button primary"><Plus/>Create article</button></form><div className="content-grid">{data.blogs.map(row=><article className="blog" key={text(row.id)}><span className="admin-pill">{text(row.tag)} · {text(row.status)}</span><h3>{text(row.title)}</h3><small>{date(row.created_at)}</small><button className="link-button" onClick={()=>void mutate({action:"blog_status",id:row.id,status:row.status==="PUBLISHED"?"DRAFT":"PUBLISHED"})}>{row.status==="PUBLISHED"?"Unpublish":"Publish"}</button></article>)}</div></>}
export function LiveDistributors(){const {data,message,mutate}=useOperations();const create=(form:FormData)=>void mutate({action:"distributor_create",company:form.get("company"),contact:form.get("contact"),email:form.get("email"),notes:form.get("notes")});return <><Head eyebrow="Distributor pipeline" title="TURN LEADS INTO ACCOUNTS." copy="Persistent assignments, stages, notes, and follow-up records."/>{message&&<div className="gate-message">{message}</div>}<form className="admin-card operations-form" action={create}><label>Company<input name="company" required/></label><label>Contact<input name="contact"/></label><label>Email<input name="email" type="email"/></label><label>Notes<textarea name="notes"/></label><button className="admin-button primary"><Plus/>Add lead</button></form><div className="admin-table-wrap"><table><thead><tr><th>Company</th><th>Contact</th><th>Notes</th><th>Stage</th></tr></thead><tbody>{data.distributors.map(row=><tr key={text(row.id)}><td><b>{text(row.company)}</b></td><td>{text(row.contact_name)}<small>{text(row.email)}</small></td><td>{text(row.notes)}</td><td><select value={text(row.stage)} onChange={event=>void mutate({action:"distributor_stage",id:row.id,stage:event.target.value})}><option>APPLICATION</option><option>QUALIFIED</option><option>NEGOTIATION</option><option>APPROVED</option><option>DECLINED</option></select></td></tr>)}</tbody></table></div></>}
export function LivePricing(){const {data,message,mutate}=useOperations();const create=(form:FormData)=>void mutate({action:"tier_create",name:form.get("name"),minimumCases:Number(form.get("cases")),discountPercent:Number(form.get("discount"))});return <><Head eyebrow="Wholesale pricing" title="PRICING THAT SCALES." copy="Persistent case-volume tiers ready to apply during final pricing review."/>{message&&<div className="gate-message">{message}</div>}<form className="admin-card operations-form" action={create}><label>Tier name<input name="name" required/></label><label>Minimum cases<input name="cases" type="number" min="1" required/></label><label>Discount percent<input name="discount" type="number" min="0" max="100" step="0.01" required/></label><button className="admin-button primary"><Plus/>Add tier</button></form><div className="report-grid">{data.tiers.map(row=><article key={text(row.id)}><small>{text(row.name)}</small><strong>{text(row.discount_percent)}%</strong><span>{text(row.minimum_cases)}+ cases</span></article>)}</div></>}
export function LiveMarkets(){const {data,message,mutate}=useOperations();const save=(form:FormData)=>void mutate({action:"market_update",countryCode:form.get("countryCode"),marketName:form.get("marketName"),currency:form.get("currency"),status:form.get("status"),pickupEnabled:form.get("pickup")==="on",deliveryEnabled:form.get("delivery")==="on",shippingNotes:form.get("notes")});return <><Head eyebrow="Markets & fulfillment" title="SELL WHERE YOU SHOULD." copy="Territories, currencies, and pickup/delivery availability without automated age verification."/>{message&&<div className="gate-message">{message}</div>}<form className="admin-card operations-form" action={save}><label>Country code<input name="countryCode" maxLength={2} required/></label><label>Market name<input name="marketName" required/></label><label>Currency<input name="currency" maxLength={3} required/></label><label>Status<select name="status"><option>REVIEW</option><option>ACTIVE</option><option>DISABLED</option></select></label><label><input name="pickup" type="checkbox"/> Pickup enabled</label><label><input name="delivery" type="checkbox"/> Delivery enabled</label><label>Shipping notes<textarea name="notes"/></label><button className="admin-button primary"><Globe2/>Save market</button></form><div className="admin-table-wrap"><table><tbody>{data.markets.map(row=><tr key={text(row.country_code)}><td><b>{text(row.market_name)}</b><small>{text(row.country_code)} · {text(row.currency)}</small></td><td>{text(row.status)}</td><td>Pickup: {row.pickup_enabled?"Yes":"No"}</td><td>Delivery: {row.delivery_enabled?"Yes":"No"}</td></tr>)}</tbody></table></div></>}
export function LiveReports(){return <AdminSalesReports/>}
export function LiveOperations(){const {data,message}=useOperations();return <><Head eyebrow="Messages & operational delivery" title="RUN THE DAY." copy="Wholesale contact requests and email delivery results are retained in the operations workspace."/>{message&&<div className="gate-message">{message}</div>}<div className="admin-card export-list"><h3><Mail/>Contact requests</h3>{data.contacts.map(row=><div className="setting-row" key={text(row.id)}><span><b>{text(row.company)}</b> · {text(row.interest)}<small>{text(row.first_name)} {text(row.last_name)} · {text(row.business_email)} · {date(row.submitted_at)}</small><small>{text(row.message)}</small></span><b>{text(row.status)}</b></div>)}</div><div className="admin-card export-list"><h3><Mail/>Email delivery history</h3>{data.emails.map(row=><div className="setting-row" key={text(row.id)}><span>{text(row.subject)}<small>{text(row.recipient)} · {date(row.created_at)}</small></span><b>{text(row.status)}</b></div>)}</div></>}
