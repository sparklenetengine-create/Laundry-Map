import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateOrderSplit, formatKoboAsNaira } from './marketplace.js';

test('calculates exact integer kobo splits and deterministic rounding', () => {
  const cases = [
    { subtotal: 250000n, delivery: 150000n, bps: 1500n },
    { subtotal: 1n, delivery: 1n, bps: 3333n },
    { subtotal: 2501n, delivery: 499n, bps: 1500n },
  ];
  for (const value of cases) {
    const split = calculateOrderSplit(value.subtotal, value.delivery, value.bps);
    assert.equal(
      split.vendorNetKobo + split.courierFeeKobo + split.platformFeeKobo,
      split.totalKobo,
    );
    assert.equal(split.courierFeeKobo, split.deliveryFeeKobo);
  }
});

test('formats kobo as an exact NGN string without floating-point division', () => {
  assert.equal(formatKoboAsNaira(250000n), '2500.00');
  assert.equal(formatKoboAsNaira(125050n), '1250.50');
});
