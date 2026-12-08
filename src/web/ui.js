// Shared screen helpers. Safe to import outside a browser (nothing touches the DOM until a function is called).
//
//   t(key, vars)          shared UI strings (src/shared/i18n.js) in the current language
//   makeT({ko,en,ja})     a page's own string table → (key, vars) => text, falls back to English, then to t()
//   getLang · setLang · onLangChange(cb)   language = saved choice (localStorage 'solive.lang') or browser language
//   fmt(units)            7000000 → "7.00 tUSDC"     fmtAmount(units) → "7.00"
//   shortAddr(address)    "7xKX…9fQ2" (wallet addresses only — never show paths or internal ids)
//   errorText(err, tt?)   ApiError / wallet error → one translated sentence (tt = a page's makeT table, checked first)
//   el(tag, props, ...children)   tiny DOM builder (props: class, text, attrs, dataset, on<Event> handlers, other DOM props)
//   toast(text, {kind:'info'|'success'|'error', timeout})  → dismiss()
//     Shown above an open sheet too: the toast box is a popover that moves into the top-most open sheet.
//   sheet({title, body, actions, className, dismissible})  → Promise<value of the pressed action | null>
//     body: string | Node | (close) => Node      actions: [{label, value, primary?, danger?}]
//     Escape, a click outside the card (on the backdrop) and a null-valued action all resolve null.

import { LANGS, STRINGS, fill, pickLang, translate } from '../shared/i18n.js';
import { formatUnits } from '../shared/money.js';

const LANG_KEY = 'solive.lang';
let lang = null;
const langListeners = new Set();

function storage() {
  try {
    return (typeof window !== 'undefined' ? window.localStorage : null) ?? null;
  } catch {
    return null; // storage blocked (privacy mode)
  }
}

export function getLang() {
  if (!lang) {
    let saved = null;
    try {
      saved = storage()?.getItem(LANG_KEY) ?? null;
    } catch { /* ignore */ }
    const nav = globalThis.navigator;
    lang = LANGS.includes(saved) ? saved : pickLang(nav?.languages?.length ? nav.languages : nav?.language);
  }
  return lang;
}

export function setLang(next) {
  if (!LANGS.includes(next) || next === getLang()) return;
  lang = next;
  try {
    storage()?.setItem(LANG_KEY, next);
  } catch { /* ignore */ }
  if (globalThis.document) document.documentElement.lang = next;
  for (const cb of langListeners) cb(next);
}

export function onLangChange(cb) {
  langListeners.add(cb);
  return () => langListeners.delete(cb);
}

export function t(key, vars) {
  return translate(getLang(), key, vars);
}

/** A page-local table {ko:{…}, en:{…}, ja:{…}} → translator. Missing keys fall back to English, then to shared t(). */
export function makeT(table) {
  return (key, vars) => {
    const raw = table?.[getLang()]?.[key] ?? table?.en?.[key];
    return raw === undefined ? t(key, vars) : fill(raw, vars);
  };
}

function toSafeUnits(units) {
  const n = typeof units === 'bigint' ? Number(units) : typeof units === 'string' ? Number(units) : units;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** 7000000 → "7.00" (tUSDC has 6 decimals). Bad input → "—". */
export function fmtAmount(units) {
  const n = toSafeUnits(units);
  return n === null ? '—' : formatUnits(n);
}

/** 7000000 → "7.00 tUSDC". */
export function fmt(units) {
  return `${fmtAmount(units)} ${t('token.short')}`;
}

export function shortAddr(address) {
  const s = String(address || '');
  return s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

/**
 * One sentence for an error with a .code (ApiError, wallet errors). Unknown codes → generic text.
 * @param {(key: string, vars?: object) => string} [tt] a page translator from makeT(): its own error.<code> wins,
 *   then the shared strings.
 */
export function errorText(err, tt = t) {
  const code = err?.code;
  if (code) {
    const key = `error.${code}`;
    if (tt !== t) {
      const own = tt(key);
      if (own && own !== key) return own;
    }
    if (STRINGS.en[key] !== undefined) return t(key);
  }
  if (code === 'http_401') return t('error.unauthorized');
  return t('error.unknown');
}

/** el('button', {class: 'btn', onclick: fn, attrs: {'aria-label': 'x'}}, 'text', childNode) */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'attrs') for (const [a, av] of Object.entries(v)) { if (av !== undefined && av !== null && av !== false) node.setAttribute(a, av === true ? '' : String(av)); }
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

let toastBox = null;

/**
 * An open modal <dialog> sits in the top layer, above any z-index and with the rest of the page inert.
 * So the toast box is a manual popover (top layer, placed against the viewport) living inside the top-most open
 * sheet — not inert, clickable — or in <body> when no sheet is open. Shown again after every move so it is on top.
 */
function placeToasts() {
  if (!toastBox || !globalThis.document) return;
  const canPop = typeof toastBox.showPopover === 'function'; // without popover support: a fixed box in <body> (z-index)
  const sheets = canPop ? document.querySelectorAll('dialog[open]') : [];
  const host = sheets.length ? sheets[sheets.length - 1] : document.body;
  if (toastBox.parentNode !== host) host.append(toastBox);
  toastBox.classList.toggle('is-over-sheet', host !== document.body);
  if (!canPop) return;
  try {
    if (toastBox.matches(':popover-open')) toastBox.hidePopover();
    toastBox.showPopover();
  } catch { /* leave it as a plain fixed box */ }
}

export function toast(text, { kind = 'info', timeout = 3600 } = {}) {
  if (!globalThis.document) return () => {};
  if (!toastBox) {
    toastBox = el('div', { class: 'toasts', attrs: { 'aria-live': 'polite', role: 'status', popover: 'manual' } });
  }
  const item = el('div', { class: `toast toast--${kind}` }, el('span', { class: 'toast__text' }, text));
  toastBox.append(item);
  placeToasts();
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 220);
  };
  item.addEventListener('click', dismiss);
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

let sheetSeq = 0;

export function sheet({ title = '', body = null, actions, className = '', dismissible = true } = {}) {
  return new Promise((resolve) => {
    const id = `sheet-title-${++sheetSeq}`;
    let result = null;
    const dlg = el('dialog', { class: `sheet glass ${className}`.trim(), attrs: { 'aria-labelledby': title ? id : null } });
    const close = (value = null) => {
      result = value;
      if (dlg.open) dlg.close();
    };
    const content = typeof body === 'function' ? body(close) : typeof body === 'string' ? el('p', { class: 'sheet__text' }, body) : body;
    const list = actions ?? [{ label: t('common.close'), value: null }];
    dlg.append(
      el('div', { class: 'sheet__grip', attrs: { 'aria-hidden': 'true' } }),
      title ? el('h2', { class: 'sheet__title title', id }, title) : null,
      content ? el('div', { class: 'sheet__body' }, content) : null,
      list.length
        ? el('div', { class: 'sheet__actions' }, list.map((a) => el('button', {
          class: `btn ${a.primary ? 'btn--primary' : a.danger ? 'btn--danger' : 'btn--ghost'}`,
          type: 'button',
          text: a.label,
          onclick: () => close(a.value ?? null),
        })))
        : null,
    );
    dlg.addEventListener('cancel', (e) => {
      if (!dismissible) e.preventDefault();
    });
    // Backdrop = a click on the dialog element outside its card box. The card's own padding is also the dialog
    // element, so the target alone is not enough. A click in the first moments after opening is the second half
    // of the double click that opened the sheet, not a "close".
    const openedAt = Date.now();
    dlg.addEventListener('click', (e) => {
      if (!dismissible || e.target !== dlg || Date.now() - openedAt < 400) return;
      const r = dlg.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) close(null);
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (toastBox?.childElementCount) placeToasts(); // toasts shown over this sheet move back to the page (or the sheet below)
      resolve(result);
    });
    document.body.append(dlg);
    dlg.showModal(); // focuses the first button (Cancel comes first in confirmations, so Enter never signs by accident)
    if (toastBox?.childElementCount) placeToasts(); // a toast already on screen stays above the new sheet
  });
}
