CREATE TABLE account_credit_entries (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  payment_transaction_id TEXT UNIQUE REFERENCES payment_transactions(id) ON DELETE RESTRICT,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (payment_transaction_id IS NULL AND amount_cents > 0)
    OR (payment_transaction_id IS NOT NULL AND amount_cents < 0)
  )
);

CREATE INDEX account_credit_entries_organization_idx
  ON account_credit_entries(organization_id, created_at DESC);
