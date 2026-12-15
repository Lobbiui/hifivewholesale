import { promises as fs } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { cardFeeCents, paymentRequirements } from "../src/lib/invoice-terms";
import { invoiceFeeCents, invoiceFeeSchema } from "../src/lib/invoice-fee";

const namedFee = invoiceFeeSchema.parse({ name: "Wholesale Handling", rateBps: 300 });
if (invoiceFeeCents(10_000 + 500 + 1_000, namedFee) !== 345 ||
    invoiceFeeCents(11_500, { ...namedFee, rateBps: 0 }) !== 0 ||
    invoiceFeeCents(11_500, null) !== 0 ||
    invoiceFeeSchema.safeParse({ name: " ", rateBps: 300 }).success ||
    invoiceFeeSchema.safeParse({ name: "Wholesale Handling", rateBps: 301 }).success) {
  throw new Error("Named invoice fee amount or validation failed.");
}

async function main() {
  const database = new PGlite();
  try {
    const directory = path.join(process.cwd(), "db", "migrations");
    for (const file of (await fs.readdir(directory)).filter((name) => name.endsWith(".sql")).sort())
      await database.exec(await fs.readFile(path.join(directory, file), "utf8"));
    await database.exec(`
      INSERT INTO organizations (id,legal_name,display_name,organization_type,status)
      VALUES ('customer','Customer LLC','Customer','WHOLESALE_BUYER','APPROVED');
      INSERT INTO users (id,email,display_name,system_role,status)
      VALUES ('rep','rep@example.com','Sales Rep','SALES_REP','ACTIVE'),
             ('owner','owner@example.com','Owner','SUPER_ADMIN','ACTIVE'),
             ('buyer','buyer@example.com','Buyer','BUYER','ACTIVE');
      INSERT INTO organization_memberships (id,organization_id,user_id,membership_role)
      VALUES ('membership','customer','buyer','OWNER');
      INSERT INTO sales_rep_profiles (user_id,commission_rate_bps,custom_pricing_enabled)
      VALUES ('rep',750,TRUE);
      INSERT INTO sales_rep_customer_assignments (sales_rep_user_id,organization_id,assigned_by_user_id)
      VALUES ('rep','customer','owner');
      INSERT INTO order_requests (
        id,order_number,invoice_number,organization_id,buyer_user_id,state,fulfillment_method,contact_email,
        subtotal_cents,shipping_cents,estimated_total_cents,pricing_pending,idempotency_key,payment_status,order_source,
        created_by_user_id,sales_rep_user_id,invoice_status,invoice_issued_at,invoice_expires_at,
        commission_rate_bps,payment_terms,payment_due_at,deposit_percent_bps,minimum_installment_percent_bps
      ) VALUES ('invoice','HF-INV-TEST','001522','customer','buyer','READY_FOR_CHECKOUT','SHIP',
        'buyer@example.com',10000,1500,11500,FALSE,'invoice-key','UNPAID','MANUAL_INVOICE','rep','rep',
        'ISSUED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+INTERVAL '30 days',750,'NET_15',
        CURRENT_TIMESTAMP+INTERVAL '15 days',5000,2500);
      INSERT INTO products (id,name,brand,category,status)
      VALUES ('flower','HiFive Exotic Hemp Flower','HiFive','Flower','PUBLISHED');
      INSERT INTO product_variants (id,product_id,variant_name,units_per_case,selling_unit,wholesale_price_cents,online_sellable)
      VALUES ('flower-unit','flower','Standard',1,'UNIT',2500,TRUE);
    `);
    const sequence = await database.query<{ value: number | string }>(
      `UPDATE invoice_number_counters SET next_value=next_value+1 WHERE scope='HIFIVE'
       RETURNING next_value-1 AS value`,
    );
    if (Number(sequence.rows[0]?.value) !== 1523)
      throw new Error("The production invoice sequence did not start at 001523.");
    const unit = await database.query<{ selling_unit: string; units_per_case: number }>(
      "SELECT selling_unit,units_per_case FROM product_variants WHERE id='flower-unit'",
    );
    if (unit.rows[0]?.selling_unit !== "UNIT" || unit.rows[0]?.units_per_case !== 1)
      throw new Error("Individual-unit product configuration failed.");
    const deposit = paymentRequirements({ totalCents: 11500, paidCents: 0, terms: "NET_15",
      depositBps: 5000, minimumInstallmentBps: 2500 });
    const laterPayment = paymentRequirements({ totalCents: 11500, paidCents: 5750, terms: "NET_15",
      depositBps: 5000, minimumInstallmentBps: 2500 });
    const afterCredit = paymentRequirements({ totalCents: 11500, paidCents: 1000, terms: "NET_15",
      depositBps: 5000, minimumInstallmentBps: 2500 });
    if (deposit.minimumCents !== 5750 || laterPayment.minimumCents !== 2875 ||
        afterCredit.minimumCents !== 4750 ||
        cardFeeCents(5750, 300, false) !== 0 || cardFeeCents(5750, 300, true) !== 173)
      throw new Error("Net 15 minimums or guarded card-fee calculation failed.");
    const editable = await database.query<{ id: string }>(
      `UPDATE order_requests SET shipping_cents=1500,estimated_total_cents=11500,updated_at=CURRENT_TIMESTAMP
        WHERE id='invoice' AND order_source='MANUAL_INVOICE' AND invoice_status='ISSUED'
          AND payment_status='UNPAID' AND CURRENT_TIMESTAMP<invoice_expires_at
        RETURNING id`,
    );
    if (editable.rows[0]?.id !== "invoice")
      throw new Error("An active unpaid manual invoice could not be edited.");
    await database.exec(`
      INSERT INTO payment_transactions (
        id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
        provider_transaction_id,idempotency_key
      ) VALUES ('deposit','invoice','CHARGE','APPROVED',5750,5750,0,'deposit-provider','deposit-key');
      UPDATE order_requests SET payment_status='PARTIALLY_PAID',amount_paid_cents=5750,
        invoice_status='PARTIALLY_PAID',commission_earned_cents=0 WHERE id='invoice';
    `);
    const partial = await database.query<{ commission_earned_cents: number; amount_paid_cents: number }>(
      "SELECT commission_earned_cents,amount_paid_cents FROM order_requests WHERE id='invoice'",
    );
    if (partial.rows[0]?.commission_earned_cents !== 0 || partial.rows[0]?.amount_paid_cents !== 5750)
      throw new Error("A partial payment incorrectly earned commission or recorded the wrong principal.");
    await database.exec(`
      INSERT INTO payment_transactions (
        id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
        provider_transaction_id,idempotency_key
      ) VALUES ('balance','invoice','CHARGE','APPROVED',5750,5750,0,'balance-provider','balance-key');
      UPDATE order_requests SET payment_status='PAID',amount_paid_cents=estimated_total_cents,
        invoice_status='PAID',commission_earned_cents=ROUND(subtotal_cents*commission_rate_bps/10000.0)::int,
        paid_at=CURRENT_TIMESTAMP WHERE id='invoice';
    `);
    const paid = await database.query<{ commission_earned_cents: number; remaining_days: number; fulfillment_method: string }>(
      `SELECT commission_earned_cents,fulfillment_method,
        FLOOR(EXTRACT(EPOCH FROM (invoice_expires_at-invoice_issued_at))/86400)::int AS remaining_days
       FROM order_requests WHERE id='invoice'`,
    );
    if (paid.rows[0]?.commission_earned_cents !== 750 || paid.rows[0]?.remaining_days !== 30 || paid.rows[0]?.fulfillment_method !== "SHIP")
      throw new Error("Manual invoice shipping, commission, or retention calculation failed.");
    const locked = await database.query<{ id: string }>(
      `UPDATE order_requests SET shipping_cents=0
        WHERE id='invoice' AND order_source='MANUAL_INVOICE' AND invoice_status='ISSUED'
          AND payment_status='UNPAID' AND CURRENT_TIMESTAMP<invoice_expires_at
        RETURNING id`,
    );
    if (locked.rows[0])
      throw new Error("A paid invoice remained editable.");
    await database.exec(`UPDATE order_requests SET amount_refunded_cents=2500,
      payment_status='PARTIALLY_REFUNDED',commission_earned_cents=0
      WHERE id='invoice'`);
    const refunded = await database.query<{ commission_earned_cents: number }>(
      "SELECT commission_earned_cents FROM order_requests WHERE id='invoice'",
    );
    if (refunded.rows[0]?.commission_earned_cents !== 0)
      throw new Error("A refunded invoice retained earned commission.");
    console.log("Sales representative and manual invoice workflow passed.");
  } finally {
    await database.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
