import test from 'node:test';
import assert from 'node:assert/strict';
import { DECIMALS, toUnits, formatUnits, splitUnits } from '../src/shared/money.js';

const ROWS = [{ key: 'o', bps: 7000 }, { key: 'v', bps: 2500 }, { key: 'p', bps: 500 }];
const sum = (parts) => parts.reduce((s, p) => s + p.units, 0);

test('DECIMALS is 6 (tUSDC)', () => {
  assert.equal(DECIMALS, 6);
});

test('splitUnits 10 tUSDC → 7.00 / 2.50 / 0.50', () => {
  assert.deepEqual(splitUnits(10000000, ROWS), [
    { key: 'o', units: 7000000 },
    { key: 'v', units: 2500000 },
    { key: 'p', units: 500000 },
  ]);
});

test('splitUnits 3 tUSDC keeps the total and formats 2.10 / 0.75 / 0.15', () => {
  const parts = splitUnits(3000000, ROWS);
  assert.equal(sum(parts), 3000000);
  assert.deepEqual(parts.map((p) => formatUnits(p.units)), ['2.10', '0.75', '0.15']);
});

test('splitUnits gives the rounding remainder to the first row (total 1 unit)', () => {
  const parts = splitUnits(1, [{ key: 'a', bps: 3333 }, { key: 'b', bps: 3333 }, { key: 'c', bps: 3334 }]);
  assert.equal(sum(parts), 1);
  assert.deepEqual(parts, [{ key: 'a', units: 1 }, { key: 'b', units: 0 }, { key: 'c', units: 0 }]);
});

test('splitUnits never loses or invents units', () => {
  const rows = [{ key: 'a', bps: 3333 }, { key: 'b', bps: 3333 }, { key: 'c', bps: 3334 }];
  for (const total of [0, 1, 2, 7, 99, 100001, 3000000, 9999999, 123456789]) {
    assert.equal(sum(splitUnits(total, rows)), total, `total ${total}`);
  }
});

test('splitUnits throws when bps do not add up to 10000', () => {
  assert.throws(() => splitUnits(10000000, [{ key: 'o', bps: 7000 }, { key: 'v', bps: 2499 }, { key: 'p', bps: 500 }]));
  assert.throws(() => splitUnits(10000000, [{ key: 'o', bps: 10001 }]));
});

test('splitUnits rejects bad input', () => {
  assert.throws(() => splitUnits(10000000, []), 'no rows');
  assert.throws(() => splitUnits(10000000, [{ key: 'a', bps: 10500 }, { key: 'b', bps: -500 }]), 'negative bps');
  assert.throws(() => splitUnits(10000000, [{ key: 'a', bps: 9999.5 }, { key: 'b', bps: 0.5 }]), 'fractional bps');
  assert.throws(() => splitUnits(1.5, ROWS), 'fractional total');
  assert.throws(() => splitUnits(-1, ROWS), 'negative total');
  assert.throws(() => splitUnits('10000000', ROWS), 'string total');
});

test('toUnits converts decimal text to integer units', () => {
  assert.equal(toUnits('10'), 10000000);
  assert.equal(toUnits('0.5'), 500000);
  assert.equal(toUnits('3'), 3000000);
  assert.equal(toUnits('0.000001'), 1);
  assert.equal(toUnits('1.000000'), 1000000);
  assert.equal(toUnits(' 2.5 '), 2500000);
  assert.equal(toUnits(5), 5000000);
  assert.equal(toUnits(0.1), 100000);
});

test('toUnits throws past 6 decimals and on junk', () => {
  assert.throws(() => toUnits('1.0000001'));
  for (const bad of ['', 'abc', '-1', '1.', '.5', '1e3', '1,000', '0x10', 'NaN', 'Infinity', null, undefined, -1, NaN, Infinity, 1e-7, '99999999999999']) {
    assert.throws(() => toUnits(bad), `should reject ${String(bad)}`);
  }
});

test('formatUnits shows at least 2 decimals and never drops precision', () => {
  assert.equal(formatUnits(7000000), '7.00');
  assert.equal(formatUnits(2500000), '2.50');
  assert.equal(formatUnits(500000), '0.50');
  assert.equal(formatUnits(10000000), '10.00');
  assert.equal(formatUnits(0), '0.00');
  assert.equal(formatUnits(1), '0.000001');
  assert.equal(formatUnits(1234567), '1.234567');
  assert.equal(formatUnits(1230000), '1.23');
  assert.throws(() => formatUnits(1.5));
  assert.throws(() => formatUnits('7000000'));
});

test('toUnits and formatUnits round-trip', () => {
  for (const t of ['0.01', '0.15', '2.10', '10.00', '100.00', '1.234567']) {
    assert.equal(formatUnits(toUnits(t)), t);
  }
});
