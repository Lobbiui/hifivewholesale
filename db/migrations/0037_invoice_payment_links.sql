-- Random routing reference only. The URL also requires a server signature.
ALTER TABLE order_requests ADD COLUMN invoice_payment_ref UUID DEFAULT gen_random_uuid() NOT NULL;
CREATE UNIQUE INDEX order_requests_invoice_payment_ref_idx ON order_requests(invoice_payment_ref);

-- A reversed offline settlement or a change of purchaser must never revive an old link.
CREATE FUNCTION rotate_invoice_payment_ref() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.buyer_user_id IS DISTINCT FROM OLD.buyer_user_id
     OR NEW.contact_email IS DISTINCT FROM OLD.contact_email
     OR NEW.invoice_status IN ('PAID','VOID')
     OR NEW.payment_status IN ('PAID','VOIDED','PARTIALLY_REFUNDED','REFUNDED')
     OR NEW.state='DECLINED' THEN
    NEW.invoice_payment_ref = gen_random_uuid();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_payment_ref_lifecycle
  BEFORE UPDATE ON order_requests FOR EACH ROW
  WHEN (OLD.order_source='MANUAL_INVOICE')
  EXECUTE FUNCTION rotate_invoice_payment_ref();

CREATE TABLE invoice_link_deliveries (
  order_request_id TEXT PRIMARY KEY REFERENCES order_requests(id) ON DELETE CASCADE,
  last_sent_at TIMESTAMPTZ NOT NULL
);
