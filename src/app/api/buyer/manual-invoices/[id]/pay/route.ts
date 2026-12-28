import { NextResponse } from "next/server";
import { hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { getBuyerIdentity } from "@/lib/server/buyer-auth";
import { getDatabase } from "@/lib/server/database";
import { invoicePaymentInput, payInvoice } from "@/lib/server/invoice-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!hasValidRequestOrigin(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const buyer = await getBuyerIdentity();
  if (!buyer) return NextResponse.json({ ok: false, message: "Buyer sign-in is required." }, { status: 401 });
  if (buyer.mustChangePassword)
    return NextResponse.json({ ok: false, message: "Change the temporary password before paying." }, { status: 403 });
  const parsed = invoicePaymentInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, message: "Refresh the invoice and check the payment details." }, { status: 422 });
  const { id } = await context.params;
  const result = await payInvoice(await getDatabase(), {
    id, buyerId: buyer.id, organizationId: buyer.organizationId, buyerEmail: buyer.email,
  }, parsed.data);
  return NextResponse.json(result.body, { status: result.status });
}
