import { randomUUID } from "node:crypto";
import type { Database } from "./database";

type CheckPayment = {
  orderId: string;
  expectedBalanceCents: number;
  checkNumber: string;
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
};

export function recordPaperCheck(database: Database, actorId: string, check: CheckPayment) {
  return database.transaction(async (transaction) => {
    const found = await transaction.query<Invoice>(
      `SELECT organization_id,estimated_total_cents,amount_paid_cents,amount_refunded_cents,
              order_source,invoice_status,payment_status,state
         FROM order_requests WHERE id=$1 FOR UPDATE`,
      [check.orderId],
    );
    const invoice = found.rows[0];
    if (!invoice) return { status: 404, message: "Invoice not found." };

    const key = `paper-check:${check.idempotencyKey}`;
    const reference = check.checkNumber ? `Paper check #${check.checkNumber}` : "Paper check";
    const previous = await transaction.query<{
      order_request_id: string;
      principal_amount_cents: number;
      response_message: string;
    }>(
      `SELECT order_request_id,principal_amount_cents,response_message
         FROM payment_transactions WHERE idempotency_key=$1 AND provider='PAPER_CHECK'`,
      [key],
    );
    if (previous.rows[0]) {
      const receipt = previous.rows[0];
      if (receipt.order_request_id === check.orderId &&
          receipt.principal_amount_cents === check.expectedBalanceCents &&
          receipt.response_message === reference)
        return { status: 200, message: "This check was already recorded." };
      return { status: 409, message: "This payment request was already used. Refresh the invoice." };
    }

    if (invoice.order_source !== "MANUAL_INVOICE" ||
        !["ISSUED", "PARTIALLY_PAID"].includes(invoice.invoice_status ?? "") ||
        !["UNPAID", "PARTIALLY_PAID"].includes(invoice.payment_status) ||
        invoice.state === "DECLINED" || invoice.amount_refunded_cents > 0)
      return { status: 409, message: "Only an issued invoice with an unpaid balance can be marked paid by check." };

    const balance = (invoice.estimated_total_cents ?? 0) - invoice.amount_paid_cents;
    if (balance <= 0 || balance !== check.expectedBalanceCents)
      return { status: 409, message: "The invoice balance changed. Refresh before recording the check." };

    const unsettled = await transaction.query(
      `SELECT 1 FROM payment_transactions
        WHERE order_request_id=$1 AND provider='AUTHORIZE_NET'
          AND (status='PENDING' OR (operation='CHARGE' AND status IN ('HELD','ERROR')))
        LIMIT 1`,
      [check.orderId],
    );
    if (unsettled.rows.length)
      return { status: 409, message: "Resolve the online payment attempt before recording a check." };

    const paymentId = `payment_${randomUUID()}`;
    const inserted = await transaction.query(
      `INSERT INTO payment_transactions (
         id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
         provider,response_message,idempotency_key,initiated_by_user_id
       ) VALUES ($1,$2,'CHARGE','APPROVED',$3,$3,0,'PAPER_CHECK',$4,$5,$6)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [paymentId, check.orderId, balance, reference, key, actorId],
    );
    if (!inserted.rows.length)
      return { status: 409, message: "This payment request was already used. Refresh the invoice." };

    await transaction.query(
      `UPDATE order_requests SET state='CONVERTED',invoice_status='PAID',payment_status='PAID',
              payment_provider=CASE WHEN amount_paid_cents=0 THEN 'PAPER_CHECK' ELSE payment_provider END,
              amount_paid_cents=estimated_total_cents,paid_at=CURRENT_TIMESTAMP,
              commission_earned_cents=ROUND(subtotal_cents*commission_rate_bps/10000.0)::int,
              updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [check.orderId],
    );
    await transaction.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,'PAPER_CHECK_RECORDED','ORDER_REQUEST',$4,$5)`,
      [randomUUID(), actorId, invoice.organization_id, check.orderId,
        { paymentId, amountCents: balance, checkNumber: check.checkNumber || null }],
    );
    return { status: 201, message: "Paper check recorded. The invoice is paid in full." };
  });
}
