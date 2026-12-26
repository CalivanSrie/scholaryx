import { boot, start } from '../core/boot.js';
import { $, h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { holdBanner } from '../components/hold-notice.js';
import { setUpTracker } from './grade-office-tracker.js';
import { setUpReports, setUpStudent } from './grade-office-reports.js';
import { setUpChangesList, setUpAudit } from './grade-office-changes.js';
import { setUpSettings } from './grade-office-settings.js';
import { showCase } from './grade-office-case.js';
import { loadScope } from './grade-staff-common.js';

const params = new URLSearchParams(location.search);
const CASE_ID = /^[\w-]{1,64}$/;
const STUDENT_ID = /^[\w-]{1,64}$/;
const views = {};

const back = () => {
  const link = h('a', { class: 'btn btn--outline btn--sm ge-back', href: '/grade-office' }, icon('chevron-left'), h('span', {}, t('gradestaff.office.back')));
  link.addEventListener('click', (event) => {
    event.preventDefault();
    history.replaceState(null, '', `/grade-office${location.hash}`);
    show();
  });
  return link;
};

function allowedTabs(can, settings) {
  const any = ['grades.review', 'grades.approve', 'grades.manage', 'grades.view'].some(can);
  const decide = ['grades.review', 'grades.approve', 'grades.manage'].some(can);
  return [
    any ? 'tracker' : '',
    can('grades.view') ? 'reports' : '',
    decide ? 'changes' : '',
    ['grades.manage', 'grades.review'].some(can) ? 'audit' : '',
    can('grades.view') ? 'student' : '',
    can('grades.manage') && settings ? 'settings' : '',
  ].filter(Boolean);
}

let tabs = [];

function currentTab() {
  const wanted = location.hash.slice(1);
  return tabs.includes(wanted) ? wanted : tabs[0];
}

async function show() {
  const caseId = new URLSearchParams(location.search).get('case');
  document.querySelectorAll('.go-view').forEach((v) => { v.hidden = true; });
  if (caseId && CASE_ID.test(caseId)) {
    const box = $('#go-view-case');
    box.hidden = false;
    document.querySelectorAll('#go-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', 'false'));
    await showCase(box, caseId, { back });
    return;
  }
  const name = currentTab();
  document.querySelectorAll('#go-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === name)));
  if (!name) {
    $('#go-view-tracker').replaceChildren(h('p', { class: 'gs-notice' }, t('gradestaff.office.none')));
    $('#go-view-tracker').hidden = false;
    return;
  }
  $(`#go-view-${name}`).hidden = false;
  if (views[name] && views[name].load) await views[name].load();
}

start(async () => {
  const { me } = await boot({ page: 'grade-office', titleKey: 'gradestaff.officeTitle' });
  const banner = holdBanner(me);
  if (banner) $('.go-page').prepend(banner);
  const perms = new Set((me && me.permissions) || []);
  const can = (p) => perms.has(p);
  tabs = allowedTabs(can, Boolean(me && me.grades && me.grades.settings) && document.documentElement.dataset.siteMode !== 'demo');
  document.querySelectorAll('#go-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = !tabs.includes(tab.dataset.view);
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/grade-office#${tab.dataset.view}`);
      show();
    });
  });
  $('#go-tabs').hidden = tabs.length < 2;
  const scope = await loadScope();
  views.tracker = setUpTracker($('#go-view-tracker'), { scope, canRemind: can('grades.manage') });
  views.reports = setUpReports($('#go-view-reports'), { scope });
  views.changes = setUpChangesList($('#go-view-changes'));
  views.audit = setUpAudit($('#go-view-audit'), { allUnits: Boolean(me && me.grades && me.grades.allUnits) });
  const student = params.get('student');
  views.student = setUpStudent($('#go-view-student'), { first: student && STUDENT_ID.test(student) ? student : '' });
  views.settings = setUpSettings($('#go-view-settings'));
  window.addEventListener('hashchange', show);
  if (student && STUDENT_ID.test(student) && tabs.includes('student') && !location.hash) location.hash = 'student';
  await show();
});
