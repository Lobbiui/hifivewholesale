import { promises as fs } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

async function main() {
  const database = new PGlite();
  try {
    const directory = path.join(process.cwd(), "db", "migrations");
    for (const file of (await fs.readdir(directory)).filter((name) => name.endsWith(".sql")).sort())
      await database.exec(await fs.readFile(path.join(directory, file), "utf8"));

    await database.exec(`
      INSERT INTO organizations (id,legal_name,display_name,organization_type,status)
      VALUES ('report-customer','Report Customer LLC','Report Customer','WHOLESALE_BUYER','APPROVED');
      INSERT INTO users (id,email,display_name,system_role,status)
      VALUES ('report-buyer','report@example.com','Report Buyer','BUYER','ACTIVE');
      INSERT INTO products (id,name,brand,category,status)
      VALUES ('report-product','HiFive Exotic Hemp Flower','HiFive','Flower','PUBLISHED');
      INSERT INTO order_requests (
        id,order_number,invoice_number,organization_id,buyer_user_id,state,fulfillment_method,
        contact_email,estimated_total_cents,pricing_pending,idempotency_key,payment_status,
        amount_paid_cents,amount_refunded_cents,paid_at,card_fee_paid_cents
      ) VALUES (
        'report-order','HF-REPORT','001523','report-customer','report-buyer','CONVERTED','SHIP',
        'report@example.com',3000,FALSE,'report-key','PAID',3000,500,CURRENT_TIMESTAMP,90
      );
      INSERT INTO order_request_items (
        id,order_request_id,catalog_product_id,product_name_snapshot,quantity_cases,
        case_price_cents,line_subtotal_cents,hdcp_tax_cents,product_snapshot_json
      ) VALUES (
        'report-item','report-order','report-product:standard','HiFive Exotic Hemp Flower — Standard',1,
        3000,3000,0,'{"productId":"report-product","sellingUnit":"UNIT"}'::jsonb
      );
      INSERT INTO payment_transactions (
        id,order_request_id,operation,status,amount_cents,principal_amount_cents,card_fee_cents,
        provider_transaction_id,idempotency_key,updated_at
      ) VALUES (
        'report-charge','report-order','CHARGE','APPROVED',3090,3000,90,
        'report-provider','report-charge-key',CURRENT_TIMESTAMP
      );
    `);

    const report = await database.query<{
      invoice_number: string;
      principal_amount_cents: number;
      card_fee_cents: number;
      amount_cents: number;
      items: unknown;
    }>(`
      SELECT COALESCE(r.invoice_number,r.order_number) AS invoice_number,
             t.principal_amount_cents,t.card_fee_cents,t.amount_cents,
             jsonb_agg(jsonb_build_object(
               'name',i.product_name_snapshot,'quantity',i.quantity_cases,
               'sellingUnit',COALESCE(i.product_snapshot_json->>'sellingUnit','CASE')
             )) AS items
        FROM payment_transactions t
        JOIN order_requests r ON r.id=t.order_request_id
        JOIN order_request_items i ON i.order_request_id=r.id
        LEFT JOIN products p ON p.id=COALESCE(
          i.product_snapshot_json->>'productId',split_part(i.catalog_product_id,':',1)
        )
       WHERE t.operation='CHARGE' AND t.status='APPROVED'
         AND t.updated_at>=date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago'
         AND t.updated_at<(date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')+INTERVAL '1 day') AT TIME ZONE 'America/Chicago'
         AND r.organization_id='report-customer'
         AND i.product_name_snapshot ILIKE '%Exotic Hemp Flower%'
         AND p.category='Flower'
       GROUP BY r.id,t.id
    `);
    const row = report.rows[0];
    const items = Array.isArray(row?.items) ? row.items as Record<string, unknown>[] : [];
    if (row?.invoice_number !== "001523" || Number(row.principal_amount_cents) !== 3000 ||
        Number(row.card_fee_cents) !== 90 || Number(row.amount_cents) !== 3090)
      throw new Error("Payment principal, card fee, charged total, or invoice number was not reported correctly.");
    if (items[0]?.sellingUnit !== "UNIT")
      throw new Error("The paid sales report did not preserve the individual selling unit.");

    console.log("Filtered paid sales reporting passed.");
  } finally {
    await database.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
