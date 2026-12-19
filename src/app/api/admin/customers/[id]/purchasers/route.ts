import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminIdentity, hasValidRequestOrigin } from "@/lib/server/admin-auth";
import { hashBuyerToken } from "@/lib/server/buyer-auth";
import { getDatabase } from "@/lib/server/database";
import { publicSiteOrigin } from "@/lib/server/public-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const input = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("invite"),
    name: z.string().trim().min(2).max(160),
    email: z.string().trim().email().max(320).toLowerCase(),
  }).strict(),
  z.object({ action: z.literal("renew"), purchaserId: z.string().min(1).max(200) }).strict(),
]);

export async function GET(_request: Request, { params }: Context) {
  if (!await getAdminIdentity()) return NextResponse.json({ ok: false }, { status: 401 });
  const { id } = await params;
  const db = await getDatabase();
  const result = await db.query(
    `SELECT u.id,u.display_name,COALESCE(u.retired_original_email,u.email) AS email,
            u.status,u.login_retired_at,m.membership_role
       FROM organizations o
       JOIN organization_memberships m ON m.organization_id=o.id
       JOIN users u ON u.id=m.user_id AND u.system_role='BUYER'
      WHERE o.id=$1 AND o.organization_type='WHOLESALE_BUYER'
      ORDER BY (m.membership_role='OWNER') DESC,m.created_at`,
    [id],
  );
  return NextResponse.json({ purchasers: result.rows });
}

export async function POST(request: Request, { params }: Context) {
  if (!hasValidRequestOrigin(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const admin = await getAdminIdentity();
  if (!admin) return NextResponse.json({ ok: false }, { status: 401 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ ok: false, message: "Review the purchaser's name and email." }, { status: 422 });
  const { id } = await params;
  const data = parsed.data;
  const db = await getDatabase();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashBuyerToken(token);
  const result = await db.transaction(async tx => {
    const account = await tx.query(
      "SELECT id FROM organizations WHERE id=$1 AND organization_type='WHOLESALE_BUYER' AND status='APPROVED' FOR UPDATE",
      [id],
    );
    if (!account.rows[0]) return { status: 409, message: "Purchasers can be invited to approved wholesale accounts." };

    let purchaserId: string;
    if (data.action === "invite") {
      const application = await tx.query(
        "SELECT 1 FROM buyer_applications WHERE LOWER(business_email)=LOWER($1) LIMIT 1",
        [data.email],
      );
      if (application.rows[0]) return { status: 409, message: "This email is already on a wholesale application." };
      purchaserId = `usr_${randomUUID()}`;
      const inserted = await tx.query(
        `INSERT INTO users (id,email,display_name,system_role,status)
         VALUES ($1,$2,$3,'BUYER','INVITED') ON CONFLICT (LOWER(email)) DO NOTHING RETURNING id`,
        [purchaserId, data.email, data.name],
      );
      if (!inserted.rows[0]) return { status: 409, message: "A login with this email already exists." };
      await tx.query(
        `INSERT INTO organization_memberships (id,organization_id,user_id,membership_role)
         VALUES ($1,$2,$3,'BUYER')`, [randomUUID(), id, purchaserId],
      );
    } else {
      purchaserId = data.purchaserId;
      const invited = await tx.query(
        `SELECT u.id FROM users u JOIN organization_memberships m ON m.user_id=u.id
          WHERE u.id=$1 AND m.organization_id=$2 AND m.membership_role='BUYER'
            AND u.system_role='BUYER' AND u.status='INVITED' AND u.login_retired_at IS NULL
          FOR UPDATE OF u`,
        [purchaserId, id],
      );
      if (!invited.rows[0]) return { status: 404, message: "This purchaser has no pending invitation on this account." };
    }

    await tx.query(
      `INSERT INTO user_credentials (user_id,password_hash,reset_token_hash,reset_token_expires_at)
       VALUES ($1,'pending-activation',$2,CURRENT_TIMESTAMP+INTERVAL '7 days')
       ON CONFLICT (user_id) DO UPDATE SET reset_token_hash=EXCLUDED.reset_token_hash,
         reset_token_expires_at=EXCLUDED.reset_token_expires_at,failed_attempts=0,locked_until=NULL`,
      [purchaserId, tokenHash],
    );
    await tx.query(
      `INSERT INTO audit_events (id,actor_user_id,organization_id,action,aggregate_type,aggregate_id)
       VALUES ($1,$2,$3,$4,'BUYER_USER',$5)`,
      [randomUUID(), admin.id, id, data.action === "invite" ? "PURCHASER_INVITED" : "PURCHASER_INVITATION_RENEWED", purchaserId],
    );
    return { status: data.action === "invite" ? 201 : 200, message: "Activation link ready to share." };
  });
  if (result.status >= 400) return NextResponse.json({ ok: false, message: result.message }, { status: result.status });
  return NextResponse.json({
    ok: true,
    message: result.message,
    activationUrl: `${publicSiteOrigin(request)}/activate?token=${encodeURIComponent(token)}`,
  }, { status: result.status });
}
