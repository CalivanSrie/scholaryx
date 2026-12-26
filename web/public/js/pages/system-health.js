import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { showMore, whenNear } from '../components/reveal.js';
import { skeletons } from '../components/states.js';
import { lockedNote } from './view-only.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STATUS_ICON = { ok: 'check', warn: 'alert', fail: 'x', unknown: 'minus' };
const METRICS = [
  { key: 'diskMinPercent', unit: 'percent' },
  { key: 'dbMs', unit: 'ms' },
  { key: 'mailWaiting', unit: 'count' },
  { key: 'jobsFailing', unit: 'count' },
  { key: 'rssMb', unit: 'mb' },
  { key: 'loopP99Ms', unit: 'ms' },
];
const LABELS = new Set(['data', 'uploads', 'forms', 'private', 'backups']);

const say = (text) => tell($('#sh-message'), text);

const statusTag = (status) => h('span', { class: `status-tag sh-status sh-status--${status}` }, icon(STATUS_ICON[status] || 'minus'), t(`health.status.${status}`));

const num = (n, digits = 1) => formatNumber(n, { maximumFractionDigits: digits });
const gb = (bytes) => t('health.unit.gb', { n: num(bytes / 1024 ** 3) });
const when = (iso) => (iso ? formatDateTime(iso) : t('health.never'));
const yes = (v) => (v === null || v === undefined ? t('health.unknownValue') : v ? t('health.yes') : t('health.no'));

function metricText(unit, v) {
  if (v === null || v === undefined) return t('health.noValue');
  if (unit === 'percent') return t('health.unit.percent', { n: num(v) });
  if (unit === 'ms') return t('health.unit.ms', { n: num(v) });
  if (unit === 'mb') return t('health.unit.mb', { n: num(v) });
  return formatNumber(v);
}

function detailText(code) {
  const m = /^disk_(low|unreadable|timeout)_([a-z]+)$/.exec(code);
  if (m && LABELS.has(m[2])) return t(`health.detail.disk_${m[1]}`, { label: t(`health.disk.${m[2]}`) });
  return hasText(`health.detail.${code}`) ? t(`health.detail.${code}`) : code;
}

function facts(rows) {
  return h('dl', { class: 'sh-facts' }, ...rows.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

function factsOf(p) {
  const v = p.value || {};
  switch (p.key) {
    case 'disk':
      return facts((v.volumes || []).map((d) => [t(`health.disk.${LABELS.has(d.label) ? d.label : 'data'}`),
        d.freePercent === null ? t('health.unknownValue') : t('health.disk.free', { free: gb(d.freeBytes), total: gb(d.totalBytes), percent: num(d.freePercent) })]));
    case 'database':
      return facts([
        [t('health.db.adapter'), v.adapter || ''],
        [t('health.db.ms'), metricText('ms', v.ms)],
        v.sizeBytes !== null && v.sizeBytes !== undefined ? [t('health.db.size'), v.sizeBytes >= 1024 ** 3 ? gb(v.sizeBytes) : t('health.unit.mb', { n: num(v.sizeBytes / 1024 ** 2) })] : null,
        v.pool ? [t('health.db.pool'), t('health.db.poolValue', { total: v.pool.total, idle: v.pool.idle, waiting: v.pool.waiting })] : null,
      ]);
    case 'mail':
      return facts([
        [t('health.mail.enabled'), yes(v.enabled)],
        v.waiting !== null && v.waiting !== undefined ? [t('health.mail.waiting'), formatNumber(v.waiting)] : null,
        v.held !== null && v.held !== undefined ? [t('health.mail.held'), formatNumber(v.held)] : null,
        v.sentThisHour !== null && v.sentThisHour !== undefined ? [t('health.mail.sentThisHour'), formatNumber(v.sentThisHour)] : null,
      ]);
    case 'jobs':
      return facts([
        [t('health.jobs.count'), formatNumber((v.jobs || []).length)],
        [t('health.jobs.failing'), formatNumber(v.failing || 0)],
      ]);
    case 'connections':
      return facts([
        [t('health.conn.sso'), yes(v.ssoConfigured)],
        v.ssoConfigured ? [t('health.conn.lastSso'), when(v.lastSsoSignInAt)] : null,
        v.dirSync ? [t('health.conn.dirSync'), `${when(v.dirSync.lastRunAt)} · ${v.dirSync.lastOk === false ? t('health.job.failed') : v.dirSync.lastOk ? t('health.job.ok') : t('health.job.notRun')}`] : null,
        [t('health.conn.translator'), yes(v.translatorKey)],
        [t('health.conn.mailHost'), yes(v.mailHost)],
        v.virusScan ? [t('health.conn.virusScan'), detailText(v.virusScan)] : null,
        v.checked ? [t('health.conn.smtp'), v.smtp ? detailText(v.smtp) : t('health.conn.notSet')] : null,
        v.checked ? [t('health.conn.ssoIssuer'), v.ssoIssuer ? detailText(v.ssoIssuer) : t('health.conn.notSet')] : null,
      ]);
    case 'runtime':
      return facts([
        [t('health.rt.uptime'), t('health.unit.hours', { n: num((v.uptimeSeconds || 0) / 3600) })],
        [t('health.rt.node'), v.node || ''],
        v.app ? [t('health.rt.app'), v.app] : null,
        v.processes ? [t('health.rt.processes'), formatNumber(v.processes)] : null,
        [t('health.rt.memory'), t('health.rt.memoryValue', { rss: num(v.rssMb), heap: num(v.heapUsedMb) })],
        [t('health.rt.loop'), metricText('ms', v.loopP99Ms)],
        Array.isArray(v.load) ? [t('health.rt.load'), v.load.map((n) => num(n, 2)).join(' · ')] : null,
      ]);
    case 'security':
      return facts([
        [t('health.sec.audit'), v.auditIntact === null ? t('health.unknownValue') : v.auditIntact ? t('health.sec.intact') : t('health.sec.broken')],
        [t('health.sec.keys'), ['files', 'twoFactor', 'records'].map((k) => `${t(`health.sec.key.${k}`)}: ${yes(v.keys && v.keys[k])}`).join(' · ')],
        [t('health.sec.https'), yes(v.siteHttps)],
        [t('health.sec.proxy'), yes(v.trustProxy)],
        [t('health.sec.mode'), t(`health.sec.mode.${v.siteMode === 'demo' ? 'demo' : 'real'}`)],
      ]);
    default:
      return null;
  }
}

const roomy = matchMedia('(min-width: 45em)');
const needsLook = (p) => p.status !== 'ok' || p.detail.length > 0;

function card(p) {
  const detail = p.detail.length ? h('ul', { class: 'sh-detail' }, ...p.detail.map((c) => h('li', {}, detailText(c)))) : null;
  return h('details', { class: 'sh-card', open: needsLook(p) || roomy.matches },
    h('summary', { class: 'sh-card__head' },
      h('h3', { class: 'sh-card__title', id: `sh-card-${p.key}` }, pick(p.name)),
      statusTag(p.status)),
    h('div', { class: 'sh-card__body' }, factsOf(p), detail));
}

const JOB_NAMES = { 'dirsync.run': 'health.conn.dirSync' };
const jobName = (id) => {
  const key = JOB_NAMES[id] || `health.jobName.${id}`;
  return hasText(key) ? t(key) : '';
};

function jobResult(j) {
  if (!j.on) return t('health.job.off');
  if (j.running) return t('health.job.running');
  if (j.failStreak >= 3) return t('health.job.failStreak', { n: j.failStreak });
  if (j.lastOk === false) return t('health.job.failed');
  if (j.overdue) return t('health.job.overdue');
  return j.lastOk ? t('health.job.ok') : t('health.job.notRun');
}

function renderJobs(probe) {
  const panel = $('#sh-jobs-panel');
  const rows = (probe && probe.value && probe.value.jobs) || [];
  panel.hidden = !rows.length;
  const body = $('#sh-jobs tbody');
  body.replaceChildren(...rows.map((j) => h('tr', { 'data-status': j.status },
    h('th', { scope: 'row', 'data-label': t('health.job.name') }, jobName(j.name) || j.name, jobName(j.name) ? h('small', { class: 'sh-job__code' }, j.name) : null),
    h('td', { 'data-label': t('health.job.every') }, j.minutes >= 60 && j.minutes % 60 === 0 ? t('health.unit.everyHours', { n: j.minutes / 60 }) : t('health.unit.everyMinutes', { n: j.minutes })),
    h('td', { 'data-label': t('health.job.lastRun') }, when(j.lastRunAt)),
    h('td', { 'data-label': t('health.job.result') }, statusTag(j.status), ' ', jobResult(j)),
    h('td', { 'data-label': t('health.job.nextRun') }, j.on && j.nextRunAt ? formatDateTime(j.nextRunAt) : '—'))));
  showMore(body, { keep: (tr) => tr.dataset.status !== 'ok', after: body.closest('.table-scroll') });
  $('#sh-jobs-more').open = roomy.matches || rows.some((j) => j.status !== 'ok');
}

function render(data) {
  const overall = $('#sh-overall');
  overall.replaceChildren(statusTag(data.overall), ' ', t(`health.overall.${data.overall}`));
  $('#sh-at').textContent = t(data.deep ? 'health.checkedDeepAt' : 'health.checkedAt', { when: formatDateTime(data.at) });
  $('#sh-cards').replaceChildren(...[...data.probes].sort((a, b) => Number(needsLook(b)) - Number(needsLook(a))).map(card));
  renderJobs(data.probes.find((p) => p.key === 'jobs'));
}

function readyItem(item) {
  const how = `health.readyHow.${item.code}`;
  return h('li', { class: 'sh-ready__item' },
    h('p', { class: 'sh-ready__text' }, t(`health.ready.${item.code}`, item.data)),
    hasText(how) ? h('p', { class: 'sh-hint' }, t(how, item.data)) : null);
}

function readyGroup(state, items) {
  const list = h('ul', { class: 'sh-ready__list' }, ...items.map(readyItem));
  const title = t(`health.readyGroup.${state}`, { n: items.length });
  if (state === 'fix' || state === 'warn') return h('section', { class: `sh-ready__group sh-ready__group--${state}` }, h('h3', { class: 'sh-card__title' }, title), list);
  return h('details', { class: 'sh-details' }, h('summary', {}, title), list);
}

function renderReadiness(data) {
  const of = (state) => data.items.filter((i) => i.state === state);
  const status = of('fix').length ? 'fail' : of('warn').length ? 'warn' : 'ok';
  const n = of(status === 'fail' ? 'fix' : status).length;
  $('#sh-ready-summary').replaceChildren(statusTag(status), ' ', t(`health.readySummary.${status}`, { n }));
  $('#sh-ready').replaceChildren(...['fix', 'warn', 'confirm', 'ok'].filter((s) => of(s).length).map((s) => readyGroup(s, of(s))));
  $('#sh-ready-panel').hidden = false;
}

async function loadReadiness() {
  try {
    renderReadiness(await api('/admin/health/readiness'));
  } catch (err) {
    $('#sh-ready-panel').hidden = true;
    if (err.status !== 404) say(errorText(err));
  }
}

function svg(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function spark(metric, samples) {
  const points = samples.map((s) => ({ at: s.at, v: s[metric.key] })).filter((p) => typeof p.v === 'number');
  const name = t(`health.trend.${metric.key}`);
  const readout = h('p', { class: 'sh-spark__read' }, points.length ? t('health.trend.latestValue', { value: metricText(metric.unit, points[points.length - 1].v), when: formatDateTime(points[points.length - 1].at) }) : t('health.trend.none'));
  const item = h('li', { class: 'sh-spark' }, h('span', { class: 'sh-spark__name' }, name));
  if (points.length < 2) {
    item.append(readout);
    return item;
  }
  const W = 240;
  const H = 48;
  const t0 = Date.parse(points[0].at);
  const t1 = Date.parse(points[points.length - 1].at) || t0 + 1;
  const lo = Math.min(...points.map((p) => p.v));
  const hi = Math.max(...points.map((p) => p.v));
  const x = (p) => ((Date.parse(p.at) - t0) / Math.max(1, t1 - t0)) * (W - 8) + 4;
  const y = (p) => H - 4 - ((p.v - lo) / Math.max(1e-9, hi - lo)) * (H - 8);
  const box = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'sh-spark__svg', role: 'img', 'aria-label': t('health.trend.aria', { name, lo: metricText(metric.unit, lo), hi: metricText(metric.unit, hi) }), preserveAspectRatio: 'none' });
  box.append(svg('line', { x1: 0, y1: H - 1, x2: W, y2: H - 1, class: 'sh-spark__base' }));
  box.append(svg('polyline', { points: points.map((p) => `${x(p).toFixed(1)},${y(p).toFixed(1)}`).join(' '), class: 'sh-spark__line' }));
  const cross = svg('line', { x1: 0, y1: 0, x2: 0, y2: H, class: 'sh-spark__cross', visibility: 'hidden' });
  const dot = svg('circle', { r: 4, cx: 0, cy: 0, class: 'sh-spark__dot', visibility: 'hidden' });
  box.append(cross, dot);
  const latest = readout.textContent;
  box.addEventListener('pointermove', (event) => {
    const rect = box.getBoundingClientRect();
    const at = ((event.clientX - rect.left) / Math.max(1, rect.width)) * W;
    let best = points[0];
    for (const p of points) if (Math.abs(x(p) - at) < Math.abs(x(best) - at)) best = p;
    cross.setAttribute('x1', x(best));
    cross.setAttribute('x2', x(best));
    dot.setAttribute('cx', x(best));
    dot.setAttribute('cy', y(best));
    cross.setAttribute('visibility', 'visible');
    dot.setAttribute('visibility', 'visible');
    readout.textContent = t('health.trend.valueAt', { value: metricText(metric.unit, best.v), when: formatDateTime(best.at) });
  });
  box.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    readout.textContent = latest;
  });
  item.append(box, readout);
  return item;
}

function renderHistory(samples) {
  $('#sh-sparks').replaceChildren(...METRICS.map((m) => spark(m, samples)));
  $('#sh-trend-table tbody').replaceChildren(...METRICS.map((m) => {
    const vals = samples.map((s) => s[m.key]).filter((v) => typeof v === 'number');
    const cell = (v, label) => h('td', { 'data-label': label }, vals.length ? metricText(m.unit, v) : t('health.noValue'));
    return h('tr', {},
      h('th', { scope: 'row', 'data-label': t('health.trend.metric') }, t(`health.trend.${m.key}`)),
      cell(vals[vals.length - 1], t('health.trend.latest')),
      cell(vals.length ? Math.min(...vals) : null, t('health.trend.lowest')),
      cell(vals.length ? Math.max(...vals) : null, t('health.trend.highest')),
      h('td', { 'data-label': t('health.trend.samples') }, formatNumber(vals.length)));
  }));
}

let historyNear = false;

async function loadHistory() {
  const past = await api('/admin/health/history');
  renderHistory(past.samples || []);
}

async function load() {
  const [now] = await Promise.all([api('/admin/health'), historyNear ? loadHistory() : null]);
  render(now);
}

async function checkNow() {
  const button = $('#sh-check');
  button.setAttribute('aria-busy', 'true');
  try {
    render(await api('/admin/health/check', { method: 'POST', body: {} }));
    await loadReadiness();
    toast(t('health.checked'));
  } catch (err) {
    say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

start(async () => {
  await boot({ page: 'system-health', titleKey: 'health.pageTitle' });
  $('#sh-check').addEventListener('click', () => checkNow());
  $('#sh-reload').addEventListener('click', () => {
    say('');
    load().catch((err) => say(errorText(err)));
    loadReadiness();
  });
  try {
    await load();
  } catch (err) {
    if (err.code !== 'demo_locked') throw err;
    document.querySelectorAll('.sh-page > :not(#sh-message)').forEach((part) => { part.hidden = true; });
    lockedNote($('#sh-message'));
    return;
  }
  loadReadiness();
  $('#sh-sparks').replaceChildren(...skeletons(METRICS.length, 'spark'));
  whenNear($('#sh-sparks'), () => {
    historyNear = true;
    loadHistory().catch((err) => say(errorText(err)));
  });
});
