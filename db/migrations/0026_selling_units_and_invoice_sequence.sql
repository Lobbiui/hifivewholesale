ALTER TABLE product_variants
  ADD COLUMN IF NOT EXISTS selling_unit TEXT NOT NULL DEFAULT 'CASE';

ALTER TABLE product_variants
  DROP CONSTRAINT IF EXISTS product_variants_selling_unit_check;

ALTER TABLE product_variants
  ADD CONSTRAINT product_variants_selling_unit_check
  CHECK (selling_unit IN ('CASE', 'UNIT'));

UPDATE product_variants v
   SET selling_unit='UNIT',units_per_case=1,updated_at=CURRENT_TIMESTAMP
  FROM products p
 WHERE p.id=v.product_id
   AND LOWER(p.name) LIKE '%hifive%exotic%hemp%flower%';

ALTER TABLE order_requests
  ADD COLUMN IF NOT EXISTS invoice_number TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS order_requests_invoice_number_unique
  ON order_requests(invoice_number)
  WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS invoice_number_counters (
  scope TEXT PRIMARY KEY,
  next_value BIGINT NOT NULL CHECK (next_value > 0),
  width INTEGER NOT NULL DEFAULT 6 CHECK (width BETWEEN 1 AND 20),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO invoice_number_counters (scope, next_value, width)
VALUES ('HIFIVE', 1523, 6)
ON CONFLICT (scope) DO NOTHING;
