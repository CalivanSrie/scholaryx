import { boot, start } from '../core/boot.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { api } from '../core/api.js';
import { problemBox } from '../core/page-load.js';
import { setUpRegister } from './registration-cart.js';
import { setUpResults, setUpHistory } from './registration-results.js';

const TABS = ['register', 'results', 'history'];
const SLOTS = { two_summer: ['1', '2', '3'], three: ['1', '2', '3'], quarters: ['1', '2', '3', '4'] };
const state = { termId: '', terms: [], pattern: '', data: null };
const views = {};

function currentTab() {
  const wanted = location.hash.slice(1);
  return TABS.includes(wanted) ? wanted : TABS[0];
}

function termPicker() {
  const box = $('#rg-term');
  const years = [...new Set(state.terms.map((x) => x.year))].sort((a, b) => a - b);
  const now = state.terms.find((x) => x.id === state.termId);
  const year = now ? now.year : years[years.length - 1];
  if (!years.length) {
    box.replaceChildren();
    return;
  }
  const at = years.indexOf(year);
  const go = (y) => {
    const first = state.terms.find((x) => x.year === y);
    if (first) load(first.id);
  };
  const prev = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('registration.term.previous'), disabled: at <= 0 }, icon('chevron-left'));
  const next = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('registration.term.next'), disabled: at >= years.length - 1 }, icon('chevron-right'));
  prev.addEventListener('click', () => go(years[at - 1]));
  next.addEventListener('click', () => go(years[at + 1]));
  const ofYear = state.terms.filter((x) => x.year === year);
  const slots = (SLOTS[state.pattern] || []).filter((code) => !ofYear.some((x) => x.code === code));
  const chips = ofYear.map((x) => {
    const b = h('button', { type: 'button', class: 'rg-term__chip', 'aria-pressed': String(x.id === state.termId) }, pick(x.name) || x.id);
    b.addEventListener('click', () => load(x.id));
    return b;
  }).concat(slots.map((code) => h('button', { type: 'button', class: 'rg-term__chip', disabled: true, 'aria-pressed': 'false' }, t('registration.term.slot', { code }))));
  box.replaceChildren(h('div', { class: 'rg-term__row' }, h('span', { class: 'rg-term__label' }, t('registration.term.label')), years.length > 1 ? prev : null, h('strong', { class: 'rg-term__year' }, String(year)), years.length > 1 ? next : null), h('div', { class: 'rg-term__chips' }, chips));
}

async function load(termId = state.termId) {
  try {
    state.data = await api(`/registration/me${termId ? `?termId=${encodeURIComponent(termId)}` : ''}`);
  } catch (err) {
    const box = $(`#rg-view-${currentTab()}`);
    box.hidden = false;
    box.replaceChildren(problemBox(err, () => load(termId)));
    return;
  }
  state.termId = state.data.termId;
  state.terms = state.data.terms;
  state.pattern = state.data.pattern || '';
  termPicker();
  await show();
}

async function show() {
  const name = currentTab();
  document.querySelectorAll('.rg-view').forEach((v) => { v.hidden = true; });
  document.querySelectorAll('#rg-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === name)));
  const box = $(`#rg-view-${name}`);
  box.hidden = false;
  if (!state.termId) {
    box.replaceChildren(h('p', { class: 'rg-note' }, t('registration.noTerms')));
    return;
  }
  await views[name](box);
}

start(async () => {
  await boot({ page: 'registration', titleKey: 'registration.pageTitle' });
  const ctx = { state, reload: () => load(state.termId) };
  views.register = setUpRegister(ctx);
  views.results = setUpResults(ctx);
  views.history = setUpHistory(ctx);
  document.querySelectorAll('#rg-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = false;
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/registration${location.search}#${tab.dataset.view}`);
      show();
    });
  });
  addEventListener('hashchange', show);
  await load('');
});
