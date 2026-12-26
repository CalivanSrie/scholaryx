import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, formatDate, getLang } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { openCaseDialog } from './grade-staff-common.js';
import { setUpOffice, setUpTypes } from './competency-office.js';
import { cardTable } from '../components/table-cards.js';

const CASE_ID = /^[\w-]{1,64}$/;
const tabs = [];
const views = {};

const say = (text) => tell($('#gd-message'), text);

const score = (v) => (v === null || v === undefined ? '-' : String(v));

export function testTable(test, { print = true } = {}) {
  const head = [t('competency.col.date'), ...test.parts.map((p) => `${pick(p.name)} (${p.max})`), t('competency.col.total'), t('competency.col.result')];
  if (print) head.push(t('competency.col.print'));
  const rows = test.attempts.map((a) => {
    const cells = [h('td', {}, formatDate(a.takenOn)), ...test.parts.map((p) => h('td', {}, `${score(a.parts[p.key])}/${p.max}`)), h('td', {}, score(a.total)),
      h('td', {}, h('span', { class: a.passed ? 'cp-pass' : 'cp-fail' }, t(a.passed ? 'competency.passed' : 'competency.failed')))];
    if (print) {
      cells.push(h('td', {}, a.canPrint
        ? h('a', { class: 'btn btn--outline btn--sm', href: `/api/competency/me/${encodeURIComponent(a.id)}/report.pdf?lang=${encodeURIComponent(getLang())}` }, t('competency.print'))
        : '-'));
    }
    return h('tr', {}, cells);
  });
  return h('section', { class: 'gd-card', 'aria-label': pick(test.name) },
    h('h2', { class: 'gd-card__title' }, pick(test.name)),
    h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': pick(test.name) },
      cardTable(h('table', { class: 'data-table gd-table' }, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, rows)))));
}

async function mine() {
  const root = $('#gd-view-mine');
  root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
  try {
    const data = await api('/competency/me');
    root.replaceChildren(h('div', { class: 'cp-tests' }, data.tests.length ? data.tests.map((x) => testTable(x)) : h('p', { class: 'gd-note' }, t('competency.noResults'))));
  } catch (err) {
    root.replaceChildren(h('p', { class: 'gd-note', role: 'alert' }, errorText(err)));
  }
}

function currentTab() {
  const wanted = location.hash.slice(1);
  return tabs.includes(wanted) ? wanted : tabs[0];
}

async function show() {
  const name = currentTab();
  document.querySelectorAll('.gd-view').forEach((v) => { v.hidden = true; });
  document.querySelectorAll('#gd-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === name)));
  if (!name) {
    say(t('competency.none'));
    return;
  }
  $(`#gd-view-${name}`).hidden = false;
  if (views[name]) await views[name]();
}

start(async () => {
  const { me } = await boot({ page: 'competency', titleKey: 'competency.pageTitle' });
  const c = (me && me.competency) || {};
  if (c.own) tabs.push('mine');
  if (c.office) tabs.push('office', 'types');
  document.querySelectorAll('#gd-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = !tabs.includes(tab.dataset.view);
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/competency#${tab.dataset.view}`);
      show();
    });
  });
  $('#gd-tabs').hidden = tabs.length < 2;
  views.mine = mine;
  if (c.office) {
    views.office = setUpOffice($('#gd-view-office'));
    views.types = setUpTypes($('#gd-view-types'));
  }
  window.addEventListener('hashchange', show);
  await show();
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) await openCaseDialog(caseId, { done: show });
});
