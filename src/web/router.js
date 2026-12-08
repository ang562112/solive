// Hash routes → page modules. Each page module exports mount(el, ctx) → unmount().
//
//   #/              landing      (src/web/pages/landing.js,    public/css/landing.css)
//   #/explore       explore
//   #/room/:slug    room         ctx.params.slug
//   #/collection    collection
//   #/studio        studio
//   #/studio/new    wizard
//
// The router clears the outlet, gives it class "page page--<name>" and sets <body data-page="<name>">, so page CSS
// can scope itself with .page--<name> or [data-page="<name>"]. mount() may return an unmount function or a Promise
// of one; it is called before the next page mounts and when the language changes (the page is mounted again).
//
// ctx = { name, path, params, query, lang, t, ui, api, wallet, navigate(path) }
//   ui = src/web/ui.js · api = src/web/api.js `api` · wallet = src/web/wallet/index.js

import * as landing from './pages/landing.js';
import * as explore from './pages/explore.js';
import * as room from './pages/room.js';
import * as collection from './pages/collection.js';
import * as studio from './pages/studio.js';
import * as wizard from './pages/wizard.js';

/** nav = which header link is lit. */
export const ROUTES = [
  { pattern: '/', name: 'landing', page: landing, nav: null },
  { pattern: '/explore', name: 'explore', page: explore, nav: 'explore' },
  { pattern: '/room/:slug', name: 'room', page: room, nav: 'explore' },
  { pattern: '/collection', name: 'collection', page: collection, nav: 'collection' },
  { pattern: '/studio', name: 'studio', page: studio, nav: 'studio' },
  { pattern: '/studio/new', name: 'wizard', page: wizard, nav: 'studio' },
];

/** "#/room/solumi?x=1" | "/room/solumi/" → {path:'/room/solumi', query: URLSearchParams} */
export function parseHash(hash) {
  let s = String(hash ?? '').replace(/^#/, '');
  const q = s.indexOf('?');
  const query = new URLSearchParams(q >= 0 ? s.slice(q + 1) : '');
  if (q >= 0) s = s.slice(0, q);
  if (!s.startsWith('/')) s = `/${s}`;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return { path: s || '/', query };
}

/**
 * Path → { name, page, nav, params, path } or null when nothing matches.
 * @param {string} path e.g. '/room/solumi' (a leading '#' and a query are ignored)
 */
export function route(path) {
  const { path: clean } = parseHash(path);
  const parts = clean === '/' ? [] : clean.slice(1).split('/');
  for (const r of ROUTES) {
    const want = r.pattern === '/' ? [] : r.pattern.slice(1).split('/');
    if (want.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < want.length; i += 1) {
      if (want[i].startsWith(':')) {
        let v;
        try {
          v = decodeURIComponent(parts[i]);
        } catch {
          ok = false;
          break;
        }
        if (!v) { ok = false; break; }
        params[want[i].slice(1)] = v;
      } else if (want[i] !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { name: r.name, page: r.page, nav: r.nav, params, path: clean };
  }
  return null;
}

export function navigate(path) {
  const target = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (location.hash === target) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = target;
}

/**
 * Mount the page for the current hash into `outlet` and follow hash changes.
 * @param {HTMLElement} outlet
 * @param {{makeCtx: (match, query) => object, onRoute?: (match|null) => void, notFound: (outlet) => void, onError?: (err, outlet) => void}} opts
 * @returns {{refresh: () => void, current: () => object|null}}
 */
export function startRouter(outlet, { makeCtx, onRoute, notFound, onError }) {
  let unmount = null;
  let seq = 0;
  let current = null;

  async function render() {
    const mySeq = ++seq;
    const { query } = parseHash(location.hash);
    const match = route(location.hash || '#/');
    if (unmount) {
      try { unmount(); } catch (e) { console.error(e); }
      unmount = null;
    }
    outlet.replaceChildren();
    outlet.className = `page page--${match ? match.name : 'missing'}`;
    document.body.dataset.page = match ? match.name : 'missing';
    current = match;
    onRoute?.(match);
    if (!match) { notFound(outlet); return; }
    try {
      const out = await match.page.mount(outlet, makeCtx(match, query));
      const fn = typeof out === 'function' ? out : null;
      if (mySeq !== seq) { fn?.(); return; } // navigated away while mounting
      unmount = fn;
    } catch (e) {
      if (mySeq !== seq) return;
      console.error(e);
      onError?.(e, outlet);
    }
  }

  window.addEventListener('hashchange', render);
  render();
  return { refresh: render, current: () => current };
}
