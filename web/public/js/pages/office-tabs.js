import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { startWaiting, problemBox } from '../core/page-load.js';
import { cardTable } from '../components/table-cards.js';

export const say = (prefix, text, how) => tell($(`#${prefix}-message`), text, how);

export function failed(prefix, err) {
  say(prefix, errorText(err), { bad: true });
}

const settingsLocked = () => document.documentElement?.dataset?.siteMode === 'demo';

export function setUpTabs(prefix, page, tabs, views) {
  const list = tabs.filter((name) => name && !(name === 'settings' && settingsLocked()));
  const current = () => (list.includes(location.hash.slice(1)) ? location.hash.slice(1) : list[0]);
  let shows = 0;
  let problem = null;
  async function show() {
    say(prefix, '');
    document.querySelectorAll(`.${prefix}-view`).forEach((v) => { v.hidden = v.id !== `${prefix}-view-case` ? true : v.hidden; });
    const name = current();
    document.querySelectorAll(`#${prefix}-tabs [role="tab"]`).forEach((tab) => {
      tab.hidden = !list.includes(tab.dataset.view);
      tab.setAttribute('aria-selected', String(tab.dataset.view === name));
    });
    if (!name) {
      const message = $(`#${prefix}-message`);
      if (message && !document.getElementById(`${prefix}-none`)) message.after(h('div', { class: 'empty', role: 'status', id: `${prefix}-none` }, h('p', {}, t('common.nothingHere'))));
      return;
    }
    const box = $(`#${prefix}-view-${name}`);
    const turn = (shows += 1);
    box.hidden = false;
    if (problem) problem.remove();
    problem = null;
    const waited = startWaiting();
    try {
      await views[name](box);
    } catch (err) {
      if (turn !== shows) return;
      box.hidden = true;
      problem = problemBox(err, show);
      box.before(problem);
    } finally {
      waited();
    }
  }
  document.querySelectorAll(`#${prefix}-tabs [role="tab"]`).forEach((tab) => {
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/${page}#${tab.dataset.view}`);
      show();
    });
  });
  return show;
}

export function table(prefix, columns, rows) {
  return h('div', { class: `table-scroll ${prefix}-scroll`, tabindex: '0' },
    cardTable(h('table', { class: `data-table ${prefix}-table` },
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell) => h('td', {}, cell === null || cell === undefined ? '-' : cell))))))));
}

export function field(label, input) {
  const id = `f-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input);
}

export function caseLink(caseId) {
  return caseId ? h('a', { class: 'link', href: `/inbox?view=mine&open=${encodeURIComponent(caseId)}` }, t('exams.openCase')) : '-';
}

export function empty(prefix, key) {
  return h('p', { class: `${prefix}-message` }, t(key));
}
