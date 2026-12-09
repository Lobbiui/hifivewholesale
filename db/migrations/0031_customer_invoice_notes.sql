ALTER TABLE order_requests
  ADD COLUMN IF NOT EXISTS customer_invoice_notes TEXT;
