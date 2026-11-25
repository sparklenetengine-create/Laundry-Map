import type { PoolClient } from 'pg';

export interface OrderSplit {
  subtotalKobo: bigint;
  deliveryFeeKobo: bigint;
  courierFeeKobo: bigint;
  platformFeeKobo: bigint;
  vendorNetKobo: bigint;
  totalKobo: bigint;
}

export function calculateOrderSplit(
  subtotalKobo: bigint,
  deliveryFeeKobo: bigint,
  courierFeeBasisPoints: bigint,
) {
  if (subtotalKobo <= 0n || deliveryFeeKobo < 0n || courierFeeBasisPoints < 0n) {
    throw new Error('INVALID_SPLIT_INPUT');
  }
  const platformFeeKobo = (subtotalKobo * courierFeeBasisPoints + 5_000n) / 10_000n;
  const vendorNetKobo = subtotalKobo - platformFeeKobo;
  const totalKobo = subtotalKobo + deliveryFeeKobo;
  if (platformFeeKobo > subtotalKobo || vendorNetKobo + deliveryFeeKobo + platformFeeKobo !== totalKobo) {
    throw new Error('INVALID_SPLIT_CALCULATION');
  }
  return {
    subtotalKobo,
    deliveryFeeKobo,
    courierFeeKobo: deliveryFeeKobo,
    platformFeeKobo,
    vendorNetKobo,
    totalKobo,
  } satisfies OrderSplit;
}

export function formatKoboAsNaira(kobo: bigint) {
  return `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, '0')}`;
}

export async function insertLedgerEntry(
  client: PoolClient,
  entry: {
    orderId: string | null;
    accountType: 'PLATFORM' | 'VENDOR' | 'COURIER' | 'ESCROW_HOLD' | 'REFUND_LIABILITY';
    ownerId: string | null;
    direction: 'CREDIT' | 'DEBIT';
    amountKobo: bigint;
    reference: string;
    entryType: 'ORDER_PAYMENT' | 'PLATFORM_COMMISSION' | 'VENDOR_EARNING' | 'COURIER_EARNING' | 'GATEWAY_FEE' | 'REFUND_REVERSAL' | 'PAYOUT';
  },
) {
  await client.query(
    `INSERT INTO ledger_entries
      (order_id, account_type, owner_id, direction, amount_kobo, currency, reference, entry_type)
     VALUES ($1, $2, $3, $4, $5, 'NGN', $6, $7)
     ON CONFLICT (order_id, reference, entry_type, account_type, direction) DO NOTHING`,
    [entry.orderId, entry.accountType, entry.ownerId, entry.direction, entry.amountKobo.toString(), entry.reference, entry.entryType],
  );
}

export async function insertBalancedLedgerPair(
  client: PoolClient,
  orderId: string | null,
  reference: string,
  entryType: 'ORDER_PAYMENT' | 'PLATFORM_COMMISSION' | 'VENDOR_EARNING' | 'COURIER_EARNING' | 'GATEWAY_FEE' | 'REFUND_REVERSAL' | 'PAYOUT',
  credit: {
    accountType: 'PLATFORM' | 'VENDOR' | 'COURIER' | 'ESCROW_HOLD' | 'REFUND_LIABILITY';
    ownerId: string | null;
  },
  debit: {
    accountType: 'PLATFORM' | 'VENDOR' | 'COURIER' | 'ESCROW_HOLD' | 'REFUND_LIABILITY';
    ownerId: string | null;
  },
  amountKobo: bigint,
) {
  if (amountKobo < 0n) throw new Error('INVALID_LEDGER_AMOUNT');
  await insertLedgerEntry(client, {
    orderId, accountType: credit.accountType, ownerId: credit.ownerId,
    direction: 'CREDIT', amountKobo, reference, entryType,
  });
  await insertLedgerEntry(client, {
    orderId, accountType: debit.accountType, ownerId: debit.ownerId,
    direction: 'DEBIT', amountKobo, reference, entryType,
  });
}
