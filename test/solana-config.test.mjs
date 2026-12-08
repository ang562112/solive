// Task 2: devnet-only Solana config (src/worker/solana/config.js) and the pure helpers of scripts/devnet-setup.mjs.
// No network. Keys made here are throwaway test keys; failure messages never contain a secret value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSigner } from '@solana/kit';
import { readSolanaConfig, loadPlatformSigner, explorerTx } from '../src/worker/solana/config.js';
import { chooseMint, newSecret, parseDotenv, platformKeyPlan, renderDevVars, setTomlVars } from '../scripts/devnet-setup.mjs';

const MINT = 'So11111111111111111111111111111111111111112'; // any valid base58 address works here

test('explorerTx links a devnet transaction', () => {
  const cfg = readSolanaConfig({ CLUSTER: 'devnet', MINT });
  assert.equal(cfg.explorerTx('abc'), 'https://explorer.solana.com/tx/abc?cluster=devnet');
  assert.equal(explorerTx('abc'), 'https://explorer.solana.com/tx/abc?cluster=devnet');
});

test('readSolanaConfig returns cluster, rpcUrl, mint, decimals 6 and platform address', async () => {
  const platform = (await generateKeyPairSigner()).address;
  const cfg = readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: 'https://api.devnet.solana.com', MINT, PLATFORM_ADDR: platform });
  assert.equal(cfg.cluster, 'devnet');
  assert.equal(cfg.rpcUrl, 'https://api.devnet.solana.com');
  assert.equal(cfg.mint, MINT);
  assert.equal(cfg.decimals, 6);
  assert.deepEqual(cfg.platform, { address: platform });
});

test('readSolanaConfig defaults: devnet cluster and public devnet RPC; empty MINT/PLATFORM_ADDR → null', () => {
  const cfg = readSolanaConfig({ MINT: '', PLATFORM_ADDR: '' });
  assert.equal(cfg.cluster, 'devnet');
  assert.equal(cfg.rpcUrl, 'https://api.devnet.solana.com');
  assert.equal(cfg.mint, null);
  assert.deepEqual(cfg.platform, { address: null });
});

test('readSolanaConfig is devnet only: mainnet-beta, testnet, unknown cluster all throw', () => {
  assert.throws(() => readSolanaConfig({ CLUSTER: 'mainnet-beta', MINT }), /devnet/);
  assert.throws(() => readSolanaConfig({ CLUSTER: 'testnet', MINT }), /devnet/);
  assert.throws(() => readSolanaConfig({ CLUSTER: 'localnet', MINT }), /devnet/);
});

test('readSolanaConfig refuses a mainnet RPC URL even with CLUSTER=devnet', () => {
  assert.throws(() => readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: 'https://api.mainnet-beta.solana.com', MINT }), /devnet/);
  assert.throws(() => readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: 'ftp://api.devnet.solana.com', MINT }), /RPC_URL/);
});

test('readSolanaConfig rejects a MINT or PLATFORM_ADDR that is not a base58 address', () => {
  assert.throws(() => readSolanaConfig({ CLUSTER: 'devnet', MINT: 'not-an-address' }), /MINT/);
  assert.throws(() => readSolanaConfig({ CLUSTER: 'devnet', MINT, PLATFORM_ADDR: '0OIl' }), /PLATFORM_ADDR/);
});

test('loadPlatformSigner builds the signer from a 64-byte base58 PLATFORM_SECRET', async () => {
  const { secret, address } = await newSecret();
  const signer = await loadPlatformSigner({ PLATFORM_SECRET: secret });
  assert.equal(signer.address, address);
  assert.equal(typeof signer.signTransactions, 'function');
  // matching PLATFORM_ADDR is accepted
  const again = await loadPlatformSigner({ PLATFORM_SECRET: secret, PLATFORM_ADDR: address });
  assert.equal(again.address, address);
});

test('loadPlatformSigner: missing, wrong length, bad base58 and address mismatch throw without the value', async () => {
  const { secret } = await newSecret();
  const other = (await newSecret()).address;
  const short = secret.slice(0, 40); // base58 but not 64 bytes
  await assert.rejects(loadPlatformSigner({}), /PLATFORM_SECRET/);
  await assert.rejects(loadPlatformSigner({ PLATFORM_SECRET: '' }), /PLATFORM_SECRET/);
  for (const bad of [short, `${secret.slice(0, -1)}0`]) {
    await assert.rejects(loadPlatformSigner({ PLATFORM_SECRET: bad }), (err) => {
      assert.match(err.message, /PLATFORM_SECRET/);
      assert.ok(!err.message.includes(bad), 'error must not contain the secret');
      return true;
    });
  }
  await assert.rejects(loadPlatformSigner({ PLATFORM_SECRET: secret, PLATFORM_ADDR: other }), (err) => {
    assert.match(err.message, /PLATFORM_ADDR/);
    assert.ok(!err.message.includes(secret), 'error must not contain the secret');
    return true;
  });
});

test('newSecret makes distinct extractable keys whose 64 bytes round-trip to the same address', async () => {
  const a = await newSecret();
  const b = await newSecret();
  assert.notEqual(a.address, b.address);
  assert.match(a.secret, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/); // 64 bytes in base58 ≈ 87–88 chars
  const signer = await loadPlatformSigner({ PLATFORM_SECRET: a.secret });
  assert.equal(signer.address, a.address);
});

test('parseDotenv reads KEY=value, quotes, export and comments; renderDevVars round-trips and keeps unknown keys', () => {
  const text = [
    '# comment',
    'A=plain',
    'export B="quoted value"',
    "C='single'",
    'EMPTY=',
    '  D = spaced  ',
    'not a line',
  ].join('\n');
  const map = parseDotenv(text);
  assert.deepEqual(Object.fromEntries(map), { A: 'plain', B: 'quoted value', C: 'single', EMPTY: '', D: 'spaced' });

  map.set('PLATFORM_SECRET', 'abc123');
  map.set('WEIRD', 'has "quote" and \\ back');
  const out = renderDevVars(map, ['PLATFORM_SECRET']);
  const back = parseDotenv(out);
  assert.equal(back.get('PLATFORM_SECRET'), 'abc123');
  assert.equal(back.get('A'), 'plain', 'unknown keys are kept');
  assert.equal(back.get('B'), 'quoted value');
  assert.equal(back.get('WEIRD'), 'has "quote" and \\ back');
  assert.ok(out.indexOf('\nPLATFORM_SECRET=') < out.indexOf('\nA='), 'managed keys come first');
});

test('setTomlVars changes MINT and PLATFORM_ADDR only inside [vars]', () => {
  const toml = [
    'name = "solive"',
    '[[d1_databases]]',
    'binding = "DB"',
    '',
    '[vars]',
    'CLUSTER = "devnet"',
    '# MINT = "comment stays"',
    'MINT = ""',
    'PLATFORM_ADDR = ""',
    '',
    '[other]',
    'MINT = "untouched"',
  ].join('\n');
  const out = setTomlVars(toml, { MINT: 'MintAddr111', PLATFORM_ADDR: 'PlatAddr222' });
  assert.match(out, /\[vars\][\s\S]*\nMINT = "MintAddr111"\n/);
  assert.match(out, /\nPLATFORM_ADDR = "PlatAddr222"\n/);
  assert.match(out, /# MINT = "comment stays"/);
  assert.match(out, /\[other\]\nMINT = "untouched"/);
  assert.match(out, /CLUSTER = "devnet"/);

  // a key missing from [vars] is added at the end of the section
  const added = setTomlVars('[vars]\nCLUSTER = "devnet"\n\n[x]\ny = 1\n', { MINT: 'M1' });
  assert.match(added, /\[vars\]\nCLUSTER = "devnet"\nMINT = "M1"\n/);
  assert.match(added, /\[x\]\ny = 1/);
  assert.throws(() => setTomlVars('name = "x"\n', { MINT: 'M1' }), /\[vars\]/);
});

test('RPC_URL: https only; plain http only for this machine (127.0.0.1 / localhost: the dev relay) (S1)', () => {
  const rpc = (RPC_URL) => readSolanaConfig({ CLUSTER: 'devnet', RPC_URL, MINT }).rpcUrl;
  assert.equal(rpc('https://devnet.helius-rpc.com/?api-key=k'), 'https://devnet.helius-rpc.com/?api-key=k');
  assert.equal(rpc('http://127.0.0.1:8899'), 'http://127.0.0.1:8899');
  assert.equal(rpc('http://localhost:8899/'), 'http://localhost:8899/');
  for (const bad of ['http://api.devnet.solana.com', 'http://10.0.0.5:8899', 'http://127.0.0.1.example.com', 'http://localhost.evil.test', 'ws://127.0.0.1:8900']) {
    assert.throws(() => rpc(bad), (e) => /RPC_URL/.test(e.message) && !e.message.includes(bad), bad);
  }
});

test('devnet-setup platform key: addresses.json names a platform but .dev.vars lost PLATFORM_SECRET → stop, a new one only with --new-platform (S1)', () => {
  const prev = { platform: 'EuNuPKLVmwy6oFmb1C9gDuKdkiHS3newjmKHkeXdany1' };
  assert.deepEqual(platformKeyPlan({ hasSecret: true, prev }), { action: 'reuse' });
  assert.deepEqual(platformKeyPlan({ hasSecret: false, prev: {} }), { action: 'new' }, 'first run: make one');
  const stop = platformKeyPlan({ hasSecret: false, prev });
  assert.equal(stop.action, 'stop');
  assert.match(stop.message, /PLATFORM_SECRET/);
  assert.match(stop.message, /--new-platform/);
  assert.ok(stop.message.includes(prev.platform), 'names the public address whose key is missing');
  assert.deepEqual(platformKeyPlan({ hasSecret: false, prev, newPlatform: true }), { action: 'new', replacing: prev.platform });
});

test('devnet-setup mint: the named mint if usable, else a pending mint an earlier run gave up on (if it landed), else new (S1)', async () => {
  const usable = (ok) => async (m) => ok.includes(m);
  assert.deepEqual(await chooseMint({ prev: { mint: 'A' }, usable: usable(['A']) }), { mint: 'A', how: 'reused' });
  assert.deepEqual(await chooseMint({ prev: {}, tomlMint: 'T', usable: usable(['T']) }), { mint: 'T', how: 'reused' });
  assert.deepEqual(await chooseMint({ prev: { mint: 'A', pendingMint: 'P' }, usable: usable(['P']) }), { mint: 'P', how: 'pending' }, 'landed late: reused, not a second mint');
  assert.deepEqual(await chooseMint({ prev: { pendingMint: 'P' }, usable: usable([]) }), { mint: null, how: 'new', previous: null });
  assert.deepEqual(await chooseMint({ prev: { mint: 'A' }, usable: usable([]) }), { mint: null, how: 'new', previous: 'A' });
});
