export const unpaidEditableOrderSql = `
  r.payment_status='UNPAID' AND r.amount_paid_cents=0
  AND r.state NOT IN ('DECLINED','CONVERTED')
  AND (
    (r.order_source='BUYER_CHECKOUT' AND r.invoice_status IS NULL)
    OR (r.order_source='MANUAL_INVOICE' AND r.invoice_status='ISSUED'
      AND CURRENT_TIMESTAMP<r.invoice_expires_at)
  )
`;

export const orderEditBlockersSql = `
  NOT EXISTS (
    SELECT 1 FROM payment_transactions p WHERE p.order_request_id=r.id
      AND (p.status='PENDING' OR (p.operation='CHARGE' AND p.status IN ('HELD','ERROR')))
  )
  AND NOT EXISTS (
    SELECT 1 FROM order_fulfillments f WHERE f.order_request_id=r.id
      AND (f.status IN ('SHIPPED','OUT_FOR_DELIVERY','DELIVERED','DELIVERY_EXCEPTION') OR f.shipped_at IS NOT NULL)
  )
`;
