import { boot, start } from '../core/boot.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { api } from '../core/api.js';
import { errorText } from '../core/errors.js';
import { caseTimeline, caseStatus } from '../components/case-timeline.js';
import { caseRows } from '../components/case-facts.js';
import { holdBanner } from '../components/hold-notice.js';
import { setUpRequests, setUpBehalf, setUpWaitlists } from './registration-office-requests.js';
import { setUpSettings, setUpImports } from './registration-office-settings.js';

const CASE_ID = /^[\w-]{1,64}$/;
const views = {};
let tabs = [];

function currentTab() {
  const wanted = location.hash.slice(1);
  return tabs.includes(wanted) ? wanted : tabs[0];
}

const back = () => {
  const link = h('a', { class: 'btn btn--outline btn--sm', href: '/registration-office' }, icon('chevron-left'), h('span', {}, t('registration.office.back')));
  link.addEventListener('click', (event) => {
    event.preventDefault();
    history.replaceState(null, '', `/registration-office${location.hash}`);
    show();
  });
  return link;
};

async function showCase(box, caseId) {
  let c;
  try {
    c = (await api(`/workflow/cases/${encodeURIComponent(caseId)}`)).case;
  } catch (err) {
    box.replaceChildren(back(), h('p', { class: 'rg-note', role: 'alert' }, errorText(err)));
    return;
  }
  box.replaceChildren(...[back(),
    h('div', { class: 'rg-case-head' }, h('div', {}, h('h2', { class: 'section-title' }, pick(c.title)), h('p', { class: 'rg-row__meta' }, `${pick(c.typeName)} · ${c.reference}`)), caseStatus(c.status)),
    h('dl', { class: 'rg-facts' }, caseRows(c).map(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
    c.can && c.can.decide ? h('p', {}, h('a', { class: 'btn btn--primary btn--sm', href: `/inbox?open=${encodeURIComponent(c.id)}` }, icon('check'), h('span', {}, t('registration.office.decide')))) : null,
    h('h3', { class: 'section-title' }, t('workflow.steps')),
    caseTimeline(c)].filter(Boolean));
}

async function show() {
  document.querySelectorAll('.rg-view').forEach((v) => { v.hidden = true; });
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) {
    const box = $('#rg-view-case');
    box.hidden = false;
    document.querySelectorAll('#rg-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', 'false'));
    await showCase(box, caseId);
    return;
  }
  const name = currentTab();
  document.querySelectorAll('#rg-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === name)));
  if (!name) {
    const box = $('#rg-view-requests');
    box.hidden = false;
    box.replaceChildren(h('p', { class: 'empty' }, t('registration.office.none')));
    return;
  }
  const box = $(`#rg-view-${name}`);
  box.hidden = false;
  await views[name](box);
}

start(async () => {
  const { me } = await boot({ page: 'registration-office', titleKey: 'registration.officeTitle' });
  const banner = holdBanner(me);
  if (banner) $('.rg-page').prepend(banner);
  const perms = new Set((me && me.permissions) || []);
  const can = (p) => perms.has(p);
  const office = can('registration.manage') || can('registration.approve');
  tabs = [
    office ? 'requests' : '',
    can('registration.manage') ? 'behalf' : '',
    can('registration.manage') ? 'waitlists' : '',
    me && me.registration && me.registration.settings ? 'settings' : '',
    office ? 'imports' : '',
  ].filter((name) => name && !(name === 'settings' && document.documentElement.dataset.siteMode === 'demo'));
  views.requests = setUpRequests();
  views.behalf = setUpBehalf();
  views.waitlists = setUpWaitlists();
  views.settings = setUpSettings();
  views.imports = setUpImports(can('registration.manage'));
  document.querySelectorAll('#rg-tabs [role="tab"]').forEach((tab) => {
    tab.hidden = !tabs.includes(tab.dataset.view);
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/registration-office#${tab.dataset.view}`);
      show();
    });
  });
  addEventListener('hashchange', show);
  await show();
});
