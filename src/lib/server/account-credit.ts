import { randomUUID } from "node:crypto";
import type { Database } from "./database";

const balanceSql =
  "SELECT COALESCE(SUM(amount_cents),0) AS balance FROM account_credit_entries WHERE organization_id=$1";

export async function accountCreditBalance(db: Database, organizationId: string) {
  const result = await db.query<{ balance: number | string }>(balanceSql, [organizationId]);
  return Number(result.rows[0].balance);
}

async function lockCustomer(db: Database, organizationId: string) {
  const result = await db.query(
    "SELECT id FROM organizations WHERE id=$1 AND organization_type='WHOLESALE_BUYER' FOR UPDATE",
    [organizationId],
  );
  return Boolean(result.rows[0]);
}

export function adjustAccountCredit(db: Database, organizationId: string, actorId: string, entry: {
  idempotencyKey: string;
  amountCents: number;
  reason: string;
}) {
  return db.transaction(async tx => {
    if (!await lockCustomer(tx, organizationId))
      return { status: 404, message: "Wholesale account not found." };
    // Keep the existing key format so a retry of a credit previously granted stays idempotent.
    const id = `credit_grant_${entry.idempotencyKey}`;
    const deduction = entry.amountCents < 0;
    const previous = await tx.query<{ organization_id: string; amount_cents: number; reason: string }>(
      "SELECT organization_id,amount_cents,reason FROM account_credit_entries WHERE id=$1",
      [id],
    );
    const saved = previous.rows[0];
    if (saved) {
      const same = saved.organization_id === organizationId && saved.amount_cents === entry.amountCents && saved.reason === entry.reason;
      return same
        ? { status: 200, message: deduction ? "This credit was already deducted." : "This credit was already added." }
        : { status: 409, message: "This credit request has already been used." };
    }
    if (deduction && -entry.amountCents > await accountCreditBalance(tx, organizationId))
      return { status: 409, message: "The deduction exceeds the available account credit." };

    const inserted = await tx.query(
      `INSERT INTO account_credit_entries (id,organization_id,amount_cents,reason,recorded_by)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, organizationId, entry.amountCents, entry.reason, actorId],
    );
    if (!inserted.rows[0])
      return { status: 409, message: "This credit request has already been used." };
    await tx.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,$4,'WHOLESALE_ACCOUNT',$3,$5)`,
      [randomUUID(), actorId, organizationId, deduction ? "ACCOUNT_CREDIT_DEDUCTED" : "ACCOUNT_CREDIT_ADDED",
        { amountCents: entry.amountCents, reason: entry.reason, entryId: id }],
    );
    return { status: 201, message: deduction ? "Account credit deducted." : "Account credit added." };
  });
}

type CreditPayment = {
  orderId: string;
  amountCents: number;
  expectedBalanceCents: number;
  idempotencyKey: string;
};

export function applyAccountCredit(db: Database, actorId: string, credit: CreditPayment) {
  return db.transaction(async tx => {
    const rows = await tx.query<{
      organization_id: string;
      payment_status: string;
      invoice_status: string | null;
      state: string;
      estimated_total_cents: number | null;
      amount_paid_cents: number;
      amount_refunded_cents: number;
    }>(
      `SELECT organization_id,payment_status,invoice_status,state,estimated_total_cents,
              amount_paid_cents,amount_refunded_cents
         FROM order_requests WHERE id=$1 FOR UPDATE`,
      [credit.orderId],
    );
    const order = rows.rows[0];
    if (!order) return { status: 404, message: "Invoice not found." };
    const key = `account-credit:${credit.idempotencyKey}`;
    const previous = await tx.query<{ order_request_id: string; amount_cents: number }>(
      "SELECT order_request_id,amount_cents FROM payment_transactions WHERE idempotency_key=$1 AND provider='ACCOUNT_CREDIT'",
      [key],
    );
    if (previous.rows[0]) {
      return previous.rows[0].order_request_id === credit.orderId && previous.rows[0].amount_cents === credit.amountCents
        ? { status: 200, message: "This credit was already applied." }
        : { status: 409, message: "This credit application was already used." };
    }

    if (!["ISSUED", "PARTIALLY_PAID"].includes(order.invoice_status ?? "") ||
        !["UNPAID", "PARTIALLY_PAID"].includes(order.payment_status) ||
        order.state === "DECLINED" || order.amount_refunded_cents > 0)
      return { status: 409, message: "Account credit can be applied to an issued invoice with an unpaid balance." };
    const balance = (order.estimated_total_cents ?? 0) - order.amount_paid_cents;
    if (balance !== credit.expectedBalanceCents || balance <= 0)
      return { status: 409, message: "The invoice balance changed. Refresh before applying credit." };
    if (credit.amountCents > balance)
      return { status: 422, message: "The credit cannot exceed the amount due." };
    const pending = await tx.query(
      `SELECT 1 FROM payment_transactions WHERE order_request_id=$1 AND provider='AUTHORIZE_NET'
        AND (status='PENDING' OR (operation='CHARGE' AND status IN ('HELD','ERROR'))) LIMIT 1`,
      [credit.orderId],
    );
    if (pending.rows[0]) return { status: 409, message: "Resolve the online payment attempt before applying credit." };

    if (!await lockCustomer(tx, order.organization_id))
      return { status: 409, message: "This invoice does not have a wholesale credit account." };
    if (credit.amountCents > await accountCreditBalance(tx, order.organization_id))
      return { status: 409, message: "The customer does not have enough available credit." };

    const paymentId = `payment_${randomUUID()}`;
    const inserted = await tx.query(
      `INSERT INTO payment_transactions (
         id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
         provider,response_message,idempotency_key,initiated_by_user_id
       ) VALUES ($1,$2,'CHARGE','APPROVED',$3,$3,0,'ACCOUNT_CREDIT','Account credit applied',$4,$5)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [paymentId, credit.orderId, credit.amountCents, key, actorId],
    );
    if (!inserted.rows[0])
      return { status: 409, message: "This credit application was already used." };
    await tx.query(
      `INSERT INTO account_credit_entries (id,organization_id,amount_cents,reason,payment_transaction_id,recorded_by)
       VALUES ($1,$2,$3,'Applied to invoice',$4,$5)`,
      [randomUUID(), order.organization_id, -credit.amountCents, paymentId, actorId],
    );
    const settled = credit.amountCents === balance;
    await tx.query(
      `UPDATE order_requests SET amount_paid_cents=amount_paid_cents+$2,
              invoice_status=$3,payment_status=$3,
              state=CASE WHEN $4 THEN 'CONVERTED' ELSE state END,
              payment_provider=CASE WHEN amount_paid_cents=0 THEN 'ACCOUNT_CREDIT' ELSE payment_provider END,
              paid_at=CASE WHEN $4 THEN CURRENT_TIMESTAMP ELSE paid_at END,
              commission_earned_cents=CASE WHEN $4 THEN ROUND(subtotal_cents*commission_rate_bps/10000.0)::int ELSE 0 END,
              updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [credit.orderId, credit.amountCents, settled ? "PAID" : "PARTIALLY_PAID", settled],
    );
    await tx.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,after_json)
       VALUES ($1,$2,$3,'ACCOUNT_CREDIT_APPLIED','ORDER_REQUEST',$4,$5)`,
      [randomUUID(), actorId, order.organization_id, credit.orderId, { amountCents: credit.amountCents, paymentId }],
    );
    return {
      status: 201,
      message: settled ? "Account credit applied. The invoice is paid in full." : "Account credit applied to the invoice.",
    };
  });
}
