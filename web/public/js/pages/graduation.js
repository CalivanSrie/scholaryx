import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { openCaseDialog } from './grade-staff-common.js';
import { renderHeader, renderCategories, renderLinks } from './graduation-summary.js';
import { renderCourses } from './graduation-courses.js';
import { setUpOffice } from './graduation-office.js';

const CASE_ID = /^[\w-]{1,64}$/;
const tabs = [];
const views = {};

const say = (text) => tell($('#gd-message'), text);

export function renderCheck(data, { own = false, onCurriculum = null, curricula = [], onApply = null, onWithdraw = null } = {}) {
  const parts = [];
  const advisor = data.view === 'advisor';
  if (onCurriculum && curricula.length) {
    const select = h('select', { class: 'field__input', id: 'gd-curriculum' },
      curricula.map((c) => h('option', { value: c.id, selected: c.id === data.curriculum.id }, `${c.code} : ${pick(c.name)}`)));
    select.addEventListener('change', () => onCurriculum(select.value));
    parts.push(h('div', { class: 'field gd-picker' }, h('label', { class: 'field__label', for: 'gd-curriculum' }, t('graduation.picker')), select));
  } else {
    parts.push(h('p', { class: 'gd-curriculum' }, `${data.curriculum.code} : ${pick(data.curriculum.name)}`));
  }
  if (data.simulation) parts.push(h('p', { class: 'gd-banner', role: 'note' }, icon('info', 'icon--sm'), h('span', {}, t('graduation.simulation'))));
  parts.push(renderHeader(data, { advisor }));
  if (own) parts.push(renderLinks(data));
  if (advisor) {
    parts.push(renderCategories(data, { advisor: true }));
    return h('div', { class: 'gd-check' }, parts);
  }
  const body = h('div', { class: 'gd-body' });
  const summaryBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-pressed': 'true' }, t('graduation.view.summary'));
  const coursesBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-pressed': 'false' }, t('graduation.view.courses'));
  const pickView = (courses) => {
    summaryBtn.setAttribute('aria-pressed', String(!courses));
    coursesBtn.setAttribute('aria-pressed', String(courses));
    body.replaceChildren(courses ? renderCourses(data) : renderCategories(data));
  };
  summaryBtn.addEventListener('click', () => pickView(false));
  coursesBtn.addEventListener('click', () => pickView(true));
  parts.push(h('div', { class: 'gd-switch', role: 'group', 'aria-label': t('graduation.view.label') }, summaryBtn, coursesBtn), body);
  pickView(false);
  if (own && !data.simulation) parts.push(applyBox(data, { onApply, onWithdraw }));
  return h('div', { class: 'gd-check' }, parts);
}

function applyBox(data, { onApply, onWithdraw }) {
  const app = data.application;
  const box = h('section', { class: 'gd-card', 'aria-labelledby': 'gd-apply-title' }, h('h2', { class: 'gd-card__title', id: 'gd-apply-title' }, t('graduation.apply.title')));
  if (app) {
    box.append(h('p', {}, t('graduation.apply.status', { status: t(`graduation.status.${app.status}`), date: formatDate(app.createdAt) })));
    if (app.status === 'approved' && app.honours) box.append(h('p', {}, t('graduation.apply.honours', { honours: t(`graduation.honours.${app.honours}`) })));
    if (app.status === 'pending' && onWithdraw) {
      const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('graduation.apply.withdraw'));
      withdraw.addEventListener('click', () => onWithdraw(app));
      box.append(withdraw);
    }
    if (app.status === 'pending') return box;
  }
  if (!data.summary.passed) {
    box.append(h('p', { class: 'gd-note' }, t('graduation.apply.notReady')));
    return box;
  }
  const terms = [...(data.terms || [])].reverse();
  const select = h('select', { class: 'field__input', id: 'gd-apply-term' }, terms.map((x) => h('option', { value: x.id, selected: x.id === data.currentTermId }, `${pick(x.name) || x.id} (${x.id})`)));
  const go = h('button', { type: 'button', class: 'btn btn--primary' }, t('graduation.apply.send'));
  go.addEventListener('click', () => onApply && onApply(select.value, data.digest, go));
  box.append(h('p', { class: 'gd-note' }, t('graduation.apply.intro')),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gd-apply-term' }, t('graduation.apply.term')), select), go);
  return box;
}

async function loadOwn(curriculumId = '') {
  const root = $('#gd-view-check');
  root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
  let data;
  let curricula = [];
  try {
    data = await api(`/graduation/me${curriculumId ? `?curriculumId=${encodeURIComponent(curriculumId)}` : ''}`);
    curricula = (await api('/graduation/curricula')).items || [];
  } catch (err) {
    const known = Boolean(err) && err.code === 'no_curriculum';
    root.replaceChildren(h('p', { class: known ? 'gd-notice' : 'gd-notice gd-notice--bad', role: known ? 'status' : 'alert' }, errorText(err)));
    return;
  }
  root.replaceChildren(renderCheck(data, {
    own: true,
    curricula,
    onCurriculum: (id) => loadOwn(id === data.homeCurriculumId ? '' : id),
    onApply: async (termId, digest, button) => {
      button.setAttribute('aria-busy', 'true');
      try {
        await withProof((proof) => api('/graduation/me/apply', { method: 'POST', body: { termId, digest, ...proof } }));
        toast(t('graduation.apply.sent'));
        await loadOwn();
      } catch (err) {
        if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
      } finally {
        button.removeAttribute('aria-busy');
      }
    },
    onWithdraw: async (app) => {
      try {
        await api(`/graduation/applications/${encodeURIComponent(app.id)}/withdraw`, { method: 'POST', body: {} });
        await loadOwn();
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      }
    },
  }));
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
    say(t('graduation.none'));
    return;
  }
  $(`#gd-view-${name}`).hidden = false;
  if (name === 'check') await loadOwn();
  else if (views[name]) await views[name]();
}

start(async () => {
  const { me } = await boot({ page: 'graduation', titleKey: 'graduation.pageTitle' });
  const g = (me && me.graduation) || {};
  const perms = new Set((me && me.permissions) || []);
  if (g.own) tabs.push('check');
  if (g.office) tabs.push('applications', 'student', 'rules', 'status');
  else if (g.advisor) tabs.push('student');
  document.querySelectorAll('#gd-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = !tabs.includes(tab.dataset.view);
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/graduation#${tab.dataset.view}`);
      show();
    });
  });
  $('#gd-tabs').hidden = tabs.length < 2;
  $('#gd-standing-link').hidden = !(me && me.standing && me.standing.office);
  if (g.office || g.advisor) Object.assign(views, setUpOffice({ renderCheck, office: g.office, canAskStatus: perms.has('records.manage') }));
  window.addEventListener('hashchange', show);
  await show();
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) await openCaseDialog(caseId, { done: show });
});
