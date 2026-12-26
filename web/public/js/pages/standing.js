import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { openCaseDialog, loadScope } from './grade-staff-common.js';
import { statusList, hasUnsent, curriculumText } from './graduation-office.js';
import { gpaText, num } from './graduation-summary.js';
import { cardTable } from '../components/table-cards.js';

const CASE_ID = /^[\w-]{1,64}$/;
const STATUSES = ['normal', 'probation', 'low_probation', 'retire', 'not_assessed'];
const tabs = [];
const views = {};

const fail = (root, err) => root.replaceChildren(h('p', { class: 'gd-note', role: 'alert' }, errorText(err)));
const say = (text) => tell($('#gd-message'), text);

function table(head, rows) {
  return h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': head.filter(Boolean).join(', ') },
    cardTable(h('table', { class: 'data-table gd-table' }, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length }, t('common.empty')))))));
}

async function proved(path, body) {
  return withProof((proof) => api(path, { method: 'POST', body: { ...body, ...proof } }));
}

function listView(scope) {
  const root = $('#gd-view-list');
  const terms = [...scope.terms].reverse();
  const term = h('select', { class: 'field__input', id: 'sd-term' }, terms.map((x) => h('option', { value: x.id, selected: x.id === scope.currentTermId }, `${pick(x.name) || x.id} (${x.id})`)));
  const unit = h('select', { class: 'field__input', id: 'sd-unit' }, h('option', { value: '' }, t('standing.allUnits')), scope.units.map((u) => h('option', { value: u.id }, pick(u.name))));
  const status = h('select', { class: 'field__input', id: 'sd-status' }, h('option', { value: '' }, t('common.all')), STATUSES.map((s) => h('option', { value: s }, t(`standing.status.${s}`))));
  const submit = h('button', { type: 'button', class: 'btn btn--primary btn--sm', hidden: true }, t('standing.submit'));
  const out = h('div', { class: 'gd-check' });
  root.replaceChildren(h('div', { class: 'gd-bar' },
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'sd-term' }, t('standing.term')), term),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'sd-unit' }, t('standing.unit')), unit),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'sd-status' }, t('standing.statusFilter')), status), submit), out);
  const load = async () => {
    if (!term.value) {
      out.replaceChildren(h('p', { class: 'gd-note' }, t('standing.noTerms')));
      return;
    }
    out.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    const q = new URLSearchParams({ termId: term.value });
    if (unit.value) q.set('unitId', unit.value);
    if (status.value) q.set('status', status.value);
    try {
      const data = await api(`/standing/office?${q}`);
      submit.hidden = !hasUnsent(data);
      out.replaceChildren(
        h('ul', { class: 'sd-counts' }, Object.entries(data.counts).map(([k, n]) => h('li', {}, `${t(`standing.status.${k}`)}: ${n}`))),
        table([t('graduation.col.student'), t('standing.col.status'), t('standing.col.gpax'), t('standing.col.ca'), t('standing.col.reasons'), t('standing.col.published')],
          data.items.map((r) => h('tr', {}, h('td', {}, [r.studentId, r.name].filter(Boolean).join(' · ')), h('td', {}, t(`standing.status.${r.status}`)), h('td', {}, gpaText(r.gpax)), h('td', {}, num(r.ca)),
            h('td', {}, (r.reasonCodes || []).map((c) => t(`standing.reason.${c}`)).join(', ')), h('td', {}, r.published ? t('standing.yes') : t('standing.no'))))),
        h('h2', { class: 'gd-card__title' }, t('standing.batches')),
        table([t('standing.col.batch'), t('standing.col.status'), t('standing.col.counts'), t('graduation.col.date'), ''], data.batches.map((b) => {
          const actions = [];
          if (b.caseId) {
            const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('graduation.office.open'));
            open.addEventListener('click', () => openCaseDialog(b.caseId, { done: load }));
            actions.push(open);
          }
          if (b.status === 'pending') {
            const back = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('standing.withdraw'));
            back.addEventListener('click', async () => {
              try {
                await api(`/standing/batches/${encodeURIComponent(b.id)}/withdraw`, { method: 'POST', body: {} });
                await load();
              } catch (err) {
                toast(errorText(err), { tone: 'error' });
              }
            });
            actions.push(back);
          }
          return h('tr', {}, h('td', {}, b.id), h('td', {}, t(`standing.batch.${b.status}`)), h('td', {}, Object.entries(b.counts || {}).map(([k, n]) => `${t(`standing.status.${k}`)} ${n}`).join(', ')),
            h('td', {}, formatDate(b.createdAt)), h('td', {}, actions));
        })));
    } catch (err) {
      submit.hidden = true;
      fail(out, err);
    }
  };
  submit.addEventListener('click', async () => {
    if (!unit.value) {
      toast(t('standing.pickUnit'), { tone: 'error' });
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    try {
      await proved('/standing/batches', { termId: term.value, unitId: unit.value });
      toast(t('standing.submitted'));
      await load();
    } catch (err) {
      if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  [term, unit, status].forEach((x) => x.addEventListener('change', load));
  return load;
}

function honoursView() {
  const root = $('#gd-view-honours');
  return async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    try {
      const data = await api('/standing/honours?limit=200');
      root.replaceChildren(h('p', { class: 'gd-note' }, t('standing.honoursIntro')), table([t('graduation.col.student'), t('graduation.col.curriculum'), t('graduation.col.term'), t('graduation.col.status'), t('graduation.col.honours')],
        data.items.map((x) => h('tr', {}, h('td', {}, [x.studentId, x.name].filter(Boolean).join(' · ')), h('td', {}, curriculumText(x.curriculum)), h('td', {}, x.termId), h('td', {}, t(`graduation.status.${x.status}`)), h('td', {}, t(`graduation.honours.${x.honours}`))))), h('p', { class: 'gd-note' }, t('graduation.office.total', { n: data.total })));
    } catch (err) {
      fail(root, err);
    }
  };
}

function settingsView() {
  const root = $('#gd-view-settings');
  const load = async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    let s;
    try {
      s = (await api('/standing/settings')).settings;
    } catch (err) {
      fail(root, err);
      return;
    }
    const fields = [];
    const input = (key, value, step, label) => {
      const el = h('input', { class: 'field__input', id: `sd-s-${key}`, type: 'number', step, value });
      fields.push([key, el]);
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: el.id }, label), el);
    };
    const box = (key, value, label) => {
      const el = h('input', { type: 'checkbox', id: `sd-s-${key}`, checked: value === true });
      fields.push([key, el]);
      return h('label', { class: 'gd-check-line', for: el.id }, el, h('span', {}, label));
    };
    const save = h('button', { type: 'button', class: 'btn btn--primary' }, t('standing.settings.save'));
    root.replaceChildren(h('section', { class: 'gd-card' },
      h('p', { class: 'gd-note' }, t('standing.settings.intro')),
      h('div', { class: 'gd-grid' },
        input('retireBelow', s.retireBelow, 0.01, t('standing.settings.retireBelow')),
        input('lowProbationBelow', s.lowProbationBelow, 0.01, t('standing.settings.lowProbationBelow')),
        input('probationBelow', s.probationBelow, 0.01, t('standing.settings.probationBelow')),
        input('retireAfterLowProbation', s.retireAfterLowProbation, 1, t('standing.settings.retireAfterLowProbation')),
        input('retireAfterProbation', s.retireAfterProbation, 1, t('standing.settings.retireAfterProbation')),
        input('fromRegularTerm', s.fromRegularTerm, 1, t('standing.settings.fromRegularTerm')),
        input('honours.first', s.honours.first, 0.01, t('standing.settings.first')),
        input('honours.second', s.honours.second, 0.01, t('standing.settings.second'))),
      h('div', { class: 'gd-fieldset' },
        box('countSummer', s.countSummer, t('standing.settings.countSummer')),
        box('retireOverMaxYears', s.retireOverMaxYears, t('standing.settings.retireOverMaxYears')),
        box('honours.noFOrU', s.honours.noFOrU, t('standing.settings.noFOrU')),
        box('honours.noRepeat', s.honours.noRepeat, t('standing.settings.noRepeat')),
        box('honours.withinNormalYears', s.honours.withinNormalYears, t('standing.settings.withinNormalYears')),
        box('honours.allowTransfer', s.honours.allowTransfer, t('standing.settings.allowTransfer'))),
      save));
    save.addEventListener('click', async () => {
      const body = { honours: {} };
      for (const [key, el] of fields) {
        const value = el.type === 'checkbox' ? el.checked : Number(el.value);
        if (key.startsWith('honours.')) body.honours[key.slice(8)] = value;
        else body[key] = value;
      }
      save.setAttribute('aria-busy', 'true');
      try {
        await proved('/standing/settings', body);
        toast(t('standing.settings.saved'));
        await load();
      } catch (err) {
        if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
      } finally {
        save.removeAttribute('aria-busy');
      }
    });
  };
  return load;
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
    say(t('standing.none'));
    return;
  }
  $(`#gd-view-${name}`).hidden = false;
  if (views[name]) await views[name]();
}

start(async () => {
  const { me } = await boot({ page: 'standing', titleKey: 'standing.pageTitle' });
  const perms = new Set((me && me.permissions) || []);
  const office = Boolean(me && me.standing && me.standing.office);
  if (office) tabs.push('list');
  if (perms.has('graduation.manage') && me.graduation && me.graduation.office) tabs.push('honours');
  if (office) tabs.push('status');
  if (office && document.documentElement.dataset.siteMode === 'demo') me.standing.settings = false;
  if (office && me.standing.settings) tabs.push('settings');
  document.querySelectorAll('#gd-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = !tabs.includes(tab.dataset.view);
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/standing#${tab.dataset.view}`);
      show();
    });
  });
  $('#gd-tabs').hidden = tabs.length < 2;
  if (office) {
    const scope = await loadScope('/standing/scope');
    views.list = listView(scope);
    views.status = statusList($('#gd-view-status'), '/standing/office/record-status', { canAsk: perms.has('records.manage'), want: 'dismissed' });
    views.settings = settingsView();
  }
  views.honours = honoursView();
  window.addEventListener('hashchange', show);
  await show();
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) await openCaseDialog(caseId, { done: show });
});
