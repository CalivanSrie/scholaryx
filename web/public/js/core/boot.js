import { initI18n, t, useTimeZone } from './i18n.js';
import { loadBranding, applyBranding } from './brand.js';
import { renderNav } from './nav.js';
import { toast } from './toast.js';
import { errorText } from './errors.js';
import { api, whenIdle, callsWaiting, lastFailedLoad } from './api.js';
import { startWaiting, showPageProblem } from './page-load.js';
import { rememberPerson, signInAgain } from './session-end.js';
import { h } from './dom.js';
import { watchIdle, guardUnsaved } from './guards.js';
import { setUpApp } from './app-shell.js';
import { useFeatures } from './features.js';
import { setUpTabKeys } from './tab-keys.js';
import { setUpTabRows } from './tab-row.js';
import { setUpTabMore } from './tab-more.js';
import { setUpTapCells } from './tap-cells.js';
import { setUpHelpText } from './help-text.js';

const SAMPLE_NOTE_MS = 1200;
const HUSH_MS = 1000;

/**
 * Every page starts here: branding → language → page title → menu.
 * @param {{ page: string, titleKey: string, withNav?: boolean }} options
 */
export async function boot({ page, titleKey, withNav = true }) {
  setUpApp();
  let trouble = null;
  const asked = withNav ? api('/me', { redirectOn401: false }).catch((err) => { trouble = err; return null; }) : null;
  let branding;
  try {
    branding = await loadBranding();
  } catch {
    branding = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'en', institution: {}, auth: {} };
  }
  useFeatures(branding.features);
  await initI18n(branding.locale, branding.languages);
  useTimeZone(branding.timezone);
  applyBranding(branding);
  document.title = `${t(titleKey)} · ${branding.appName}`;
  let me = null;
  guardBusyButtons();
  setUpTabKeys();
  setUpTabRows();
  setUpTabMore();
  setUpTapCells();
  setUpHelpText();
  if (branding.siteMode === 'demo') document.addEventListener('scx:demo-sample', () => setTimeout(() => toast(t('sitemode.sampleKept')), SAMPLE_NOTE_MS), { once: true });
  if (withNav) {
    // The menu depends on the role. Signed-out pages and failures fall back to the student menu.
    me = await asked;
    if (me && me.demoReadOnly) holdWrites();
    if (me && me.hold) {
      document.documentElement.dataset.paused = '1';
      import('../components/hold-notice.js').then((m) => m.showHold(me)).catch((err) => console.error(err));
    }
    renderNav(page, branding, me);
    addSkipLink();
    if (me && !(me.user && me.user.mustChangePassword) && !me.needsTwoFactorSetup && Array.isArray(me.attention) && me.attention.length) {
      import('../components/attention-dialog.js').then((m) => m.showAttention(me)).catch((err) => console.error(err));
    }
    if (me) {
      watchIdle(me.idleMinutes);
      guardUnsaved();
      rememberPerson(me);
    } else if (trouble) {
      if (trouble.status === 401) signInAgain(trouble);
      throw Object.assign(trouble, { wholePage: true });
    }
  }
  return { branding, me };
}

/** Keyboard users can jump past the menu straight to the page. */
function addSkipLink() {
  const main = document.querySelector('.app-main');
  if (!main || document.querySelector('.skip-link')) return;
  if (!main.id) main.id = 'main';
  main.tabIndex = -1;
  document.body.prepend(h('a', { class: 'skip-link', href: `#${main.id}` }, t('common.skipToContent')));
}

/**
 * A button that is busy (aria-busy="true") is already sending. CSS stops the mouse; this also stops
 * Enter and Space, which click it too, so nothing is ever sent twice.
 */
export function guardBusyButtons() {
  if (document.documentElement.dataset.busyGuard) return;
  document.documentElement.dataset.busyGuard = '1';
  document.addEventListener('click', (e) => {
    const busy = e.target.closest && e.target.closest('button[aria-busy="true"], a[aria-busy="true"]');
    if (busy) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('submit', (e) => {
    const form = e.target;
    const busy = form.querySelector('button[type="submit"][aria-busy="true"], button:not([type])[aria-busy="true"]');
    if (busy) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.defaultPrevented || form.matches('[role="search"], [method="get"]') || form.querySelector('input[type="search"]')) return;
    const button = e.submitter && e.submitter.matches('button') ? e.submitter : form.querySelector('button[type="submit"], button:not([type])');
    if (button) holdUntilIdle(button);
  }, true);
}

function holdWrites() {
  if (document.documentElement.dataset.demoReadOnly) return;
  document.documentElement.dataset.demoReadOnly = '1';
  document.addEventListener('submit', (e) => {
    if (e.target.matches('[role="search"], [method="get"], [method="dialog"]') || e.target.querySelector('input[type="search"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toast(t('sitemode.readOnlyAdmin'), { tone: 'error' });
  }, true);
}

async function holdUntilIdle(button) {
  button.setAttribute('aria-busy', 'true');
  do {
    await new Promise((done) => setTimeout(done, 0));
    await whenIdle();
    await new Promise((done) => setTimeout(done, 0));
  } while (callsWaiting());
  button.removeAttribute('aria-busy');
}

function hushAtFirst() {
  const parts = [...document.querySelectorAll('.app-main [aria-live="polite"]:not([role="status"])')];
  for (const part of parts) part.setAttribute('aria-live', 'off');
  return () => setTimeout(() => {
    for (const part of parts) part.setAttribute('aria-live', 'polite');
  }, HUSH_MS);
}

/**
 * Wraps a page's main() so an unexpected failure shows a message instead of a blank screen.
 * Fires "scx:ready" when the page is set up, so core/lazy.js can send a form the visitor sent early.
 */
export function start(main) {
  const waited = startWaiting();
  const speakAgain = hushAtFirst();
  main()
    .catch((err) => {
      console.error(err);
      if (!showPageProblem(err, { whole: Boolean(err && err.wholePage) })) toast(errorText(err), { tone: 'error' });
    })
    .finally(() => {
      document.dispatchEvent(new Event('scx:ready'));
      settle().then(() => {
        waited();
        speakAgain();
        const failed = lastFailedLoad();
        if (failed) showPageProblem(failed);
      });
    });
}

const SETTLE_WAIT_MS = 3000;

async function settle() {
  const root = document.documentElement;
  const done = () => { root.dataset.pageSettled = '1'; };
  const timer = setTimeout(done, SETTLE_WAIT_MS);
  do {
    await new Promise((next) => setTimeout(next, 0));
    await whenIdle();
    await new Promise((next) => requestAnimationFrame(() => setTimeout(next, 0)));
  } while (callsWaiting());
  clearTimeout(timer);
  done();
}
