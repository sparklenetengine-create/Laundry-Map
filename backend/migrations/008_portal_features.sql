ALTER TYPE laundry_service ADD VALUE IF NOT EXISTS 'EXPRESS_6H';
ALTER TYPE laundry_service ADD VALUE IF NOT EXISTS 'DUVET_BEDDING';
ALTER TYPE laundry_service ADD VALUE IF NOT EXISTS 'IRONING_ONLY';

ALTER TABLE vendors
  ADD COLUMN IF NOT EXISTS capacity_status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (capacity_status IN ('OPEN', 'BUSY', 'CLOSED'));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS seed_key TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS courier_presence (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 1000),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolution TEXT,
  resolved_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS order_disputes_status_created_idx
  ON order_disputes (status, created_at DESC);
