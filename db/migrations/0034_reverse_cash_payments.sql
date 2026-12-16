ALTER TABLE payment_transactions DROP CONSTRAINT payment_transactions_status_check;

ALTER TABLE payment_transactions ADD CONSTRAINT payment_transactions_status_check CHECK (
  status IN ('PENDING','APPROVED','DECLINED','HELD','ERROR')
  OR (status='REVERSED' AND provider IN ('PAPER_CHECK','CASH') AND operation='CHARGE')
);
