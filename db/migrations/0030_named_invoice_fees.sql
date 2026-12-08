ALTER TABLE order_requests
  ADD COLUMN IF NOT EXISTS invoice_fee_name TEXT CHECK (
    invoice_fee_name IS NULL OR char_length(invoice_fee_name) BETWEEN 1 AND 80
  ),
  ADD COLUMN IF NOT EXISTS invoice_fee_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (
    invoice_fee_rate_bps BETWEEN 0 AND 300
  ),
  ADD COLUMN IF NOT EXISTS invoice_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (
    invoice_fee_cents >= 0
  );
