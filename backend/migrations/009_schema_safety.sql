CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('INITIALIZED', 'SUCCESS', 'FAILED', 'RECONCILIATION_REQUIRED', 'REFUNDED'));

CREATE INDEX IF NOT EXISTS orders_vendor_acceptance_deadline_idx
  ON orders (vendor_response_deadline)
  WHERE status = 'CREATED' AND payment_status = 'PAID' AND vendor_accepted_at IS NULL;
