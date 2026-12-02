import type { Database } from "./database";

type CounterRow = { value: number | string; width: number };

export async function issueInvoiceNumber(database: Database) {
  const result = await database.query<CounterRow>(
    `UPDATE invoice_number_counters
        SET next_value=next_value+1,updated_at=CURRENT_TIMESTAMP
      WHERE scope='HIFIVE'
      RETURNING next_value-1 AS value,width`,
  );
  const row = result.rows[0];
  if (!row) throw new Error("The HiFive invoice number counter is unavailable.");
  return String(row.value).padStart(Number(row.width), "0");
}
