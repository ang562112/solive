// Browser entry (bundled to public/app.js by `npm run build`).
// Builds the header (star logo · Explore · My Collection · Creator Studio · EN/JP/KR · ● DEVNET · DEMO · wallet),
// then hands #app to the router. Pages live in src/web/pages/ and get ctx (see router.js).

import { LANG_SWITCH } from '../shared/i18n.js';
import { api } from './api.js';
import * as ui from './ui.js';
import * as wallet from './wallet/index.js';
import { navigate, startRouter } from './router.js';
import { clearLoading, releaseBoot } from './room/loading.js';

const { el, t } = ui;

const NAV = [
  { key: 'explore', href: '#/explore', label: 'nav.explore' },
  { key: 'collection', href: '#/collection', label: 'nav.collection', short: 'nav.collection.short' },
  { key: 'studio', href: '#/studio', label: 'nav.studio', short: 'nav.studio.short' },
];

/** Full label, plus a short one that CSS shows on narrow phones (only one is ever displayed). */
function label(longKey, shortKey) {
  if (!shortKey) return t(longKey);
  return [el('span', { class: 'label-long', text: t(longKey) }), el('span', { class: 'label-short', text: t(shortKey) })];
}

// Static, trusted SVG markup (no user data) — inserted with innerHTML.
const WALLET_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17a1 1 0 0 1 1 1v2"/><path d="M4 7.5v9A2.5 2.5 0 0 0 6.5 19H19a1 1 0 0 0 1-1v-3"/><path d="M20 9.5h-4a2.5 2.5 0 0 0 0 5h4z"/><circle cx="16.2" cy="12" r=".6" fill="currentColor"/></svg>';

const headerEl = document.getElementById('site-header');
const outlet = document.getElementById('app');
let activeNav = null;

/**
 * Run one wallet flow at a time: a second press while the picker / account sheet is up does nothing.
 * Every flow ends, so the button is never locked until a reload: sheets close by the user, API calls have time limits
 * (api.js; /api/me and logout while connecting 10 s), and a Standard wallet that never answers its connect / sign
 * request ends with 'wallet_timeout' after 120 s (wallet/standard.js).
 */
let walletBusy = false;
async function oneAtATime(fn) {
  if (walletBusy) return;
  walletBusy = true;
  try {
    await fn();
  } finally {
    walletBusy = false;
  }
}

function icon(markup, cls = 'icon') {
  const span = el('span', { class: cls, attrs: { 'aria-hidden': 'true' } });
  span.innerHTML = markup;
  return span;
}

function renderHeader() {
  const lang = ui.getLang();
  headerEl.replaceChildren(
    el('a', { class: 'brand', href: '#/', attrs: { 'aria-label': t('nav.home') } },
      el('img', { class: 'brand__logo', src: '/img/brand/star.svg', alt: 'Solive', width: 98, height: 34 })),
    el('span', { class: 'site-header__rule', attrs: { 'aria-hidden': 'true' } }),
    el('nav', { class: 'site-nav', attrs: { 'aria-label': t('nav.menu') } },
      NAV.map((n) => el('a', {
        class: `site-nav__link${activeNav === n.key ? ' is-active' : ''}`,
        href: n.href,
        dataset: { nav: n.key },
        attrs: { 'aria-current': activeNav === n.key ? 'page' : null },
      }, label(n.label, n.short)))),
    el('div', { class: 'lang-switch', attrs: { role: 'group', 'aria-label': t('lang.label') } },
      LANG_SWITCH.map((l, i) => [
        i ? el('span', { class: 'lang-switch__sep', attrs: { 'aria-hidden': 'true' }, text: '/' }) : null,
        el('button', {
          class: `lang-switch__btn${l.lang === lang ? ' is-active' : ''}`,
          type: 'button',
          lang: l.lang,
          attrs: { 'aria-pressed': l.lang === lang ? 'true' : 'false' },
          text: l.label,
          onclick: () => ui.setLang(l.lang),
        }),
      ])),
    el('span', { class: 'net-badge', attrs: { title: t('net.hint') } },
      el('span', { class: 'net-badge__dot', attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'net-badge__text', text: t('net.badge') })),
    el('div', { class: 'wallet-slot' }),
  );
  renderWalletButton();
}

function renderWalletButton() {
  const slot = headerEl.querySelector('.wallet-slot');
  if (!slot) return;
  const s = wallet.state();
  const w = s.wallet;
  const signedIn = !!(w && s.session === w.address);
  const btn = w
    ? el('button', {
      class: `wallet-btn is-connected${signedIn ? ' is-signed-in' : ''}`,
      type: 'button',
      attrs: { title: signedIn ? t('wallet.loggedIn') : t('wallet.loginNeeded'), 'aria-haspopup': 'dialog' },
      onclick: () => oneAtATime(openAccountSheet),
    }, icon(WALLET_ICON), el('span', { class: 'wallet-btn__label', text: ui.shortAddr(w.address) }),
    el('span', { class: 'wallet-btn__dot', attrs: { 'aria-hidden': 'true' } }))
    : el('button', {
      class: 'wallet-btn',
      type: 'button',
      attrs: { 'aria-haspopup': 'dialog' },
      onclick: () => oneAtATime(wallet.chooseWallet),
    }, icon(WALLET_ICON), el('span', { class: 'wallet-btn__label' }, label('wallet.connect', 'wallet.connectShort')));
  slot.replaceChildren(btn);
}

function updateNav() {
  for (const a of headerEl.querySelectorAll('.site-nav__link')) {
    const on = a.dataset.nav === activeNav;
    a.classList.toggle('is-active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

async function openAccountSheet() {
  const s = wallet.state();
  const w = s.wallet;
  if (!w) return;
  const signedIn = s.session === w.address;
  const copy = () => {
    navigator.clipboard?.writeText(w.address).then(() => ui.toast(t('common.copied')), () => {});
  };
  const action = await ui.sheet({
    title: t('wallet.account'),
    className: 'sheet--account',
    body: (close) => el('div', { class: 'account' },
      el('div', { class: 'account__id' },
        el('img', { class: 'account__icon', src: w.icon, alt: '', width: 40, height: 40 }),
        el('div', { class: 'account__who' },
          el('div', { class: 'account__name', text: w.name }),
          el('code', { class: 'account__addr', text: ui.shortAddr(w.address), attrs: { title: w.address } })),
        el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: t('common.copy'), onclick: copy })),
      el('p', { class: 'account__desc', text: t(w.kind === 'demo' ? 'wallet.demo.desc' : 'wallet.standard.desc') }),
      el('p', { class: `account__status${signedIn ? ' is-signed-in' : ''}` },
        el('span', { class: 'account__dot', attrs: { 'aria-hidden': 'true' } }),
        t(signedIn ? 'wallet.loggedIn' : 'wallet.loginNeeded')),
      signedIn ? null : el('button', { class: 'btn btn--primary btn--block', type: 'button', text: t('wallet.login'), onclick: () => close('login') })),
    actions: [
      ...(w.kind === 'demo' ? [{ label: t('wallet.forget'), value: 'forget', danger: true }] : []),
      { label: t('wallet.disconnect'), value: 'disconnect' },
      { label: t('common.close'), value: null },
    ],
  });
  if (action === 'login') {
    await wallet.ensureSession();
  } else if (action === 'disconnect') {
    await wallet.disconnect();
  } else if (action === 'forget') {
    const sure = await ui.sheet({
      title: t('wallet.forget'),
      body: t('wallet.forget.warn'),
      actions: [
        { label: t('common.cancel'), value: false },
        { label: t('wallet.forget'), value: true, danger: true },
      ],
    });
    if (sure) {
      await wallet.forgetDemo();
      ui.toast(t('wallet.forget.done'));
    }
  }
}

function setTitle(match) {
  document.title = !match || match.name === 'landing'
    ? 'Solive — Bring Characters to Life.'
    : `${t(`page.${match.name}`)} · Solive`;
}

function makeCtx(match, query) {
  return {
    name: match.name,
    path: match.path,
    params: match.params,
    query,
    lang: ui.getLang(),
    t: ui.t,
    ui,
    api,
    wallet,
    navigate,
  };
}

function notFound(root) {
  clearLoading();
  root.append(el('section', { class: 'soon glass' },
    el('h1', { class: 'title soon__title', text: t('page.notFound') }),
    el('a', { class: 'btn btn--ghost', href: '#/', text: t('page.goHome') })));
}

function pageError(err, root) {
  clearLoading();
  root.replaceChildren(el('section', { class: 'soon glass' },
    el('h1', { class: 'title soon__title', text: t('error.unknown') }),
    el('button', { class: 'btn btn--ghost', type: 'button', text: t('common.retry'), onclick: () => router.refresh() })));
}

document.documentElement.lang = ui.getLang();
renderHeader();
const router = startRouter(outlet, {
  makeCtx,
  notFound,
  onError: pageError,
  onRoute: (match) => {
    if (match?.name !== 'room') releaseBoot(); // index.html drew the room's loading screen, but another page came first
    activeNav = match?.nav ?? null;
    updateNav();
    setTitle(match);
    window.scrollTo(0, 0);
  },
});

ui.onLangChange(() => {
  renderHeader();
  router.refresh();
});
wallet.onChange(renderWalletButton);
wallet.restore().catch(() => {});
