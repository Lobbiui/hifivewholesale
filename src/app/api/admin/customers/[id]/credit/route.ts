import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { accountCreditBalance, adjustAccountCredit } from "@/lib/server/account-credit";
import { getDatabase } from "@/lib/server/database";
import { MAX_INVOICE_TOTAL_CENTS } from "@/lib/invoice-fee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const adjustment = z.object({
  amountCents: z.number().int().min(-MAX_INVOICE_TOTAL_CENTS).max(MAX_INVOICE_TOTAL_CENTS).refine(value => value !== 0),
  reason: z.string().trim().min(1).max(240),
  idempotencyKey: z.string().uuid(),
}).strict();

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  if (!await getAdminIdentity()) return NextResponse.json({ ok: false }, { status: 401 });
  const { id } = await params;
  const db = await getDatabase();
  const found = await db.query(
    "SELECT id FROM organizations WHERE id=$1 AND organization_type='WHOLESALE_BUYER'", [id],
  );
  if (!found.rows[0]) return NextResponse.json({ ok: false }, { status: 404 });
  const [balanceCents, history] = await Promise.all([
    accountCreditBalance(db, id),
    db.query(
      `SELECT c.id,c.amount_cents,c.reason,c.created_at,u.display_name AS staff,
              COALESCE(o.invoice_number,o.order_number) AS order_number
         FROM account_credit_entries c JOIN users u ON u.id=c.recorded_by
         LEFT JOIN payment_transactions p ON p.id=c.payment_transaction_id
         LEFT JOIN order_requests o ON o.id=p.order_request_id
        WHERE c.organization_id=$1 ORDER BY c.created_at DESC,c.id DESC LIMIT 50`,
      [id],
    ),
  ]);
  return NextResponse.json({ ok: true, balanceCents, history: history.rows });
}

export async function POST(request: Request, { params }: Context) {
  if (!hasValidRequestOrigin(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = adjustment.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ ok: false, message: "Enter a non-zero credit amount and a note." }, { status: 422 });
  const { id } = await params;
  const result = await adjustAccountCredit(await getDatabase(), id, admin.id, parsed.data);
  return NextResponse.json(
    { ok: result.status < 300, message: result.message },
    { status: result.status },
  );
}
