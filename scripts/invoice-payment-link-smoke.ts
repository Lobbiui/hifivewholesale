import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDatabase, closeDatabase } from "../src/lib/server/database";
import { runMigrations } from "../src/lib/server/migrations";
import { invoicePaymentUrl, paymentLinkReference } from "../src/lib/server/invoice-link";
import { POST } from "../src/app/api/invoice-payment/route";

async function main() {
  const root = process.cwd();
  const temp = await mkdtemp(join(tmpdir(), "hifive-link-"));
  delete process.env.DATABASE_URL;
  process.env.INVOICE_PAYMENT_LINK_SECRET = randomBytes(32).toString("hex");
  process.env.NEXT_PUBLIC_SITE_URL = "https://hifivesupply.com";
  process.env.AUTHORIZE_NET_ENVIRONMENT = "sandbox";
  process.env.AUTHORIZE_NET_ENABLED = "true";
  process.env.AUTHORIZE_NET_CARD_FEE_ENABLED = "false";
  process.env.AUTHORIZE_NET_API_LOGIN_ID = "test";
  process.env.AUTHORIZE_NET_TRANSACTION_KEY = "test";
  process.env.AUTHORIZE_NET_PUBLIC_CLIENT_KEY = "test";
  const original = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://apitest.authorize.net/xml/v1/request.api");
    const request = JSON.parse(String(init?.body)).createTransactionRequest.transactionRequest;
    assert.equal(request.transactionType, "authCaptureTransaction");
    attempts++;
    return Response.json({ transactionResponse: { responseCode: "1", transId: randomUUID() } });
  };
  try {
    process.chdir(temp);
    const database = await getDatabase();
    assert.equal(database.engine, "pglite");
    await runMigrations(database, join(root, "db", "migrations"));
    await database.exec(`
      INSERT INTO organizations (id,legal_name,display_name,organization_type,status)
        VALUES ('co','Example LLC','Example','WHOLESALE_BUYER','APPROVED');
      INSERT INTO users (id,email,display_name,system_role,status)
        VALUES ('buyer','buyer@example.test','Purchaser','BUYER','ACTIVE');
      INSERT INTO order_requests (
        id,order_number,organization_id,buyer_user_id,state,fulfillment_method,contact_email,
        subtotal_cents,shipping_cents,estimated_total_cents,pricing_pending,idempotency_key,payment_status,order_source,
        invoice_status,invoice_issued_at,invoice_expires_at,payment_terms,deposit_percent_bps,
        minimum_installment_percent_bps,invoice_notes
      ) SELECT id,id,'co','buyer','READY_FOR_CHECKOUT','DELIVERY','buyer@example.test',10000,1000,
        11000,FALSE,id,'UNPAID','MANUAL_INVOICE','ISSUED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+INTERVAL '30 days',
        'NET_15',5000,2500,'internal-only'
        FROM (VALUES ('active'),('other'),('expired'),('void'),('refunded'),('stock')) AS examples(id);
      UPDATE order_requests SET invoice_expires_at=CURRENT_TIMESTAMP-INTERVAL '1 minute' WHERE id='expired';
      UPDATE order_requests SET invoice_status='VOID' WHERE id='void';
      UPDATE order_requests SET payment_status='REFUNDED' WHERE id='refunded';
      INSERT INTO order_request_items (
        id,order_request_id,catalog_product_id,product_name_snapshot,quantity_cases,
        case_price_cents,line_subtotal_cents,product_snapshot_json
      ) SELECT id,id,'custom:example','Line for '||id,2,5000,10000,
         CASE WHEN id='stock' THEN '{}'::jsonb ELSE '{"lineType":"CUSTOM"}'::jsonb END
        FROM order_requests;
    `);
    const link = async (id: string) => {
      const result = await database.query<{invoice_payment_ref: string}>(
        "SELECT invoice_payment_ref FROM order_requests WHERE id=$1", [id],
      );
      const token = new URL(invoicePaymentUrl(result.rows[0].invoice_payment_ref)!).hash.slice(1);
      assert.equal(paymentLinkReference(token), result.rows[0].invoice_payment_ref);
      return token;
    };
    const request = async (body: object) => POST(new Request("https://hifivesupply.com/api/invoice-payment", {
      method: "POST", headers: { origin: "https://hifivesupply.com", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    const view = (token: string) => request({ action: "view", token });
    const charge = (token: string, revision: string, cents: number, key = randomUUID(), expected = cents) =>
      request({ action: "pay", token, payment: {
        revision, principalAmountCents: cents, expectedChargeCents: expected, idempotencyKey: key,
        opaqueData: { dataDescriptor: "COMMON.ACCEPT.INAPP.PAYMENT", dataValue: "isolated-payment-test-nonce" },
      } });
    const token = await link("active");
    for (const invalid of ["active", token.slice(1), token.slice(0,-1) + (token.endsWith("a") ? "b" : "a"),
      await link("void"), await link("expired"), await link("refunded")]) {
      assert.equal((await view(invalid)).status, 404);
      assert.equal((await charge(invalid, "invalid", 11000)).status, 404);
    }
    assert.equal((await request({ action: "view", token, id: "other" })).status, 422);
    const other = await link("other");
    const otherInvoice = (await (await view(other)).json()).invoice;
    assert.equal((await charge(other, otherInvoice.revision, 5500, randomUUID(), 1)).status, 409);
    await database.exec("UPDATE order_requests SET invoice_payment_ref=gen_random_uuid() WHERE id='other'");
    assert.equal((await view(other)).status, 404);
    assert.equal((await view(await link("other"))).status, 200);
    const forbidden = await POST(new Request("https://hifivesupply.com/api/invoice-payment", {
      method: "POST", headers: { origin: "https://outside.example", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "view", token }),
    }));
    assert.equal(forbidden.status, 403);
    const initial = await view(token);
    assert.match(initial.headers.get("cache-control")!, /no-store/);
    const summary = (await initial.json()).invoice;
    assert.equal(summary.minimum, 5500);
    assert.equal(summary.items[0].name, "Line for active");
    assert.doesNotMatch(JSON.stringify(summary), /buyer@example|internal-only|transactionKey/);
    const insufficient = await link("stock");
    const stock = (await (await view(insufficient)).json()).invoice;
    assert.equal(stock.available, false);
    assert.equal((await charge(insufficient, stock.revision, 5500)).status, 409);
    assert.equal((await charge(token, summary.revision, 5499)).status, 422);
    assert.equal((await charge(token, summary.revision, 11001)).status, 422);
    assert.equal(attempts, 0);
    const key = randomUUID();
    assert.equal((await charge(token, summary.revision, 5500, key)).status, 201);
    const partial = (await (await view(token)).json()).invoice;
    assert.equal(partial.minimum, 2750);
    assert.equal(partial.balance, 5500);
    assert.equal((await charge(token, partial.revision, 2750, key)).status, 409);
    assert.equal((await charge(token, summary.revision, 5500)).status, 409);
    assert.equal((await charge(token, partial.revision, 2749)).status, 422);
    assert.equal((await charge(token, partial.revision, 5500)).status, 201);
    assert.equal((await view(token)).status, 404);
    assert.equal((await charge(token, partial.revision, 5500)).status, 404);
    assert.equal(attempts, 2);
    console.log("Invoice link scope, lifecycle, totals, stock, Net 15 and duplicate checks passed.");
  } finally {
    globalThis.fetch = original;
    await closeDatabase();
    process.chdir(root);
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Invoice payment link test failed.");
  process.exitCode = 1;
});
