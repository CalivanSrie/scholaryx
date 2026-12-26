import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { withProof } from '../components/proof-dialog.js';
import { lockedNote } from './view-only.js';

const PAGE = 50;
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const state = { view: null, items: [], offset: 0, total: 0, nextRun: 0 };

const say = (text) => tell($('#bk-message'), text);

const num = (n, digits = 1) => formatNumber(n, { maximumFractionDigits: digits });

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return t('backups.unit.gb', { n: num(n / 1024 ** 3) });
  if (n >= 1024 ** 2) return t('backups.unit.mb', { n: num(n / 1024 ** 2) });
  return t('backups.unit.kb', { n: num(n / 1024) });
}

const codeText = (code) => (code && hasText(`backups.code.${code}`) ? t(`backups.code.${code}`) : code || '');

function tag(kind, text) {
  const glyph = kind === 'ok' ? 'check' : kind === 'fail' ? 'x' : kind === 'warn' ? 'alert' : 'minus';
  return h('span', { class: `bk-tag bk-tag--${kind}` }, icon(glyph), text);
}

function statusLines(v) {
  const lines = [];
  const lastOk = state.items.find((r) => r.ok && !r.removed);
  lines.push(lastOk ? [tag('ok', t('backups.status.lastOk', { when: formatDateTime(lastOk.finishedAt) }))] : [tag('warn', t('backups.status.none'))]);
  if (v.keyInvalid) lines.push([tag('fail', t('backups.status.keyInvalid'))]);
  else if (v.encrypted) lines.push([tag('ok', t('backups.status.encrypted'))]);
  else lines.push([tag('warn', t('backups.status.notEncrypted'))]);
  lines.push([tag(v.schedule.enabled ? 'ok' : 'none', v.schedule.enabled ? t('backups.status.scheduleOn', { days: daysText(v.schedule.days), hour: hourText(v.schedule.hour) }) : t('backups.status.scheduleOff'))]);
  if (v.testPlace) lines.push([tag('ok', t(`backups.status.testPlace.${v.testPlace}`))]);
  if (v.running) lines.push([tag('warn', t('backups.status.running'))]);
  return lines.map((parts) => h('li', {}, ...parts));
}

const dayName = (d) => t(`backups.day.${d}`);
const daysText = (days) => (days.length === 7 ? t('backups.everyDay') : days.map(dayName).join(', '));
const hourText = (hour) => `${String(hour).padStart(2, '0')}:00`;

const keyNames = (keys) => keys.map((k) => t(`backups.key.${k}`)).join(', ');

function sealedLines({ data, files }) {
  const lines = [];
  if (data.failed) lines.push(tag('fail', t('backups.sealed.dataFailed', { n: formatNumber(data.failed), keys: keyNames(data.keys) })));
  else lines.push(h('span', { class: 'bk-small' }, data.opened ? t('backups.sealed.dataOpened', { n: formatNumber(data.opened) }) : t('backups.sealed.dataNone')));
  if (files.failed) lines.push(tag('warn', t('backups.sealed.filesFailed', { n: formatNumber(files.failed), keys: keyNames(files.keys) })));
  else if (files.opened) lines.push(h('span', { class: 'bk-small' }, t('backups.sealed.filesOpened', { n: formatNumber(files.opened) })));
  return lines;
}

function testCell(r) {
  const v = state.view;
  const parts = [];
  if (r.test) {
    const text = r.test.ok ? t('backups.test.ok', { when: formatDateTime(r.test.at), tables: formatNumber(r.test.tables) }) : t('backups.test.failed', { when: formatDateTime(r.test.at), reason: codeText(r.test.error) });
    parts.push(tag(r.test.ok ? 'ok' : 'fail', text));
    if (r.test.missing && r.test.missing.length) parts.push(h('span', { class: 'bk-small' }, t('backups.test.missing', { list: r.test.missing.join(', ') })));
    if (r.test.sealed) parts.push(...sealedLines(r.test.sealed));
  } else {
    parts.push(h('span', { class: 'bk-small' }, t('backups.test.never')));
  }
  if (v.testPlace && r.ok && !r.removed) {
    const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('backups.test.run'));
    button.addEventListener('click', () => testOne(r, button));
    parts.push(button);
  }
  return h('td', { 'data-label': t('backups.col.test'), class: 'bk-test-col' }, h('div', { class: 'bk-cell' }, ...parts));
}

function row(r) {
  const result = r.ok
    ? tag(r.removed ? 'none' : 'ok', r.removed ? t('backups.result.removed') : t(r.encrypted ? 'backups.result.okEncrypted' : 'backups.result.ok'))
    : tag('fail', t('backups.result.failed', { reason: codeText(r.error) }));
  const by = h('span', { class: 'bk-small' }, t(`backups.by.${r.by}`));
  return h('tr', {},
    h('th', { scope: 'row', 'data-label': t('backups.col.date') }, h('div', { class: 'bk-cell' }, h('span', {}, formatDateTime(r.startedAt)), by, h('span', { class: 'bk-small bk-file' }, r.file))),
    h('td', { 'data-label': t('backups.col.size') }, r.ok ? sizeText(r.size) : ''),
    h('td', { 'data-label': t('backups.col.sha') }, h('code', { class: 'bk-sha', title: r.sha256 }, r.sha256 ? r.sha256.slice(0, 12) : '')),
    h('td', { 'data-label': t('backups.col.result') }, h('div', { class: 'bk-cell' }, result, r.ok ? h('span', { class: 'bk-small' }, t(r.driver === 'postgres' ? 'backups.result.rowsAbout' : 'backups.result.rows', { tables: formatNumber(r.tables), rows: formatNumber(r.rows) })) : '')),
    testCell(r));
}

function render() {
  const v = state.view;
  $('#bk-status').replaceChildren(...statusLines(v));
  $('#bk-run').disabled = Boolean(v.running);
  $('#bk-list tbody').replaceChildren(...state.items.map(row));
  $('#bk-empty').hidden = state.items.length > 0;
  $('#bk-list').closest('.bk-table-wrap').hidden = state.items.length === 0;
  $('#bk-more').hidden = state.items.length >= state.total;
  document.querySelectorAll('.bk-test-col').forEach((el) => {
    el.hidden = !v.testPlace && !state.items.some((r) => r.test);
  });
  $('#bk-test-after-row').hidden = !v.testPlace;
  $('#bk-folders').replaceChildren(...v.folders.map((f) => h('li', {}, h('strong', {}, t(`backups.folder.${f}`)), h('span', { class: 'bk-small' }, t(`backups.folderHint.${f}`)))));
  $('#bk-command').textContent = v.restoreCommand;
  fillSchedule(v);
}

function fillSchedule(v) {
  $('#bk-enabled').checked = v.schedule.enabled;
  $('#bk-days').replaceChildren(...DAYS.map((d) => h('label', { class: 'bk-check' }, h('input', { type: 'checkbox', value: String(d), checked: v.schedule.days.includes(d) }), h('span', {}, dayName(d)))));
  $('#bk-hour').replaceChildren(...Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), selected: i === v.schedule.hour }, hourText(i))));
  $('#bk-keep').value = String(v.keep);
  $('#bk-test-after').checked = v.testAfter;
}

async function load(more = false) {
  const offset = more ? state.items.length : 0;
  const v = await api(`/admin/backups?limit=${PAGE}&offset=${offset}`);
  state.view = v;
  state.nextRun = v.runWait ? Date.now() + v.runWait * 1000 : 0;
  state.total = v.total;
  state.items = more ? [...state.items, ...v.items] : v.items;
  $('#bk-content').hidden = false;
  render();
}

function sayWait(until) {
  say(t('backups.wait', { time: formatDateTime(new Date(Math.ceil(until / 60000) * 60000).toISOString()) }));
}

async function runNow() {
  if (state.nextRun > Date.now()) {
    sayWait(state.nextRun);
    return;
  }
  const button = $('#bk-run');
  button.setAttribute('aria-busy', 'true');
  say('');
  try {
    const { backup } = await withProof((proof) => api('/admin/backups/run', { method: 'POST', body: { ...proof } }));
    if (backup.ok) toast(t('backups.made'));
    else say(t('backups.result.failed', { reason: codeText(backup.error) }));
    await load();
  } catch (err) {
    if (err && err.code === 'too_many_backups' && err.retryAfter) sayWait(Date.now() + err.retryAfter * 1000);
    else if (err && err.code !== 'cancelled') say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = Boolean(state.view && state.view.running);
  }
}

async function testOne(r, button) {
  button.setAttribute('aria-busy', 'true');
  say('');
  try {
    const { test } = await withProof((proof) => api(`/admin/backups/${encodeURIComponent(r.id)}/test`, { method: 'POST', body: { ...proof } }));
    if (test.ok) toast(t('backups.tested'));
    else say(t('backups.test.failed', { when: formatDateTime(test.at), reason: codeText(test.error) }));
    await load();
  } catch (err) {
    if (err && err.code !== 'cancelled') say(errorText(err));
    button.removeAttribute('aria-busy');
  }
}

async function saveSchedule(event) {
  event.preventDefault();
  const days = [...document.querySelectorAll('#bk-days input:checked')].map((el) => Number(el.value));
  if (!days.length) {
    say(t('backups.schedule.needDay'));
    return;
  }
  const keep = Number($('#bk-keep').value);
  if (!Number.isInteger(keep) || keep < 3 || keep > 60) {
    say(t('backups.schedule.keepRange'));
    return;
  }
  const body = { schedule: { enabled: $('#bk-enabled').checked, days, hour: Number($('#bk-hour').value) }, keep };
  if (state.view.testPlace) body.testAfter = $('#bk-test-after').checked;
  say('');
  try {
    await withProof((proof) => api('/admin/backups/settings', { method: 'POST', body: { ...body, ...proof } }));
    toast(t('backups.schedule.saved'));
    await load();
  } catch (err) {
    if (err && err.code !== 'cancelled') say(errorText(err));
  }
}

start(async () => {
  await boot({ page: 'backups', titleKey: 'backups.pageTitle' });
  $('#bk-run').addEventListener('click', () => runNow());
  $('#bk-reload').addEventListener('click', () => {
    say('');
    load().catch((err) => say(errorText(err)));
  });
  $('#bk-more').addEventListener('click', () => load(true).catch((err) => say(errorText(err))));
  $('#bk-schedule').addEventListener('submit', saveSchedule);
  try {
    await load();
  } catch (err) {
    if (err && err.status === 404) return;
    if (err && err.code === 'demo_locked') lockedNote($('#bk-message'));
    else say(errorText(err));
  }
});
