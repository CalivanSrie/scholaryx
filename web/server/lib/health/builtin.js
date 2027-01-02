'use strict';

const { useProbe } = require('./probes');
const { processesSeen } = require('../processes');

const MB = 1024 * 1024;
const DISK_WARN = 15;
const DISK_FAIL = 5;
const DB_WARN_MS = 200;
const MAIL_WARN = 50;
const LOOP_WARN_MS = 500;
const FAIL_STREAK = 3;
const OVERDUE_TIMES = 3;
const DEEP_MS = 2500;
const DB_TIMEOUT_MS = 2000;
const VOLUME_MS = 1500;
const LATE = Symbol('late');
const NODE_MAJOR = process.versions.node.split('.')[0];

const pct = (free, total) => (total > 0 ? Math.round((free / total) * 1000) / 10 : null);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

function within(fn, ms) {
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  return Promise.race([Promise.resolve().then(fn), late]).finally(() => clearTimeout(timer));
}

async function volume(svc, { label, dir }) {
  try {
    const st = await within(() => svc.statfs(dir), VOLUME_MS);
    if (st === LATE) return { row: { label, freeBytes: null, totalBytes: null, freePercent: null, status: 'unknown' }, code: `disk_timeout_${label}` };
    const size = Number(st.bsize) || 0;
    const free = Number(st.bavail) * size;
    const total = Number(st.blocks) * size;
    const freePercent = pct(free, total);
    const status = freePercent === null ? 'unknown' : freePercent < DISK_FAIL ? 'fail' : freePercent < DISK_WARN ? 'warn' : 'ok';
    return { row: { label, freeBytes: free, totalBytes: total, freePercent, status }, code: status === 'fail' || status === 'warn' ? `disk_low_${label}` : null };
  } catch {
    return { row: { label, freeBytes: null, totalBytes: null, freePercent: null, status: 'unknown' }, code: `disk_unreadable_${label}` };
  }
}

async function disk(svc) {
  const read = await Promise.all(svc.dirs().map((v) => volume(svc, v)));
  const volumes = read.map((r) => r.row);
  const detail = read.map((r) => r.code).filter(Boolean);
  const known = volumes.filter((v) => v.freePercent !== null);
  const minPercent = known.length ? Math.min(...known.map((v) => v.freePercent)) : null;
  const status = minPercent === null ? 'unknown' : minPercent < DISK_FAIL ? 'fail' : minPercent < DISK_WARN ? 'warn' : 'ok';
  return { status, value: { volumes, minPercent }, detail };
}

async function database(svc) {
  const { db } = svc;
  const value = { adapter: typeof db.name === 'string' && /^[a-z0-9_-]{1,20}$/.test(db.name) ? db.name : 'custom', ms: null, sizeBytes: null, pool: null };
  if (typeof db.ping !== 'function') return { status: 'unknown', value, detail: ['ping_missing'] };
  const started = svc.clock();
  let answer;
  try {
    answer = await within(() => db.ping(), DB_TIMEOUT_MS);
  } catch {
    return { status: 'fail', value, detail: ['database_error'] };
  }
  if (answer === LATE) return { status: 'fail', value, detail: ['database_timeout'] };
  value.ms = Math.max(0, svc.clock() - started);
  const pool = answer && answer.pool;
  if (pool && typeof pool === 'object') value.pool = { total: Number(pool.total) || 0, idle: Number(pool.idle) || 0, waiting: Number(pool.waiting) || 0 };
  if (typeof db.storageSize === 'function') {
    try {
      const n = await within(() => db.storageSize(), DB_TIMEOUT_MS);
      value.sizeBytes = n !== LATE && n !== null && Number.isFinite(Number(n)) ? Number(n) : null;
    } catch {
      value.sizeBytes = null;
    }
  }
  const upgradeFailed = (d) => Boolean(d) && typeof d.schemaState === 'function' && (d.schemaState() || {}).ok === false;
  const failed = [upgradeFailed(db) && 'schema_upgrade_failed', upgradeFailed(svc.admissionsDb) && 'admissions_schema_upgrade_failed'].filter(Boolean);
  const detail = [...failed, ...(value.ms > DB_WARN_MS ? ['database_slow'] : [])];
  return { status: failed.length ? 'fail' : detail.length ? 'warn' : 'ok', value, detail };
}

async function mail(svc) {
  const m = svc.mail;
  const enabled = Boolean(m && typeof m.enabled === 'function' && m.enabled());
  if (!enabled) return { status: 'unknown', value: { enabled: false, waiting: null, held: null, sentThisHour: null }, detail: ['mail_off'] };
  const waiting = typeof m.waiting === 'function' ? Number(m.waiting()) || 0 : null;
  const held = typeof m.held === 'function' ? Number(m.held()) || 0 : null;
  const sentThisHour = typeof m.sentThisHour === 'function' ? Number(m.sentThisHour()) || 0 : null;
  const detail = [];
  if (waiting !== null && waiting > MAIL_WARN) detail.push('mail_queue_long');
  if (held) detail.push('mail_held');
  return { status: detail.length ? 'warn' : 'ok', value: { enabled, waiting, held, sentThisHour }, detail };
}

function jobRow(svc, j) {
  const now = svc.clock();
  const last = Date.parse(j.lastRunAt || '');
  const every = (Number(j.minutes) || 0) * 60e3;
  const since = Number.isFinite(last) ? now - last : now - svc.startedAt;
  const overdue = Boolean(j.on) && !j.running && every > 0 && since > OVERDUE_TIMES * every;
  const failStreak = Number(j.failStreak) || 0;
  const status = !j.on ? 'unknown' : failStreak >= FAIL_STREAK ? 'fail' : j.lastOk === false || overdue ? 'warn' : 'ok';
  return {
    name: j.name, minutes: Number(j.minutes) || 0, on: Boolean(j.on), running: Boolean(j.running), lastRunAt: Number.isFinite(last) ? iso(last) : null,
    lastOk: j.lastOk === undefined ? null : j.lastOk, durationMs: Number(j.durationMs) || 0, nextRunAt: j.nextRunAt || null, failStreak, overdue, status,
  };
}

async function jobs(svc) {
  const all = svc.jobs();
  if (!all) return { status: 'unknown', value: { jobs: [] }, detail: ['jobs_missing'] };
  const rows = all.status().filter((j) => j && j.on).map((j) => jobRow(svc, j)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const detail = [];
  if (rows.some((r) => r.failStreak >= FAIL_STREAK)) detail.push('job_failing');
  if (rows.some((r) => r.on && r.lastOk === false)) detail.push('job_failed');
  if (rows.some((r) => r.overdue)) detail.push('job_overdue');
  const status = rows.some((r) => r.status === 'fail') ? 'fail' : rows.some((r) => r.status === 'warn') ? 'warn' : 'ok';
  return { status, value: { jobs: rows, failing: rows.filter((r) => r.on && r.lastOk === false).length }, detail };
}

async function connections(svc, opts = {}) {
  const sso = svc.sso();
  const value = {
    ssoConfigured: sso.ready, lastSsoSignInAt: null, dirSync: null, translatorKey: svc.translatorKey(), mailHost: Boolean(svc.smtpTarget()), checked: false, smtp: null, ssoIssuer: null,
  };
  const detail = [];
  if (sso.ready && svc.featureOn('signInStats') && typeof svc.db.healthLastSignIn === 'function') {
    try {
      value.lastSsoSignInAt = (await svc.db.healthLastSignIn({ method: 'sso' })) || null;
    } catch {
      value.lastSsoSignInAt = null;
    }
  }
  const all = svc.jobs();
  const sync = all && svc.featureOn('dirSync') ? all.status().find((j) => j.name === 'dirsync.run') : null;
  if (sync) {
    value.dirSync = { lastRunAt: sync.lastRunAt || null, lastOk: sync.lastOk === undefined ? null : sync.lastOk };
    if (sync.lastOk === false) detail.push('dirsync_failed');
  }
  let status = detail.length ? 'warn' : 'ok';
  const virusScan = await svc.virusScan();
  if (virusScan) {
    value.virusScan = virusScan;
    if (virusScan !== 'virus_scan_ok') {
      detail.push(virusScan);
      status = 'fail';
    }
  }
  if (opts.deep) {
    value.checked = true;
    const target = svc.smtpTarget();
    const [smtp, issuer] = await Promise.all([
      target ? svc.connectSmtp(target, DEEP_MS) : null,
      sso.ready && sso.issuer ? svc.fetchDiscovery(sso.issuer, DEEP_MS) : null,
    ]);
    value.smtp = smtp;
    value.ssoIssuer = issuer;
    if (smtp && smtp !== 'smtp_ok') detail.push(smtp);
    if (issuer && issuer !== 'sso_ok') detail.push(issuer);
    if ((smtp && smtp !== 'smtp_ok') || (issuer && issuer !== 'sso_ok')) status = 'fail';
  }
  return { status, value, detail };
}

async function runtime(svc) {
  const mem = process.memoryUsage();
  const loopP99Ms = svc.loopP99();
  const value = {
    uptimeSeconds: Math.round(process.uptime()), node: svc.siteMode() === 'demo' ? null : NODE_MAJOR, app: svc.appVersion(), rssMb: Math.round((mem.rss / MB) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / MB) * 10) / 10, heapTotalMb: Math.round((mem.heapTotal / MB) * 10) / 10, loopP99Ms, load: svc.loadavg().map((n) => Math.round(n * 100) / 100),
  };
  const detail = loopP99Ms !== null && loopP99Ms > LOOP_WARN_MS ? ['event_loop_slow'] : [];
  const processes = await processesSeen(svc.db).catch(() => null);
  if (processes > 1) {
    value.processes = processes;
    detail.push('several_processes');
  }
  return { status: detail.length ? 'warn' : 'ok', value, detail };
}

async function security(svc) {
  const audit = svc.audit();
  const chain = audit ? audit.chain : null;
  const keys = { files: svc.hasKey('files'), twoFactor: svc.hasKey('twoFactor'), records: svc.hasKey('records') };
  const value = {
    auditIntact: chain ? Boolean(chain.ok) : null, auditLines: chain ? Number(chain.lines) || 0 : null, auditCheckedAt: audit ? audit.at : null, keys,
    siteHttps: svc.siteHttps(), trustProxy: svc.trustProxy(), siteMode: svc.siteMode(),
  };
  const detail = [];
  if (chain && !chain.ok) detail.push('audit_chain_broken');
  if (audit && !chain) detail.push('audit_unreadable');
  if (!keys.files) detail.push('files_key_missing');
  if (!keys.twoFactor) detail.push('two_factor_key_missing');
  if (!keys.records && svc.featureOn('studentRecords')) detail.push('records_key_missing');
  if (!value.siteHttps) detail.push('site_not_https');
  const { traffic } = svc.host();
  const visits = typeof traffic === 'function' ? traffic() : null;
  if (visits && visits.failing) detail.push('traffic_not_written');
  const status = chain && !chain.ok ? 'fail' : detail.length ? 'warn' : audit ? 'ok' : 'unknown';
  if (!audit) detail.push('audit_pending');
  return { status, value, detail };
}

function registerBuiltIn() {
  const n = (en, th) => ({ en, th });
  useProbe({ key: 'disk', order: 10, name: n('Disk space', 'พื้นที่ดิสก์'), run: disk });
  useProbe({ key: 'database', order: 20, name: n('Database', 'ฐานข้อมูล'), run: database });
  useProbe({ key: 'mail', order: 30, name: n('Mail queue', 'คิวอีเมล'), run: mail });
  useProbe({ key: 'jobs', order: 40, name: n('Scheduled jobs', 'งานตามเวลา'), run: jobs });
  useProbe({ key: 'connections', order: 50, name: n('Connections', 'การเชื่อมต่อ'), run: connections });
  useProbe({ key: 'runtime', order: 60, name: n('Server', 'เซิร์ฟเวอร์'), run: runtime });
  useProbe({ key: 'security', order: 70, name: n('Security', 'ความปลอดภัย'), run: security });
}

module.exports = { registerBuiltIn, DISK_WARN, DISK_FAIL, DB_WARN_MS, DB_TIMEOUT_MS, VOLUME_MS, MAIL_WARN, FAIL_STREAK, OVERDUE_TIMES, NODE_MAJOR };
