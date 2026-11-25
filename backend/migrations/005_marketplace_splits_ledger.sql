ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivery_fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (delivery_fee_kobo >= 0),
  ADD COLUMN IF NOT EXISTS courier_fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (courier_fee_kobo >= 0),
  ADD COLUMN IF NOT EXISTS platform_fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (platform_fee_kobo >= 0),
  ADD COLUMN IF NOT EXISTS vendor_net_kobo BIGINT NOT NULL DEFAULT 0 CHECK (vendor_net_kobo >= 0),
  ADD COLUMN IF NOT EXISTS gateway_fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (gateway_fee_kobo >= 0),
  ADD COLUMN IF NOT EXISTS ledger_settlement_reference TEXT;

ALTER TABLE vendors
  ADD COLUMN IF NOT EXISTS paystack_subaccount_code TEXT,
  ADD COLUMN IF NOT EXISTS bank_code TEXT,
  ADD COLUMN IF NOT EXISTS account_number TEXT,
  ADD COLUMN IF NOT EXISTS account_name TEXT,
  ADD COLUMN IF NOT EXISTS payout_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (payout_status IN ('UNVERIFIED', 'VERIFIED', 'SUSPENDED'));

ALTER TABLE couriers
  ADD COLUMN IF NOT EXISTS paystack_subaccount_code TEXT,
  ADD COLUMN IF NOT EXISTS bank_code TEXT,
  ADD COLUMN IF NOT EXISTS account_number TEXT,
  ADD COLUMN IF NOT EXISTS account_name TEXT,
  ADD COLUMN IF NOT EXISTS payout_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (payout_status IN ('UNVERIFIED', 'VERIFIED', 'SUSPENDED'));

CREATE TABLE IF NOT EXISTS ledger_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id UUID REFERENCES orders(id),
  account_type TEXT NOT NULL CHECK (account_type IN ('PLATFORM', 'VENDOR', 'COURIER', 'ESCROW_HOLD', 'REFUND_LIABILITY')),
  owner_id UUID,
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  reference TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'ORDER_PAYMENT', 'PLATFORM_COMMISSION', 'VENDOR_EARNING',
    'COURIER_EARNING', 'GATEWAY_FEE', 'REFUND_REVERSAL', 'PAYOUT'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ledger_entries_order_idx ON ledger_entries (order_id, created_at);
CREATE INDEX IF NOT EXISTS ledger_entries_owner_idx ON ledger_entries (account_type, owner_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_idempotency_idx
  ON ledger_entries (order_id, reference, entry_type, account_type, direction);

CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END;
$$;

DROP TRIGGER IF EXISTS prevent_ledger_update ON ledger_entries;
CREATE TRIGGER prevent_ledger_update
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS marketplace_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('VENDOR', 'COURIER')),
  recipient_id UUID NOT NULL,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  provider_payout_reference TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'CONFIRMED'
    CHECK (status IN ('CONFIRMED', 'RECONCILIATION_REQUIRED')),
  confirmed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider_payout_reference)
);
