ALTER TABLE order_requests
  ADD COLUMN IF NOT EXISTS shipping_address_json JSONB;
