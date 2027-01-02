// Admin back office: the sections (tabs) and the overview screen (people, requests, safety checks, latest changes).
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { errorState } from '../components/states.js';
import { clampText } from '../components/reveal.js';

const VIEWS = ['overview', 'users', 'org', 'roles', 'flows', 'timetable', 'landing', 'security', 'systems', 'history', 'translations', 'templates', 'dirsync', 'reclists'];

/** Shows one section at a time, chosen by the address (#users, #security…), like the menu links. */
export function setUpViews() {
  const root = $('#admin');
  const show = () => {
    const tabs = [...document.querySelectorAll('#admin-tabs a')];
    const wanted = location.hash.slice(1);
    const first = tabs.some((a) => a.dataset.view === 'overview') || !tabs.length ? 'overview' : tabs[0].dataset.view;
    const view = VIEWS.includes(wanted) && tabs.some((a) => a.dataset.view === wanted) ? wanted : first;
    root.dataset.view = view;
    tabs.forEach((a) => a.setAttribute('aria-current', a.dataset.view === view ? 'page' : 'false'));
    const current = tabs.find((a) => a.dataset.view === view);
    if (current) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    window.scrollTo({ top: 0 });
  };
  window.addEventListener('hashchange', show);
  show();
}

const CHECKS = [
  ['historyIntact', 'history'],
  ['siteAddress', 'security'],
  ['email', 'security'],
  ['passwordReset', 'security'],
  ['universitySignIn', 'security', 'sso'],
  ['passkeys', 'security', 'passkey'],
  ['networkLock', 'security'],
];

function showTwoStepMissing() {
  for (const [selector, value, type] of [['#user-search', '', 'input'], ['#user-role', '', 'change'], ['#user-state', 'two_factor', 'change']]) {
    const field = $(selector);
    if (!field || field.value === value) continue;
    field.value = value;
    field.dispatchEvent(new Event(type));
  }
}

const NOT_TOLD = '\u0000';
const serverLine = (o) => t('admin.ov.server', { db: o.checks.database, node: o.server.node || NOT_TOLD, since: formatDateTime(o.server.upSince) })
  .split(' · ').filter((part) => !part.includes(NOT_TOLD)).join(' · ');

export async function renderOverview() {
  const box = $('#overview');
  let o;
  try {
    o = await api('/admin/overview');
  } catch (err) {
    box.replaceChildren(h('ul', {}, errorState(renderOverview, err)));
    return;
  }
  const r = o.requests || {};
  const on = (key) => !o.on || o.on[key] !== false;
  const tile = (label, value, { href = '', tone = '', sub = '' } = {}) => h(href ? 'a' : 'div', { class: `ov-tile${tone ? ` ov-tile--${tone}` : ''}`, ...(href ? { href } : {}) },
    h('span', { class: 'ov-tile__value' }, formatNumber(value || 0)),
    h('span', { class: 'ov-tile__label' }, label),
    sub ? h('span', { class: 'ov-tile__sub' }, sub) : null);

  box.replaceChildren(...[
    h('h2', { class: 'visually-hidden', id: 'ov-title' }, t('admin.tab.overview')), // the section's aria-labelledby names it
    h('div', { class: 'ov-grid' },
      tile(t('admin.ov.people'), o.users.total - o.users.off, {
        href: '#users',
        sub: ['student', 'teacher', 'staff', 'admin'].map((k) => `${t(`role.${k}`)} ${formatNumber(o.users.roles[k] || 0)}`).join(' · '),
      }),
      ...(o.requests ? [
        tile(t('admin.ov.waiting'), (r.submitted || 0) + (r.processing || 0), { tone: 'warn', sub: `${t('status.step.submitted')} ${formatNumber(r.submitted || 0)} · ${t('status.step.processing')} ${formatNumber(r.processing || 0)}` }),
        tile(t('status.step.attention'), r.attention, { tone: r.attention ? 'danger' : '' }),
        tile(t('status.step.approved'), r.approved, { tone: 'ok', sub: r.cancelled ? `${t('status.step.cancelled')} ${formatNumber(r.cancelled)}` : '' }),
      ] : []),
      ...(o.signIns ? [
        tile(t('signins.ov.today'), o.signIns.today),
        tile(t('signins.ov.failedToday'), o.signIns.failedToday, { tone: o.signIns.failedToday ? 'warn' : '' }),
      ] : [])),
    o.users.mustTwoFactorButOff
      ? h('p', { class: 'ov-alert', role: 'note' }, icon('alert'), h('span', {}, t('admin.ov.twoFactorMissing', { count: o.users.mustTwoFactorButOff }), ' ',
        h('a', { class: 'link', href: '#users', onclick: showTwoStepMissing }, t('admin.ov.twoFactorShow'))))
      : null,
    o.auditKeyInPrivateFolder
      ? h('p', { class: 'ov-alert', role: 'note' }, icon('info'), h('span', {}, t('admin.ov.auditKeyInPrivateFolder')))
      : null,
    h('div', { class: 'ov-cols' },
      h('section', { class: 'card' },
        h('h3', { class: 'card__title' }, t('admin.ov.checks')),
        h('ul', { class: 'ov-checks' }, CHECKS.filter(([, , feature]) => !feature || on(feature)).map(([key, view]) => h('li', {},
          h('a', { href: `#${view}`, class: `ov-check ov-check--${o.checks[key] ? 'on' : 'off'}` },
            icon(o.checks[key] ? 'check' : 'info'),
            h('span', {}, t(`admin.ov.check.${key}`)),
            h('small', {}, t(o.checks[key] ? 'admin.ov.on' : 'admin.ov.off')))))),
        h('p', { class: 'field__hint' }, serverLine(o))),
      Array.isArray(o.latest) ? h('section', { class: 'card' },
        h('div', { class: 'card__head' },
          h('h3', { class: 'card__title' }, t('admin.ov.latest')),
          h('a', { class: 'link', href: '#history' }, t('admin.ov.allHistory'))),
        o.latest.length
          ? h('ol', { class: 'audit-list' }, o.latest.map((e) => h('li', {},
            h('time', { datetime: e.at }, formatDateTime(e.at)),
            h('span', {}, `${t(`admin.audit.${e.action}`)}${e.byName ? ` · ${e.byName}` : ''}`),
            e.name ? clampText(e.name, { lines: 2, className: 'fields' }) : null)))
          : h('p', { class: 'field__hint' }, t('admin.audit.empty'))) : null),
  ].filter(Boolean)); // replaceChildren would print a skipped part as "null"
}
