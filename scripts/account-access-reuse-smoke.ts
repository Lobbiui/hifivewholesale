import { promises as fs } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "../src/lib/server/database";
import {
  BuyerEmailReuseRequiredError,
  prepareEmailForNewAccess,
} from "../src/lib/server/retire-buyer-login";

async function main() {
  const database = new PGlite();
  try {
    const directory = path.join(process.cwd(), "db", "migrations");
    for (const file of (await fs.readdir(directory)).filter((name) => name.endsWith(".sql")).sort())
      await database.exec(await fs.readFile(path.join(directory, file), "utf8"));

    await database.query(
      `INSERT INTO users (id,email,display_name,system_role,status) VALUES
       ('owner','owner@example.test','Owner','SUPER_ADMIN','ACTIVE'),
       ('buyer','buyer@example.test','Buyer Contact','BUYER','ACTIVE')`,
    );
    await database.query(
      `INSERT INTO user_credentials (user_id,password_hash,reset_token_hash,reset_token_expires_at)
       VALUES ('buyer','hashed','pending-reset',CURRENT_TIMESTAMP+INTERVAL '1 day')`,
    );
    await database.query(
      `INSERT INTO organizations (id,legal_name,display_name,organization_type,status)
       VALUES ('customer','Buyer Company','Buyer Company','WHOLESALE_BUYER','APPROVED')`,
    );
    await database.query(
      `INSERT INTO organization_memberships (id,organization_id,user_id,membership_role)
       VALUES ('membership','customer','buyer','OWNER')`,
    );
    await database.query(
      `INSERT INTO sessions (id,user_id,token_hash,expires_at)
       VALUES ('session','buyer','session-token',CURRENT_TIMESTAMP+INTERVAL '1 day')`,
    );

    const adapter = database as unknown as Database;
    let confirmationRequired = false;
    try {
      await prepareEmailForNewAccess(adapter, {
        actorId: "owner",
        email: "buyer@example.test",
        destinationRole: "ADMIN",
        allowBuyerReuse: false,
      });
    } catch (error) {
      confirmationRequired = error instanceof BuyerEmailReuseRequiredError;
    }
    if (!confirmationRequired)
      throw new Error("An existing buyer email did not require explicit confirmation.");

    await prepareEmailForNewAccess(adapter, {
      actorId: "owner",
      email: "buyer@example.test",
      destinationRole: "ADMIN",
      allowBuyerReuse: true,
    });
    await database.query(
      `INSERT INTO users (id,email,display_name,system_role,status)
       VALUES ('staff','buyer@example.test','Staff Contact','ADMIN','ACTIVE')`,
    );

    const retired = await database.query<{
      email: string;
      retired_original_email: string | null;
      status: string;
      login_retired_at: string | null;
    }>("SELECT email,retired_original_email,status,login_retired_at FROM users WHERE id='buyer'");
    const buyer = retired.rows[0];
    if (!buyer || buyer.email === "buyer@example.test" || buyer.retired_original_email !== "buyer@example.test" || buyer.status !== "DISABLED" || !buyer.login_retired_at)
      throw new Error("The buyer login was not safely retired.");

    const retained = await database.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM organization_memberships
        WHERE organization_id='customer' AND user_id='buyer'`,
    );
    if (retained.rows[0]?.count !== 1)
      throw new Error("The wholesale customer membership was not retained.");

    const security = await database.query<{ reset_token_hash: string | null; revoked_at: string | null }>(
      `SELECT c.reset_token_hash,s.revoked_at FROM user_credentials c
       JOIN sessions s ON s.user_id=c.user_id WHERE c.user_id='buyer'`,
    );
    if (security.rows[0]?.reset_token_hash || !security.rows[0]?.revoked_at)
      throw new Error("The retired buyer credential or session remained active.");

    const contact = await database.query<{ email: string }>(
      "SELECT COALESCE(retired_original_email,email) AS email FROM users WHERE id='buyer'",
    );
    if (contact.rows[0]?.email !== "buyer@example.test")
      throw new Error("The retained customer contact email was lost.");

    console.log("Buyer login retirement, history retention, and email reuse passed.");
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
