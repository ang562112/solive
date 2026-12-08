// Money math for tUSDC (Solive's devnet test token, 6 decimals). Shared by the Worker and the browser.
// Amounts are always integer "units": 1 tUSDC = 1_000_000 units. Never use floats for money.

export const DECIMALS = 6;
const SCALE = 10 ** DECIMALS;
const AMOUNT_RE = /^(\d+)(?:\.(\d{1,6}))?$/;

function assertUnits(units, what = 'units') {
  if (typeof units !== 'number' || !Number.isSafeInteger(units) || units < 0) {
    throw new TypeError(`${what} must be a non-negative safe integer`);
  }
}

/** "10" → 10000000, "0.5" → 500000. Throws on more than 6 decimals, signs, exponents or junk. */
export function toUnits(text) {
  if (typeof text === 'number') {
    if (!Number.isFinite(text)) throw new TypeError('amount must be finite');
    text = String(text); // 1e-7 → "1e-7" → rejected below
  }
  if (typeof text !== 'string') throw new TypeError('amount must be a string or number');
  const m = text.trim().match(AMOUNT_RE);
  if (!m) throw new RangeError(`invalid amount (max ${DECIMALS} decimals)`);
  const units = Number(m[1]) * SCALE + Number((m[2] || '').padEnd(DECIMALS, '0'));
  if (!Number.isSafeInteger(units)) throw new RangeError('amount too large');
  return units;
}

/** 7000000 → "7.00", 1 → "0.000001". At least 2 decimals, never drops a unit. */
export function formatUnits(units) {
  assertUnits(units);
  const whole = Math.floor(units / SCALE);
  let frac = String(units % SCALE).padStart(DECIMALS, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Split `total` units by basis points. Each row is rounded down; the remainder goes to the first row,
 * so the parts always add up to `total` exactly. Throws unless bps are integers ≥ 0 adding up to 10000.
 * @param {number} total
 * @param {{key: string, bps: number}[]} rows
 * @returns {{key: string, units: number}[]}
 */
export function splitUnits(total, rows) {
  assertUnits(total, 'total');
  if (!Array.isArray(rows) || rows.length === 0) throw new RangeError('split needs at least one row');
  let bpsSum = 0;
  for (const r of rows) {
    if (!Number.isInteger(r?.bps) || r.bps < 0) throw new RangeError('bps must be integers ≥ 0');
    bpsSum += r.bps;
  }
  if (bpsSum !== 10000) throw new RangeError(`bps must add up to 10000 (got ${bpsSum})`);
  const big = BigInt(total);
  const parts = rows.map((r) => ({ key: r.key, units: Number((big * BigInt(r.bps)) / 10000n) }));
  parts[0].units += total - parts.reduce((s, p) => s + p.units, 0);
  return parts;
}
