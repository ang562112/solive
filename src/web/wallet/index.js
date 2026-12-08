// One wallet API for every screen: Wallet Standard wallets (Phantom …) + the browser demo wallet.
//
//   wallets()                    → [{id, name, icon, kind:'standard'|'demo'}]   (standard first, demo last)
//   connect(id)                  → {address}   (asks GET /api/me whose cookie the server holds: another wallet's → logout
//                                             before this one is shown; this wallet's → signed in without a new signature)
//   login()                      → {wallet}   POST /api/auth/nonce → signMessage → POST /api/auth/verify (sets the cookie)
//   signTransaction(txB64, ctx)  → txB64      ctx = {title, amountUnits: order.amountUnits, payouts} from POST /api/orders
//                                             (+ the product title). The demo wallet shows and checks it and refuses
//                                             without it ('missing_context'); the hub adds the tUSDC mint from
//                                             GET /api/config for that check. Standard wallets ignore ctx (own UI).
//   signMessage(text)            → base64 signature
//   disconnect()                 → forgets the connection and always logs the server session out
//   forgetDemo()                 → deletes the demo key from this browser (disconnects first if it is in use)
//   refreshSession()             → GET /api/me → is the cookie for the connected wallet?
//   restore()                    → reconnect the last wallet after a reload (demo: from localStorage; standard: silent);
//                                  if that ends with no wallet on screen, a cookie the server still holds is logged out
//   state()                      → {wallet: {id, name, icon, kind, address} | null, session: address | null}
//   onChange(cb)                 → unsubscribe; cb(state()) on connect / disconnect / login / account switch
//   chooseWallet()               → browser: wallet picker sheet → connect → login. → state(), or null if cancelled
//   ensureSession()              → browser: signed-in state(), asking only for what is missing (picker / login), or null
// Errors carry .code: not_connected · rejected · tx_mismatch · missing_context · wallet_unavailable · wallet_error ·
// wallet_timeout (a Standard wallet that never answered: 120 s, see standard.js) · ApiError codes.
// Server session (sl_sess cookie) follows the wallet on screen: switching wallet or account, disconnecting, connecting
// while the server holds another wallet's cookie, a restore() that brings no wallet back, or a cookie that /api/me reports
// for another wallet all send POST /api/auth/logout, so /api/me* and /api/collection never answer for a wallet that is
// not shown.

import { api as defaultApi } from '../api.js';
import { el, errorText, sheet, t, toast } from '../ui.js';
import { demoWallet } from './demo.js';
import { WALLET_TIMEOUT_MS, createStandardSession, listStandardWallets, onStandardWalletsChange } from './standard.js';

const LAST_KEY = 'solive.wallet';
const SESSION_CALL_MS = 10_000; // /api/me and logout while connecting: a stuck server must not hold the wallet button
const fail = (code, message) => Object.assign(new Error(message || code), { name: 'WalletError', code });

/** Demo wallet icon: lavender tile with the Solive four-point star. */
export const DEMO_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#1C1B2B"/>'
  + '<rect x="1" y="1" width="62" height="62" rx="15" fill="none" stroke="#A78BFA" stroke-opacity=".5" stroke-width="2"/>'
  + '<path d="M32 10C33.3 26 36 30.7 54 32C36 33.3 33.3 38 32 54C30.7 38 28 33.3 10 32C28 30.7 30.7 26 32 10Z" fill="#D8B878"/></svg>',
)}`;

export function createWalletHub({
  demo = demoWallet,
  api = defaultApi,
  standard = { list: listStandardWallets, onChange: onStandardWalletsChange },
  storage,
  walletTimeoutMs = WALLET_TIMEOUT_MS, // Standard wallet calls (connect · sign · …)
  restoreWaitMs = 5_000, // how long restore() waits for the last extension to register
} = {}) {
  const store = () => {
    try {
      return storage ?? (typeof window !== 'undefined' ? window.localStorage : null) ?? null;
    } catch {
      return null;
    }
  };
  const remember = (id) => {
    try {
      if (id) store()?.setItem(LAST_KEY, id);
      else store()?.removeItem(LAST_KEY);
    } catch { /* ignore */ }
  };

  let current = null; // {id, name, icon, kind, impl, address}
  let session = null;
  let offImpl = null;
  let config = null; // GET /api/config, read once (the demo wallet checks the tUSDC mint against it)
  const listeners = new Set();

  const state = () => ({
    wallet: current ? { id: current.id, name: current.name, icon: current.icon, kind: current.kind, address: current.address } : null,
    session,
  });
  const emit = () => { const s = state(); for (const cb of listeners) cb(s); };

  const standardEntries = () => standard.list().map((w) => ({ id: `std:${w.name}`, name: w.name, icon: w.icon, kind: 'standard', wallet: w }));

  function wallets() {
    return [
      ...standardEntries().map(({ id, name, icon, kind }) => ({ id, name, icon, kind })),
      { id: 'demo', name: t('wallet.demo.name'), icon: DEMO_ICON, kind: 'demo' },
    ];
  }

  function requireCurrent() {
    if (!current) throw fail('not_connected', 'no wallet connected');
    return current;
  }

  /** Clear the server cookie. Never throws: a failed logout leaves a cookie that expires on its own. */
  async function logoutServer() {
    try {
      await api.post('/api/auth/logout', {}, { timeoutMs: SESSION_CALL_MS });
    } catch { /* ignore */ }
  }

  /** The wallet the server cookie is for (GET /api/me), or null: no cookie (401) or the server cannot tell now. */
  async function cookieOwner() {
    try {
      const me = await api.get('/api/me', { timeoutMs: SESSION_CALL_MS });
      return typeof me?.wallet === 'string' && me.wallet ? me.wallet : null;
    } catch {
      return null;
    }
  }

  /** No wallet on screen: a cookie the server still holds is for a wallet that is not shown → log it out. */
  async function dropUnshownCookie() {
    if (current) return;
    const owner = await cookieOwner();
    if (owner && !current && !session) await logoutServer(); // re-checked: a wallet may have connected meanwhile
  }

  async function dropCurrent() {
    if (!current) return;
    const old = current;
    current = null;
    offImpl?.();
    offImpl = null;
    try {
      await old.impl.disconnect();
    } catch { /* ignore */ }
  }

  async function connect(id, { silent = false } = {}) {
    let entry;
    let impl;
    if (id === 'demo') {
      entry = { id, name: t('wallet.demo.name'), icon: DEMO_ICON, kind: 'demo' };
      impl = demo;
    } else {
      const found = standardEntries().find((w) => w.id === id);
      if (!found) throw fail('wallet_unavailable', 'wallet not installed');
      entry = { id, name: found.name, icon: found.icon, kind: 'standard' };
      // the same wallet again: keep its session (and its one account-change subscription)
      impl = current?.id === id ? current.impl : createStandardSession(found.wallet, { timeoutMs: walletTimeoutMs });
    }
    const { address } = await impl.connect({ silent }); // a failed connect leaves the current wallet as it was
    if (current && current.id !== id) await dropCurrent();
    if (session && session !== address) {
      session = null;
      await logoutServer(); // the cookie is for the previous wallet; the new one signs in fresh
    } else if (!session) {
      // the hub does not know whose cookie the server holds (first connect after a reload, or restore() could not bring
      // the last wallet back): ask, so another wallet's cookie is gone before this wallet is shown
      const owner = await cookieOwner();
      if (owner === address) session = address; // signed in earlier with this same wallet: keep it
      else if (owner) await logoutServer();
    }
    current = { ...entry, impl, address };
    offImpl?.();
    offImpl = impl.onChange?.((next) => {
      if (!current || current.impl !== impl) return;
      const stale = session && session !== next?.address;
      if (!next) { current = null; remember(null); } else current.address = next.address;
      if (!stale) { emit(); return; }
      session = null;
      logoutServer().then(emit); // account switched in the extension: the cookie belongs to the old account
    }) ?? null;
    remember(id);
    emit();
    return { address };
  }

  async function signMessage(text) {
    return requireCurrent().impl.signMessage(text);
  }

  async function signTransaction(txB64, ctx) {
    const cur = requireCurrent();
    let use = ctx;
    if (cur.kind === 'demo' && ctx && !ctx.mint) {
      // the demo sheet says "test USDC · devnet": check the tx really moves Solive's tUSDC on devnet
      config ??= await api.get('/api/config');
      if (config?.cluster && config.cluster !== 'devnet') throw fail('tx_mismatch', 'not a devnet server');
      if (config?.mint) use = { ...ctx, mint: config.mint };
    }
    return cur.impl.signTransaction(txB64, use);
  }

  async function login() {
    const { address } = requireCurrent();
    const { message } = await api.post('/api/auth/nonce', { wallet: address });
    const signature = await signMessage(message);
    const out = await api.post('/api/auth/verify', { wallet: address, message, signature });
    session = out?.wallet || address;
    emit();
    return { wallet: session };
  }

  async function refreshSession() {
    let me = null;
    try {
      me = await api.get('/api/me');
    } catch { /* 401: not signed in */ }
    session = current && me?.wallet && me.wallet === current.address ? me.wallet : null;
    if (current && me?.wallet && !session) await logoutServer(); // a cookie for a wallet that is not the one shown
    emit();
    return state();
  }

  async function disconnect() {
    await dropCurrent();
    session = null;
    remember(null);
    await logoutServer(); // always: the cookie may be from this or an earlier wallet
    emit();
  }

  async function forgetDemo() {
    if (current?.kind === 'demo') await disconnect();
    demo.forget();
    try {
      if (store()?.getItem(LAST_KEY) === 'demo') remember(null);
    } catch { /* ignore */ }
    emit();
  }

  /**
   * After a reload: reconnect the last wallet without prompting (connect() asks the server whose cookie it holds).
   * Every way this can end with no wallet on screen — demo key gone, the extension refuses the silent reconnect, or it
   * has not registered after restoreWaitMs — logs a leftover cookie out. Nothing remembered → nothing asked.
   */
  async function restore() {
    let last = null;
    try {
      last = store()?.getItem(LAST_KEY) ?? null;
    } catch { /* ignore */ }
    if (!last) return state();
    if (last === 'demo' && demo.hasKey()) {
      await connect('demo').catch(() => {});
    } else if (last.startsWith('std:')) {
      // → true once tried (connected or refused), false while the extension has not registered yet
      const trySilent = () => (standardEntries().some((w) => w.id === last) && !current
        ? connect(last, { silent: true }).then(() => true, () => true)
        : Promise.resolve(false));
      if (!(await trySilent()) && standard.onChange) {
        // the extension may register a moment after the page loads; after the wait, no wallet shown → check the cookie
        let done = false;
        let off = () => {};
        const finish = () => {
          if (done) return;
          done = true;
          off();
          dropUnshownCookie().catch(() => {});
        };
        off = standard.onChange(() => { trySilent().then((tried) => { if (tried) finish(); }); });
        setTimeout(finish, restoreWaitMs);
        return state();
      }
    }
    await dropUnshownCookie();
    return state();
  }

  return {
    wallets, connect, login, signTransaction, signMessage, disconnect, forgetDemo, refreshSession, restore, state,
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

/** The app-wide hub. */
export const hub = createWalletHub();
export const wallets = () => hub.wallets();
export const connect = (id, opts) => hub.connect(id, opts);
export const login = () => hub.login();
export const signTransaction = (txB64, ctx) => hub.signTransaction(txB64, ctx);
export const signMessage = (text) => hub.signMessage(text);
export const disconnect = () => hub.disconnect();
export const forgetDemo = () => hub.forgetDemo();
export const refreshSession = () => hub.refreshSession();
export const restore = () => hub.restore();
export const state = () => hub.state();
export const onChange = (cb) => hub.onChange(cb);

/** Show a wallet error: a cancel in the wallet is quiet information, anything else is an error. */
function report(e) {
  toast(errorText(e), { kind: e?.code === 'rejected' ? 'info' : 'error' });
}

async function loginWithToast() {
  try {
    await hub.login();
    toast(t('wallet.loginDone'), { kind: 'success' });
    return true;
  } catch (e) {
    report(e);
    return false;
  }
}

/** Wallet picker (Phantom etc. first, demo wallet last) → connect → login. → state() or null. */
export async function chooseWallet() {
  const list = hub.wallets();
  const hasStandard = list.some((w) => w.kind === 'standard');
  const id = await sheet({
    title: t('wallet.choose'),
    className: 'sheet--wallets',
    body: (close) => el('div', { class: 'wallet-list' },
      hasStandard ? null : el('p', { class: 'wallet-list__note', text: t('wallet.none') }),
      list.map((w) => el('button', { class: 'wallet-option', type: 'button', onclick: () => close(w.id) },
        el('img', { class: 'wallet-option__icon', src: w.icon, alt: '', width: 40, height: 40 }),
        el('span', { class: 'wallet-option__text' },
          el('span', { class: 'wallet-option__name', text: w.name }),
          el('span', { class: 'wallet-option__desc', text: t(w.kind === 'demo' ? 'wallet.demo.desc' : 'wallet.standard.desc') }))))),
    actions: [{ label: t('common.cancel'), value: null }],
  });
  if (!id) return null;
  try {
    await hub.connect(id);
  } catch (e) {
    report(e);
    return null;
  }
  toast(t('wallet.connected', { name: hub.state().wallet?.name ?? '' }), { kind: 'success' });
  const s = hub.state();
  if (s.session !== s.wallet?.address) await loginWithToast(); // the server may still hold this wallet's cookie
  return hub.state();
}

/** Signed in with the connected wallet? Otherwise ask for just what is missing. → state() or null. */
export async function ensureSession() {
  const s = hub.state();
  if (s.wallet && s.session === s.wallet.address) return s;
  if (!s.wallet) {
    const after = await chooseWallet();
    return after?.session ? after : null;
  }
  return (await loginWithToast()) ? hub.state() : null;
}
