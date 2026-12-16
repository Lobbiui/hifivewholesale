ALTER TABLE account_credit_entries DROP CONSTRAINT account_credit_entries_check;

ALTER TABLE account_credit_entries ADD CONSTRAINT account_credit_entries_check CHECK (
  amount_cents <> 0 AND (payment_transaction_id IS NULL OR amount_cents < 0)
);
