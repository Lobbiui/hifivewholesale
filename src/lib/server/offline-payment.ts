import { randomUUID } from "node:crypto";
import { offlinePaymentLabels, type OfflinePaymentProvider } from "@/lib/offline-payment";
import type { Database } from "./database";

type OfflinePayment = {
  orderId: string;
  expectedBalanceCents: number;
  checkNumber?: string;
  idempotencyKey: string;
};

type Invoice = {
  organization_id: string;
  estimated_total_cents: number | null;
  amount_paid_cents: number;
  amount_refunded_cents: number;
  order_source: string;
  invoice_status: string | null;
  payment_status: string;
  state: string;
  invoice_expired: boolean;
};

async function lockInvoice(transaction: Database, orderId: string) {
  const found = await transaction.query<Invoice>(
    `SELECT organization_id,estimated_total_cents,amount_paid_cents,amount_refunded_cents,
            order_source,invoice_status,payment_status,state,
            invoice_expires_at IS NULL OR invoice_expires_at<=CURRENT_TIMESTAMP AS invoice_expired
       FROM order_requests WHERE id=$1 FOR UPDATE`,
    [orderId],
  );
  return found.rows[0];
}

export function recordOfflinePayment(database: Database, actorId: string, provider: OfflinePaymentProvider, payment: OfflinePayment) {
  const label = provider === "CASH" ? "Cash payment" : offlinePaymentLabels[provider];
  return database.transaction(async (transaction) => {
    const invoice = await lockInvoice(transaction, payment.orderId);
    if (!invoice) return { status: 404, message: "Invoice not found." };

    const key = `${provider === "CASH" ? "cash" : "paper-check"}:${payment.idempotencyKey}`;
    const checkNumber = provider === "PAPER_CHECK" ? payment.checkNumber : "";
    const reference = checkNumber ? `Paper check #${checkNumber}` : label;
    const previous = await transaction.query<{
      order_request_id: string;
      principal_amount_cents: number;
      response_message: string;
      status: string;
    }>(
      `SELECT order_request_id,principal_amount_cents,response_message,status
         FROM payment_transactions WHERE idempotency_key=$1 AND provider=$2`,
      [key, provider],
    );
    if (previous.rows[0]) {
      const receipt = previous.rows[0];
      if (receipt.order_request_id === payment.orderId &&
          receipt.principal_amount_cents === payment.expectedBalanceCents &&
          receipt.response_message === reference) {
        return receipt.status === "REVERSED"
          ? { status: 409, message: `This ${label.toLowerCase()} was reversed. Start a new entry to record another payment.` }
          : { status: 200, message: `This ${label.toLowerCase()} was already recorded.` };
      }
      return { status: 409, message: "This payment request was already used. Refresh the invoice." };
    }

    if (invoice.order_source !== "MANUAL_INVOICE" ||
        !["ISSUED", "PARTIALLY_PAID"].includes(invoice.invoice_status ?? "") ||
        !["UNPAID", "PARTIALLY_PAID"].includes(invoice.payment_status) ||
        invoice.state === "DECLINED" || invoice.amount_refunded_cents > 0)
      return { status: 409, message: "Only an issued invoice with an unpaid balance can be marked paid." };

    const balance = (invoice.estimated_total_cents ?? 0) - invoice.amount_paid_cents;
    if (balance <= 0 || balance !== payment.expectedBalanceCents)
      return { status: 409, message: "The invoice balance changed. Refresh before recording payment." };

    const unsettled = await transaction.query(
      `SELECT 1 FROM payment_transactions
        WHERE order_request_id=$1 AND provider='AUTHORIZE_NET'
          AND (status='PENDING' OR (operation='CHARGE' AND status IN ('HELD','ERROR')))
        LIMIT 1`,
      [payment.orderId],
    );
    if (unsettled.rows.length)
      return { status: 409, message: "Resolve the online payment attempt before recording this payment." };

    const paymentId = `payment_${randomUUID()}`;
    const inserted = await transaction.query(
      `INSERT INTO payment_transactions (
         id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
         provider,response_message,idempotency_key,initiated_by_user_id
       ) VALUES ($1,$2,'CHARGE','APPROVED',$3,$3,0,$4,$5,$6,$7)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [paymentId, payment.orderId, balance, provider, reference, key, actorId],
    );
    if (!inserted.rows.length)
      return { status: 409, message: "This payment request was already used. Refresh the invoice." };

    await transaction.query(
      `UPDATE order_requests SET state='CONVERTED',invoice_status='PAID',payment_status='PAID',
              payment_provider=CASE WHEN amount_paid_cents=0 THEN $2 ELSE payment_provider END,
              amount_paid_cents=estimated_total_cents,paid_at=CURRENT_TIMESTAMP,
              commission_earned_cents=ROUND(subtotal_cents*commission_rate_bps/10000.0)::int,
              updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [payment.orderId, provider],
    );
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,$4,'ORDER_REQUEST',$5,$6)`,
      [randomUUID(), actorId, invoice.organization_id,
        provider === "CASH" ? "CASH_PAYMENT_RECORDED" : "PAPER_CHECK_RECORDED", payment.orderId,
        { paymentId, amountCents: balance, ...(provider === "PAPER_CHECK" ? { checkNumber: checkNumber || null } : {}) }],
    );
    return { status: 201, message: `${label} recorded. The invoice is paid in full.` };
  });
}

export function reverseOfflinePayment(database: Database, actorId: string, provider: OfflinePaymentProvider, entry: {
  orderId: string;
  paymentId: string;
}) {
  const label = provider === "CASH" ? "Cash payment" : offlinePaymentLabels[provider];
  return database.transaction(async transaction => {
    const invoice = await lockInvoice(transaction, entry.orderId);
    if (!invoice) return { status: 404, message: "Invoice not found." };

    const payments = await transaction.query<{ status: string; principal_amount_cents: number }>(
      `SELECT status,principal_amount_cents FROM payment_transactions
        WHERE id=$1 AND order_request_id=$2 AND provider=$3 AND operation='CHARGE'`,
      [entry.paymentId, entry.orderId, provider],
    );
    const payment = payments.rows[0];
    if (!payment) return { status: 404, message: `${label} entry not found on this invoice.` };
    if (payment.status === "REVERSED")
      return { status: 200, message: `This ${label.toLowerCase()} entry was already reversed.` };

    const remainingPaid = invoice.amount_paid_cents - payment.principal_amount_cents;
    if (payment.status !== "APPROVED" || payment.principal_amount_cents <= 0 ||
        invoice.order_source !== "MANUAL_INVOICE" || invoice.invoice_status !== "PAID" ||
        invoice.payment_status !== "PAID" || invoice.state === "DECLINED" ||
        invoice.amount_refunded_cents > 0 || remainingPaid < 0 ||
        invoice.amount_paid_cents !== invoice.estimated_total_cents)
      return { status: 409, message: "The invoice has changed. Review its payment history before reversing the entry." };

    const pending = await transaction.query(
      "SELECT 1 FROM payment_transactions WHERE order_request_id=$1 AND status='PENDING' LIMIT 1",
      [entry.orderId],
    );
    if (pending.rows[0])
      return { status: 409, message: "Wait for the payment action in progress before reversing the entry." };

    await transaction.query(
      "UPDATE payment_transactions SET status='REVERSED',updated_at=CURRENT_TIMESTAMP WHERE id=$1",
      [entry.paymentId],
    );
    await transaction.query(
      `UPDATE order_requests SET amount_paid_cents=$2,payment_status=$3,invoice_status=$4,
              state='READY_FOR_CHECKOUT',paid_at=NULL,commission_earned_cents=0,
              payment_provider=CASE WHEN $2=0 THEN 'AUTHORIZE_NET' ELSE payment_provider END,
              payment_provider_reference=CASE WHEN $2=0 THEN NULL ELSE payment_provider_reference END,
              updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [entry.orderId, remainingPaid, remainingPaid === 0 ? "UNPAID" : "PARTIALLY_PAID",
        remainingPaid === 0 ? "ISSUED" : "PARTIALLY_PAID"],
    );
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,before_json,after_json)
       VALUES ($1,$2,$3,$4,'ORDER_REQUEST',$5,$6,$7)`,
      [randomUUID(), actorId, invoice.organization_id,
        provider === "CASH" ? "CASH_PAYMENT_REVERSED" : "PAPER_CHECK_REVERSED", entry.orderId,
        { paymentId: entry.paymentId, amountPaidCents: invoice.amount_paid_cents },
        { paymentId: entry.paymentId, amountPaidCents: remainingPaid, restoredBalanceCents: payment.principal_amount_cents }],
    );
    return {
      status: 200,
      message: invoice.invoice_expired
        ? `${label} reversed and balance restored. The invoice has expired.`
        : `${label} reversed. The customer can pay the balance from their account.`,
    };
  });
}
