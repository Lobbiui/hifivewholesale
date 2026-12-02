ALTER TABLE order_requests
  ADD COLUMN IF NOT EXISTS payment_terms TEXT NOT NULL DEFAULT 'DUE_IN_FULL',
  ADD COLUMN IF NOT EXISTS payment_due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deposit_percent_bps INTEGER NOT NULL DEFAULT 10000,
  ADD COLUMN IF NOT EXISTS minimum_installment_percent_bps INTEGER NOT NULL DEFAULT 10000,
  ADD COLUMN IF NOT EXISTS card_fee_rate_bps INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS card_fee_paid_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_payment_terms_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_payment_terms_check
  CHECK (payment_terms IN ('DUE_IN_FULL','NET_15'));

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_deposit_percent_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_deposit_percent_check
  CHECK (deposit_percent_bps BETWEEN 1 AND 10000);

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_minimum_installment_percent_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_minimum_installment_percent_check
  CHECK (minimum_installment_percent_bps BETWEEN 1 AND 10000);

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_card_fee_rate_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_card_fee_rate_check
  CHECK (card_fee_rate_bps BETWEEN 0 AND 300);

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_card_fee_paid_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_card_fee_paid_check
  CHECK (card_fee_paid_cents >= 0);

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_payment_status_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_payment_status_check CHECK (
    payment_status IN (
      'UNPAID','PENDING','PARTIALLY_PAID','PAID','HELD','DECLINED','FAILED',
      'VOIDED','PARTIALLY_REFUNDED','REFUNDED'
    )
  );

ALTER TABLE order_requests
  DROP CONSTRAINT IF EXISTS order_requests_invoice_status_check;
ALTER TABLE order_requests
  ADD CONSTRAINT order_requests_invoice_status_check CHECK (
    invoice_status IS NULL OR invoice_status IN ('DRAFT','ISSUED','PARTIALLY_PAID','PAID','VOID')
  );

UPDATE order_requests
   SET payment_due_at=COALESCE(invoice_issued_at,submitted_at),
       deposit_percent_bps=10000,
       minimum_installment_percent_bps=10000
 WHERE payment_due_at IS NULL;

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS principal_amount_cents INTEGER,
  ADD COLUMN IF NOT EXISTS card_fee_cents INTEGER NOT NULL DEFAULT 0;

UPDATE payment_transactions
   SET principal_amount_cents=amount_cents
 WHERE principal_amount_cents IS NULL;

ALTER TABLE payment_transactions
  ALTER COLUMN principal_amount_cents SET NOT NULL;

ALTER TABLE payment_transactions
  DROP CONSTRAINT IF EXISTS payment_transactions_principal_amount_check;
ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_principal_amount_check
  CHECK (principal_amount_cents >= 0);

ALTER TABLE payment_transactions
  DROP CONSTRAINT IF EXISTS payment_transactions_card_fee_check;
ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_card_fee_check
  CHECK (card_fee_cents >= 0 AND amount_cents=principal_amount_cents+card_fee_cents);

CREATE INDEX IF NOT EXISTS order_requests_payment_due_idx
  ON order_requests(payment_due_at)
  WHERE invoice_status IN ('ISSUED','PARTIALLY_PAID');
