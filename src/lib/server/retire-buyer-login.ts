import { randomUUID } from "node:crypto";
import type { Database } from "@/lib/server/database";

type ExistingUser = {
  id: string;
  email: string;
  display_name: string;
  system_role: string;
  status: string;
  organization_id: string | null;
  company: string | null;
};

export class BuyerEmailReuseRequiredError extends Error {
  readonly code = "BUYER_EMAIL_REUSE_REQUIRED";

  constructor(
    readonly email: string,
    readonly company: string | null,
  ) {
    super(
      `This email belongs to${company ? ` ${company}` : " an existing wholesale buyer"}. Confirm that you want to retire the buyer login and reuse the email.`,
    );
  }
}

export class EmailAlreadyAssignedError extends Error {
  readonly code = "EMAIL_ALREADY_ASSIGNED";

  constructor(readonly role: string) {
    super(`That email is already assigned to a ${role.toLowerCase().replaceAll("_", " ")} login.`);
  }
}

export async function prepareEmailForNewAccess(
  database: Database,
  input: {
    actorId: string;
    email: string;
    destinationRole: string;
    allowBuyerReuse: boolean;
  },
) {
  const found = await database.query<ExistingUser>(
    `SELECT u.id,u.email,u.display_name,u.system_role,u.status,
            membership.organization_id,membership.company
       FROM users u
       LEFT JOIN LATERAL (
         SELECT m.organization_id,o.display_name AS company
           FROM organization_memberships m
           JOIN organizations o ON o.id=m.organization_id
          WHERE m.user_id=u.id AND o.organization_type='WHOLESALE_BUYER'
          ORDER BY CASE WHEN m.membership_role='OWNER' THEN 0 ELSE 1 END,m.created_at
          LIMIT 1
       ) membership ON TRUE
      WHERE LOWER(u.email)=LOWER($1)
      LIMIT 1
      FOR UPDATE OF u`,
    [input.email],
  );
  const existing = found.rows[0];
  if (!existing) return { retired: false as const };
  if (existing.system_role !== "BUYER")
    throw new EmailAlreadyAssignedError(existing.system_role);
  if (!input.allowBuyerReuse)
    throw new BuyerEmailReuseRequiredError(existing.email, existing.company);

  const archivedEmail = `retired-${existing.id}@accounts.hifivesupply.invalid`;
  await database.query(
    `UPDATE users
        SET email=$2,
            retired_original_email=COALESCE(retired_original_email,email),
            login_retired_at=CURRENT_TIMESTAMP,
            login_retired_by=$3,
            status='DISABLED',
            updated_at=CURRENT_TIMESTAMP
      WHERE id=$1 AND system_role='BUYER'`,
    [existing.id, archivedEmail, input.actorId],
  );
  await database.query(
    `UPDATE user_credentials
        SET reset_token_hash=NULL,reset_token_expires_at=NULL,failed_attempts=0,locked_until=NULL
      WHERE user_id=$1`,
    [existing.id],
  );
  await database.query(
    "UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND revoked_at IS NULL",
    [existing.id],
  );
  await database.query(
    `INSERT INTO audit_events (
       id,actor_user_id,organization_id,action,aggregate_type,aggregate_id,before_json,after_json
     ) VALUES ($1,$2,$3,'BUYER_LOGIN_RETIRED_FOR_ACCESS_REUSE','USER',$4,$5,$6)`,
    [
      randomUUID(),
      input.actorId,
      existing.organization_id,
      existing.id,
      { email: existing.email, role: existing.system_role, status: existing.status },
      { archivedEmail, destinationRole: input.destinationRole, status: "DISABLED" },
    ],
  );
  return {
    retired: true as const,
    buyerUserId: existing.id,
    organizationId: existing.organization_id,
    company: existing.company,
  };
}
