ALTER TABLE order_requests ADD COLUMN IF NOT EXISTS invoice_location_json JSONB;
