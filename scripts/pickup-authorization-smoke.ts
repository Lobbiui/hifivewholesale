import { promises as fs } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pickupAuthorizationError } from "../src/lib/pickup-policy";

async function main() {
  const database = new PGlite();
  try {
    const directory = path.join(process.cwd(), "db", "migrations");
    for (const file of (await fs.readdir(directory)).filter((name) => name.endsWith(".sql")).sort())
      await database.exec(await fs.readFile(path.join(directory, file), "utf8"));
    await database.exec(`
      INSERT INTO organizations (id,legal_name,display_name,organization_type,status)
      VALUES ('pickup-test','Pickup Test LLC','Pickup Test','WHOLESALE_BUYER','APPROVED');
    `);
    const initial = await database.query<{ pickup_allowed: boolean }>(
      "SELECT pickup_allowed FROM organizations WHERE id='pickup-test'",
    );
    if (initial.rows[0]?.pickup_allowed !== false)
      throw new Error("New wholesale accounts did not default to pickup denied.");
    if (!pickupAuthorizationError("pickup", initial.rows[0].pickup_allowed))
      throw new Error("An unapproved account was allowed to select pickup.");
    if (pickupAuthorizationError("delivery", initial.rows[0].pickup_allowed))
      throw new Error("Delivery was incorrectly blocked for an unapproved pickup account.");
    await database.exec("UPDATE organizations SET pickup_allowed=TRUE WHERE id='pickup-test'");
    const approved = await database.query<{ pickup_allowed: boolean }>(
      "SELECT pickup_allowed FROM organizations WHERE id='pickup-test'",
    );
    if (pickupAuthorizationError("pickup", approved.rows[0]?.pickup_allowed ?? false))
      throw new Error("An administrator-approved account could not select pickup.");
    console.log("Account-level pickup authorization passed.");
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
