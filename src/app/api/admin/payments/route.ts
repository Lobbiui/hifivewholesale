import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getAuthorizeNetConfig, refundAuthorizeNet, voidAuthorizeNet } from "@/lib/server/authorize-net";
import { getDatabase } from "@/lib/server/database";
import { MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";
import { recordOfflinePayment, reverseOfflinePayment } from "@/lib/server/offline-payment";
import { applyAccountCredit } from "@/lib/server/account-credit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const offlinePaymentFields = {
  orderId: z.string().min(1).max(200),
  expectedBalanceCents: z.number().int().positive().max(MAX_INVOICE_TOTAL_CENTS),
  idempotencyKey: z.string().uuid(),
};
const reverseOfflinePaymentFields = {
  orderId: z.string().min(1).max(200),
  paymentId: z.string().min(1).max(200),
};

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("APPLY_ACCOUNT_CREDIT"),
    orderId: z.string().min(1).max(200),
    expectedBalanceCents: z.number().int().positive().max(MAX_INVOICE_TOTAL_CENTS),
    amountCents: z.number().int().positive().max(MAX_INVOICE_TOTAL_CENTS),
    idempotencyKey: z.string().uuid(),
  }).strict(),
  z.object({
    action: z.literal("RECORD_CHECK"),
    ...offlinePaymentFields,
    checkNumber: z.string().trim().max(40).default(""),
  }).strict(),
  z.object({
    action: z.literal("RECORD_CASH"),
    ...offlinePaymentFields,
  }).strict(),
  z.object({
    action: z.literal("REVERSE_CHECK"),
    ...reverseOfflinePaymentFields,
  }).strict(),
  z.object({
    action: z.literal("REVERSE_CASH"),
    ...reverseOfflinePaymentFields,
  }).strict(),
  z.object({ action: z.literal("VOID"), orderId: z.string().min(1).max(200) }).strict(),
  z
    .object({
      action: z.literal("REFUND"),
      orderId: z.string().min(1).max(200),
      amountCents: z.number().int().positive().max(100_000_000),
    })
    .strict(),
]);

type PaymentOrder = {
  id: string;
  amount_paid_cents: number;
  amount_refunded_cents: number;
  has_offline_payment: boolean;
};

type CardCharge = { provider_transaction_id: string; refundable_cents: number };

export async function POST(request: Request) {
  if (!hasValidRequestOrigin(request))
    return NextResponse.json({ ok: false }, { status: 403 });
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { ok: false, message: "The payment action is invalid." },
      { status: 422 },
    );

  const database = await getDatabase();
  const action = parsed.data;
  if (action.action === "APPLY_ACCOUNT_CREDIT") {
    const result = await applyAccountCredit(database, admin.id, action);
    return NextResponse.json({ ok: result.status < 300, message: result.message }, { status: result.status });
  }
  if (action.action === "RECORD_CHECK" || action.action === "RECORD_CASH") {
    const result = await recordOfflinePayment(database, admin.id, action.action === "RECORD_CASH" ? "CASH" : "PAPER_CHECK", action);
    return NextResponse.json(
      { ok: result.status < 300, message: result.message },
      { status: result.status },
    );
  }
  if (action.action === "REVERSE_CHECK" || action.action === "REVERSE_CASH") {
    const result = await reverseOfflinePayment(database, admin.id, action.action === "REVERSE_CASH" ? "CASH" : "PAPER_CHECK", action);
    return NextResponse.json({ ok: result.status < 300, message: result.message }, { status: result.status });
  }
  if (!getAuthorizeNetConfig().configured)
    return NextResponse.json(
      { ok: false, message: "Authorize.net payment actions are disabled." },
      { status: 503 },
    );

  const transactionId = `payment_${randomUUID()}`;
  const reserved = await database.transaction(async (transaction) => {
    const orders = await transaction.query<PaymentOrder>(
      `SELECT id,amount_paid_cents,amount_refunded_cents,
              EXISTS (SELECT 1 FROM payment_transactions p WHERE p.order_request_id=r.id
                AND p.provider IN ('PAPER_CHECK','CASH') AND p.status='APPROVED') AS has_offline_payment
         FROM order_requests r WHERE id=$1 FOR UPDATE`,
      [action.orderId],
    );
    const order = orders.rows[0];
    const charges = await transaction.query<CardCharge>(
      `SELECT p.provider_transaction_id, (p.principal_amount_cents - COALESCE((
                SELECT SUM(r.principal_amount_cents) FROM payment_transactions r
                 WHERE r.order_request_id=p.order_request_id AND r.provider='AUTHORIZE_NET'
                   AND r.reference_transaction_id=p.provider_transaction_id
                   AND r.operation IN ('REFUND','VOID') AND r.status='APPROVED'
              ),0))::int AS refundable_cents
         FROM payment_transactions p
        WHERE p.order_request_id=$1 AND p.provider='AUTHORIZE_NET' AND p.operation='CHARGE'
          AND p.status='APPROVED' AND p.provider_transaction_id IS NOT NULL
        ORDER BY p.created_at DESC LIMIT 1`,
      [action.orderId],
    );
    const charge = charges.rows[0];
    if (!order || !charge)
      return { status: 404, message: "No approved Authorize.net charge was found." };

    const available = Math.min(charge.refundable_cents, order.amount_paid_cents - order.amount_refunded_cents);
    if (available < 1)
      return { status: 422, message: "No refundable balance remains on the latest card charge." };
    if (action.action === "VOID" && (order.has_offline_payment || available !== order.amount_paid_cents))
      return { status: 422, message: "Use Refund payment for an invoice with more than one payment or a prior refund." };
    const amountCents = action.action === "VOID" ? available : action.amountCents;
    if (amountCents > available)
      return { status: 422, message: "The refund exceeds the remaining balance of the latest card charge." };

    const pending = await transaction.query(
      "SELECT 1 FROM payment_transactions WHERE order_request_id=$1 AND status='PENDING' LIMIT 1",
      [order.id],
    );
    if (pending.rows.length)
      return { status: 409, message: "A payment action for this order is already processing. Refresh before trying again." };

    await transaction.query(
      `INSERT INTO payment_transactions (
         id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,reference_transaction_id,
         idempotency_key,initiated_by_user_id
       ) VALUES ($1,$2,$3,'PENDING',$4,$4,0,$5,$6,$7)`,
      [transactionId, order.id, action.action, amountCents, charge.provider_transaction_id,
        `${action.action.toLowerCase()}:${order.id}:${randomUUID()}`, admin.id],
    );
    return { order, charge, amountCents };
  });
  if (!("order" in reserved) || !reserved.order)
    return NextResponse.json({ ok: false, message: reserved.message }, { status: reserved.status });
  const { order, charge, amountCents } = reserved;
  let result;
  try {
    result =
      action.action === "VOID"
        ? await voidAuthorizeNet(charge.provider_transaction_id)
        : await refundAuthorizeNet(charge.provider_transaction_id, amountCents);
  } catch {
    result = {
      status: "ERROR" as const,
      transactionId: null,
      responseCode: null,
      reasonCode: null,
      message: "Authorize.net communication failed.",
      authorizationCode: null,
      accountType: null,
      maskedAccountNumber: null,
    };
  }

  await database.transaction(async (transaction) => {
    await transaction.query(
      `UPDATE payment_transactions
          SET status=$2,provider_transaction_id=$3,response_code=$4,
              response_reason_code=$5,response_message=$6,authorization_code=$7,
              account_type=$8,masked_account_number=$9,updated_at=CURRENT_TIMESTAMP
        WHERE id=$1`,
      [
        transactionId,
        result.status,
        result.transactionId,
        result.responseCode,
        result.reasonCode,
        result.message,
        result.authorizationCode,
        result.accountType,
        result.maskedAccountNumber,
      ],
    );
    if (result.status === "APPROVED") {
      if (action.action === "VOID") {
        await transaction.query(
          `UPDATE order_requests
              SET payment_status='VOIDED',amount_refunded_cents=amount_paid_cents,
                  commission_earned_cents=0,
                  invoice_status=CASE WHEN order_source='MANUAL_INVOICE' THEN 'VOID' ELSE invoice_status END,
                  updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
          [order.id],
        );
      } else {
        await transaction.query(
          `UPDATE order_requests
              SET amount_refunded_cents=amount_refunded_cents+$2,
                  payment_status=CASE
                    WHEN amount_refunded_cents+$2>=amount_paid_cents THEN 'REFUNDED'
                    ELSE 'PARTIALLY_REFUNDED' END,
                  commission_earned_cents=0,
                  updated_at=CURRENT_TIMESTAMP
            WHERE id=$1`,
          [order.id, amountCents],
        );
      }
    }
    await transaction.query(
      `INSERT INTO audit_events (
         id,actor_user_id,action,aggregate_type,aggregate_id,after_json
       ) VALUES ($1,$2,$3,'ORDER_REQUEST',$4,$5)`,
      [
        randomUUID(),
        admin.id,
        `AUTHORIZE_NET_${action.action}_${result.status}`,
        order.id,
        {
          amountCents,
          transactionId: result.transactionId,
          responseCode: result.responseCode,
        },
      ],
    );
  });

  if (result.status !== "APPROVED")
    return NextResponse.json(
      {
        ok: false,
        message:
          result.message ||
          `${action.action === "VOID" ? "Void" : "Refund"} was not approved.`,
      },
      { status: 422 },
    );
  return NextResponse.json({
    ok: true,
    message:
      action.action === "VOID"
        ? "The unsettled transaction was voided."
        : "The refund was submitted successfully.",
    transactionId: result.transactionId,
  });
}
