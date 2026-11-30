ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_fulfillment_method_check;

ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_fulfillment_method_check
  CHECK (fulfillment_method IN ('PICKUP', 'DELIVERY', 'SHIP'));
