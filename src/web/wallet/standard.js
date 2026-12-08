// Wallet Standard wallets (Phantom, Solflare, Backpack …) via @wallet-standard/app getWallets().
// Offered only when the wallet supports the chain solana:devnet and has standard:connect + solana:signTransaction +
// solana:signMessage (a mainnet-only wallet is not listed).
// Every request names the chain solana:devnet (Solive has no mainnet payments). The wallet shows its own approval UI.
//
//   listStandardWallets()                 → registered Wallet objects that qualify
//   onStandardWalletsChange(cb)           → unsubscribe   (wallets register after page load)
//   createStandardSession(wallet, opts)   → { connect({silent}), signTransaction(txB64), signMessage(text), disconnect(), onChange(cb) }
// Every wallet call has a time limit (opts.timeoutMs, 120 s; a silent reconnect 10 s; disconnect 5 s). A wallet that never
// answers (popup closed without sending a refusal) ends with code 'wallet_timeout', so a flow waiting on it — and the
// header's one-at-a-time wallet button — is never stuck until a reload.

import { getWallets } from '@wallet-standard/app';
import { getBase64Decoder, getBase64Encoder, getUtf8Encoder } from '@solana/kit';

export const DEVNET = 'solana:devnet';
export const WALLET_TIMEOUT_MS = 120_000;
const SILENT_TIMEOUT_MS = 10_000; // a silent reconnect shows no UI: it answers quickly or not at all
const DISCONNECT_TIMEOUT_MS = 5_000;
const REQUIRED = ['standard:connect', 'solana:signTransaction', 'solana:signMessage'];

const fail = (code, message) => Object.assign(new Error(message || code), { name: 'WalletError', code });

export function listStandardWallets() {
  return getWallets().get().filter((w) => w && w.features && Array.isArray(w.chains) && w.chains.includes(DEVNET)
    && REQUIRED.every((f) => f in w.features));
}

export function onStandardWalletsChange(cb) {
  const registry = getWallets();
  const offRegister = registry.on('register', () => cb());
  const offUnregister = registry.on('unregister', () => cb());
  return () => { offRegister(); offUnregister(); };
}

/** A wallet call, or code 'wallet_timeout' after `ms` (≤ 0: no limit). A synchronous throw becomes a rejection. */
function withLimit(call, ms, what) {
  const run = new Promise((resolve) => { resolve(call()); });
  if (!(ms > 0)) return run;
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(fail('wallet_timeout', `${what}: no answer from the wallet within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([run, limit]).finally(() => clearTimeout(timer));
}

/** A wallet's own rejection ("User rejected the request", EIP-1193 style code 4001) → code 'rejected'. */
function mapWalletError(e) {
  if (e?.code === 'rejected' || e?.code === 'not_connected' || e?.code === 'wallet_timeout') return e;
  const text = `${e?.name || ''} ${e?.message || ''}`;
  if (e?.code === 4001 || /reject|cancel|denied|declin/i.test(text)) return fail('rejected', 'user cancelled in the wallet');
  return fail('wallet_error', e?.message || 'wallet error');
}

function pickAccount(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.find((a) => Array.isArray(a.chains) && a.chains.includes(DEVNET)) || list[0] || null;
}

/** @param {{timeoutMs?: number}} [opts] time limit of connect / signTransaction / signMessage (default 120 s) */
export function createStandardSession(wallet, { timeoutMs = WALLET_TIMEOUT_MS } = {}) {
  let account = null;
  const listeners = new Set();
  let offEvents = null;
  const emit = () => { for (const cb of listeners) cb(account ? { address: account.address } : null); };

  function watch() {
    if (offEvents || !wallet.features['standard:events']) return;
    offEvents = wallet.features['standard:events'].on('change', (props) => {
      if (!props || !('accounts' in props)) return;
      const next = pickAccount(props.accounts);
      if (next?.address === account?.address) return;
      account = next;
      emit();
    });
  }

  function requireAccount() {
    if (!account) throw fail('not_connected', `${wallet.name} is not connected`);
    return account;
  }

  return {
    kind: 'standard',
    get address() { return account?.address ?? null; },

    /** silent: reconnect without a prompt when the site was approved before (may resolve with no account). */
    async connect({ silent = false } = {}) {
      let out;
      try {
        out = await withLimit(() => wallet.features['standard:connect'].connect(silent ? { silent: true } : undefined),
          silent ? Math.min(timeoutMs, SILENT_TIMEOUT_MS) : timeoutMs, 'connect');
      } catch (e) {
        throw mapWalletError(e);
      }
      account = pickAccount(out?.accounts?.length ? out.accounts : wallet.accounts);
      if (!account) throw fail(silent ? 'not_connected' : 'wallet_error', 'wallet returned no account');
      watch();
      return { address: account.address };
    },

    async signTransaction(txB64) {
      const acct = requireAccount();
      const transaction = getBase64Encoder().encode(txB64);
      let out;
      try {
        [out] = await withLimit(() => wallet.features['solana:signTransaction'].signTransaction({ account: acct, transaction, chain: DEVNET }),
          timeoutMs, 'signTransaction');
      } catch (e) {
        throw mapWalletError(e);
      }
      if (!out?.signedTransaction) throw fail('wallet_error', 'wallet returned no transaction');
      return getBase64Decoder().decode(out.signedTransaction);
    },

    async signMessage(text) {
      const acct = requireAccount();
      let out;
      try {
        [out] = await withLimit(() => wallet.features['solana:signMessage'].signMessage({ account: acct, message: getUtf8Encoder().encode(String(text)) }),
          timeoutMs, 'signMessage');
      } catch (e) {
        throw mapWalletError(e);
      }
      if (!out?.signature || out.signature.length !== 64) throw fail('wallet_error', 'wallet returned no signature');
      return getBase64Decoder().decode(out.signature);
    },

    async disconnect() {
      account = null;
      offEvents?.();
      offEvents = null;
      try {
        if (wallet.features['standard:disconnect']) {
          await withLimit(() => wallet.features['standard:disconnect'].disconnect(), Math.min(timeoutMs, DISCONNECT_TIMEOUT_MS), 'disconnect');
        }
      } catch { /* the wallet may refuse or not answer; the app forgets the account either way */ }
    },

    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
