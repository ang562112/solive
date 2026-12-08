import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORM_BPS, PLATFORM_CREATOR_ID, KINDS, validateSplits } from '../src/shared/catalog.js';

const GOOD = [
  { creatorId: 'cr_original', role: 'original', bps: 7000 },
  { creatorId: 'cr_voice', role: 'voice', bps: 2500 },
  { creatorId: 'cr_platform', role: 'platform', bps: 500 },
];

test('constants', () => {
  assert.equal(PLATFORM_BPS, 500);
  assert.equal(PLATFORM_CREATOR_ID, 'cr_platform');
  assert.deepEqual(KINDS, ['voice_pack', 'wallpaper', 'collection', 'image_set']);
});

// The platform's 5% must go to the platform creator row (cr_platform → the platform wallet), not to whatever
// creator the client labels "platform" (e.g. a studio owner's second wallet).
test('role platform on a creator other than cr_platform is an error', () => {
  assert.equal(validateSplits([
    { creatorId: 'cr_owner', role: 'original', bps: 9500 },
    { creatorId: 'cr_x', role: 'platform', bps: 500 },
  ]), 'platform_creator');
  assert.equal(validateSplits([
    { creatorId: 'cr_owner', role: 'original', bps: 7000 },
    { creatorId: 'cr_co', role: 'voice', bps: 2500 },
    { creatorId: 'cr_owner2', role: 'platform', bps: 500 },
  ]), 'platform_creator');
});

test('cr_platform under any role other than platform is an error', () => {
  assert.equal(validateSplits([
    { creatorId: 'cr_owner', role: 'original', bps: 9000 },
    { creatorId: 'cr_platform', role: 'voice', bps: 500 },
    { creatorId: 'cr_platform_fake', role: 'platform', bps: 500 },
  ]), 'platform_creator');
  assert.equal(validateSplits([
    { creatorId: 'cr_platform', role: 'original', bps: 9500 },
    { creatorId: 'cr_owner', role: 'voice', bps: 500 },
  ]), 'platform_creator');
});

test('70 / 25 / 5 is valid', () => {
  assert.equal(validateSplits(GOOD), null);
});

test('owner 95 + platform 5 (no co-creator) is valid', () => {
  assert.equal(validateSplits([
    { creatorId: 'cr_owner', role: 'original', bps: 9500 },
    { creatorId: 'cr_platform', role: 'platform', bps: 500 },
  ]), null);
});

test('missing platform row is an error', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 7500 },
    { creatorId: 'cr_voice', role: 'voice', bps: 2500 },
  ]);
  assert.equal(typeof err, 'string');
});

test('platform row other than 500 bps is an error', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 7000 },
    { creatorId: 'cr_voice', role: 'voice', bps: 2000 },
    { creatorId: 'cr_platform', role: 'platform', bps: 1000 },
  ]);
  assert.equal(typeof err, 'string');
});

test('two platform rows is an error', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 9000 },
    { creatorId: 'cr_platform', role: 'platform', bps: 500 },
    { creatorId: 'cr_platform2', role: 'platform', bps: 500 },
  ]);
  assert.equal(typeof err, 'string');
});

test('sum other than 10000 is an error', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 7000 },
    { creatorId: 'cr_voice', role: 'voice', bps: 2400 },
    { creatorId: 'cr_platform', role: 'platform', bps: 500 },
  ]);
  assert.equal(typeof err, 'string');
});

test('negative bps is an error (even when the sum is 10000)', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 10000 },
    { creatorId: 'cr_voice', role: 'voice', bps: -500 },
    { creatorId: 'cr_platform', role: 'platform', bps: 500 },
  ]);
  assert.equal(typeof err, 'string');
});

test('same creatorId twice is an error', () => {
  const err = validateSplits([
    { creatorId: 'cr_original', role: 'original', bps: 4750 },
    { creatorId: 'cr_original', role: 'voice', bps: 4750 },
    { creatorId: 'cr_platform', role: 'platform', bps: 500 },
  ]);
  assert.equal(typeof err, 'string');
});

test('zero, fractional or non-number bps and blank ids are errors', () => {
  const base = (row) => [row, { creatorId: 'cr_platform', role: 'platform', bps: 500 }, { creatorId: 'cr_x', role: 'voice', bps: 9500 - (Number(row.bps) || 0) }];
  assert.equal(typeof validateSplits(base({ creatorId: 'cr_a', role: 'original', bps: 0 })), 'string');
  assert.equal(typeof validateSplits(base({ creatorId: 'cr_a', role: 'original', bps: 100.5 })), 'string');
  assert.equal(typeof validateSplits(base({ creatorId: 'cr_a', role: 'original', bps: '100' })), 'string');
  assert.equal(typeof validateSplits(base({ creatorId: '', role: 'original', bps: 100 })), 'string');
  assert.equal(typeof validateSplits(base({ creatorId: 'cr_a', role: '', bps: 100 })), 'string');
});

test('empty or non-array input is an error', () => {
  assert.equal(typeof validateSplits([]), 'string');
  assert.equal(typeof validateSplits(null), 'string');
  assert.equal(typeof validateSplits(undefined), 'string');
});
