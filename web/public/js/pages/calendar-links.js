import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, hasText, formatDate, enabledLanguages, getLang, languageName } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { toast } from '../core/toast.js';
import { skeletons, errorState } from '../components/states.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { calendarFileButton } from '../components/calendar-file.js';

const SOURCE_KEYS = ['classes', 'exams', 'academic', 'assignments', 'bookings', 'appointments', 'activities'];
const NUMBERS = [['pastDays', 0, 90], ['futureDays', 30, 400], ['maxFeeds', 1, 5], ['idleDays', 30, 730]];
const state = { items: [], sources: [], max: 0, languages: [] };

const sourceName = (key) => t(`calendar.source.${key}`);
const calError = (err) => (err && err.code && hasText(`calendar.error.${err.code}`) ? t(`calendar.error.${err.code}`) : errorText(err));
const say = (text) => tell($('#cal-message'), text);

start(async () => {
  const { me } = await boot({ page: 'calendar-links', titleKey: 'calendar.pageTitle' });
  $('#cal-form').addEventListener('submit', (e) => {
    e.preventDefault();
    create();
  });
  $('#cal-copy').addEventListener('click', copyLink);
  $('#cal-new-done').addEventListener('click', hideLink);
  state.locked = Boolean(me && me.calendarLocked);
  for (const id of ['#cal-create-title', '#cal-help-title']) if (state.locked) $(id).closest('section').hidden = true;
  const perms = new Set((me && me.permissions) || []);
  if (perms.has('admin.settings') && document.documentElement.dataset.siteMode !== 'demo') setUpAdmin();
  await load();
});

async function load() {
  const list = $('#cal-list');
  list.replaceChildren(...skeletons(2));
  try {
    Object.assign(state, await api('/calendar/feeds'));
  } catch (err) {
    list.replaceChildren(errorState(load, err));
    $('#cal-create').hidden = true;
    return;
  }
  const closed = state.links === false;
  for (const id of ['#cal-mine-title', '#cal-help-title']) if (closed) $(id).closest('section').hidden = true;
  $('#cal-create').hidden = state.locked || closed;
  drawList();
  drawForm();
  drawFile();
}

function drawFile() {
  if (!$('#cal-file').hidden) return;
  $('#cal-file').hidden = !state.sources.length;
  $('#cal-file-sources').replaceChildren(...state.sources.map((key) => h('label', { class: 'cal-check' },
    h('input', { type: 'checkbox', value: key, checked: true }), h('span', {}, sourceName(key)))));
  $('#cal-file-actions').replaceChildren(calendarFileButton(() => [...document.querySelectorAll('#cal-file-sources input:checked')].map((x) => x.value)));
}

function drawList() {
  const list = $('#cal-list');
  if (!state.items.length) {
    list.replaceChildren(h('li', { class: 'cal-empty' }, t(state.locked ? 'calendar.demoLocked' : 'calendar.none')));
    return;
  }
  list.replaceChildren(...state.items.map((f) => h('li', { class: 'cal-card' },
    h('div', { class: 'cal-card__head' },
      h('strong', { class: 'cal-card__name' }, icon('calendar'), h('span', {}, f.name)),
      h('span', { class: 'cal-chip' }, t('calendar.endsWith', { hint: f.tokenHint }))),
    h('p', { class: 'cal-card__text' }, f.sources.map(sourceName).join(' · ')),
    h('p', { class: 'cal-card__meta' }, t('calendar.created', { date: formatDate(f.createdAt) }), ' · ',
      f.lastFetchedAt ? t('calendar.lastUsed', { date: formatDate(f.lastFetchedAt, { withTime: true }) }) : t('calendar.neverUsed')),
    state.locked ? null : h('div', { class: 'cal-actions' },
      h('button', { class: 'btn btn--outline btn--sm', type: 'button', onClick: () => rotate(f) }, icon('refresh'), h('span', {}, t('calendar.rotate'))),
      h('button', { class: 'btn btn--danger-soft btn--sm', type: 'button', onClick: () => revoke(f) }, icon('x'), h('span', {}, t('calendar.stop')))))));
}

function drawForm() {
  const box = $('#cal-sources');
  box.replaceChildren(...state.sources.map((key) => h('label', { class: 'cal-check' },
    h('input', { type: 'checkbox', name: 'source', value: key, checked: true }), h('span', {}, sourceName(key)))));
  const langs = state.languages.length ? state.languages : enabledLanguages().map((l) => l.code);
  const select = $('#cal-lang');
  select.replaceChildren(...langs.map((code) => h('option', { value: code, selected: code === getLang() }, languageName(code) || code)));
  const full = state.items.length >= state.max;
  $('#cal-submit').disabled = full || !state.sources.length;
  $('#cal-limit').textContent = full ? t('calendar.limitReached', { max: state.max }) : t('calendar.limit', { count: state.items.length, max: state.max });
  if (!$('#cal-name').value) $('#cal-name').value = t('calendar.defaultName');
}

function formError(text) {
  const el = $('#cal-form-error');
  el.textContent = text;
  el.hidden = !text;
}

async function create() {
  formError('');
  const name = $('#cal-name').value.trim();
  const sources = [...document.querySelectorAll('#cal-sources input:checked')].map((x) => x.value);
  if (!name) return formError(t('calendar.error.name'));
  if (!sources.length) return formError(t('calendar.error.sources'));
  try {
    const out = await api('/calendar/feeds', { method: 'POST', body: { name, sources, lang: $('#cal-lang').value } });
    showLink(out.url);
    await load();
  } catch (err) {
    formError(calError(err));
  }
}

async function rotate(f) {
  if (!(await confirmBox(t('calendar.rotateConfirm'), { title: t('calendar.rotate'), confirmLabel: t('calendar.rotate') }))) return;
  try {
    const out = await api(`/calendar/feeds/${encodeURIComponent(f.id)}/rotate`, { method: 'POST', body: { version: f.version } });
    showLink(out.url);
    await load();
  } catch (err) {
    say(calError(err));
    await load();
  }
}

async function revoke(f) {
  if (!(await confirmBox(t('calendar.stopConfirm'), { title: t('calendar.stop'), confirmLabel: t('calendar.stop'), danger: true }))) return;
  try {
    await api(`/calendar/feeds/${encodeURIComponent(f.id)}/revoke`, { method: 'POST', body: { version: f.version } });
    say(t('calendar.stopped'));
    hideLink();
  } catch (err) {
    say(calError(err));
  }
  await load();
}

function showLink(url) {
  const full = new URL(url, location.origin).href;
  $('#cal-new-url').value = full;
  $('#cal-new').hidden = false;
  $('#cal-new-url').focus();
  $('#cal-new-url').select();
}

function hideLink() {
  $('#cal-new-url').value = '';
  $('#cal-new').hidden = true;
}

async function copyLink() {
  const input = $('#cal-new-url');
  try {
    await navigator.clipboard.writeText(input.value);
    toast(t('calendar.copied'));
  } catch {
    input.select();
    toast(t('calendar.copyManual'));
  }
}

async function setUpAdmin() {
  let data;
  try {
    data = await api('/admin/calendar/settings');
  } catch {
    return;
  }
  const s = data.settings;
  $('#cal-admin').hidden = false;
  $('#cal-admin-sources').replaceChildren(...SOURCE_KEYS.map((key) => h('label', { class: 'cal-check' },
    h('input', { type: 'checkbox', value: key, checked: s.sources[key] === true }), h('span', {}, sourceName(key)))));
  $('#cal-admin-numbers').replaceChildren(...NUMBERS.map(([key, min, max]) => h('div', { class: 'field' },
    h('label', { class: 'field__label', for: `cal-set-${key}` }, t(`calendar.set.${key}`)),
    h('input', { class: 'field__input', id: `cal-set-${key}`, type: 'number', min, max, step: 1, value: s[key], required: true }),
    h('p', { class: 'field__hint' }, t('calendar.range', { min, max })))));
  $('#cal-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = $('#cal-settings-error');
    error.hidden = true;
    const body = {
      sources: Object.fromEntries([...document.querySelectorAll('#cal-admin-sources input')].map((x) => [x.value, x.checked])),
      ...Object.fromEntries(NUMBERS.map(([key]) => [key, Number($(`#cal-set-${key}`).value)])),
    };
    try {
      await withProof((proof) => api('/admin/calendar/settings', { method: 'POST', body: { ...body, ...proof } }));
      toast(t('calendar.saved'));
      await load();
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      error.textContent = calError(err);
      error.hidden = false;
    }
  });
  $('#cal-revoke-all').addEventListener('click', async () => {
    if (!(await confirmBox(t('calendar.revokeAllConfirm'), { title: t('calendar.revokeAll'), confirmLabel: t('calendar.revokeAll'), danger: true }))) return;
    try {
      const out = await withProof((proof) => api('/admin/calendar/revoke-all', { method: 'POST', body: { ...proof } }));
      toast(t('calendar.revokedAll', { count: out.revoked }));
      await load();
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      say(calError(err));
    }
  });
}
