'use strict';

const { clientIp } = require('./security');
const { deviceLabel } = require('./device');
const { createGuessLimiter, isShared } = require('./attempts');

const RETENTION_DAYS = 180;
const COALESCE_MS = { too_many_attempts: 15 * 60000, default: 60000 };
const FAILED_PER_DAY = 50;
const MEMORY_MAX = 20000;
const METHODS = new Set(['password', 'passkey', 'sso', 'two_step']);

const DAY_MS = 86400000;
const DAY_MINUTES = 24 * 60;
const MANY_FAILURES = 5;
const UNUSED_DAYS = 175;
const NOT_A_GUESS = new Set(['account_disabled', 'account_conflict', 'demo_password', 'temporary_password_expired', 'not_confirmed']);

function createSignIns({ db, features, config, demo = false, mail = null }) {
  const trustProxy = () => Boolean(((config && config.app && config.app.server) || {}).trustProxy);
  const usable = () => typeof db.addSignIn === 'function' && features.on('signInStats');

  const failures = new Map();
  const toldOn = new Map();
  const isoOf = (ms) => new Date(ms).toISOString();

  function makeRoom(map) {
    if (map.size >= MEMORY_MAX) map.delete(map.keys().next().value);
  }

  const triesOfAll = createGuessLimiter(db, 'sign-in-watch', { max: MANY_FAILURES, windowMinutes: DAY_MINUTES, memory: null });
  const toldByAll = createGuessLimiter(db, 'sign-in-told', { max: 1, windowMinutes: DAY_MINUTES, memory: null });

  async function countFailure(user, reason, now) {
    if (NOT_A_GUESS.has(reason)) return;
    if (isShared(db)) {
      await triesOfAll.take(user.id);
      return;
    }
    const before = failures.get(user.id);
    failures.delete(user.id);
    makeRoom(failures);
    failures.set(user.id, { n: before && now - before.at < DAY_MS ? before.n + 1 : 1, at: now });
  }

  async function failuresBefore(user, now) {
    if (isShared(db)) {
      const many = await triesOfAll.isBlocked(user.id);
      await triesOfAll.reset(user.id);
      return many ? MANY_FAILURES : 0;
    }
    const tries = failures.get(user.id);
    failures.delete(user.id);
    return tries && now - tries.at < DAY_MS ? tries.n : 0;
  }

  async function firstToday(key, now) {
    if (isShared(db)) return (await toldByAll.take(key)) === 0;
    if (now - (toldOn.get(key) ?? -Infinity) < DAY_MS) return false;
    toldOn.delete(key);
    makeRoom(toldOn);
    toldOn.set(key, now);
    return true;
  }

  async function tell(user, kind, details, now) {
    if (await firstToday(`${user.id}|${kind}`, now)) mail.unusualSignIn(user, kind, details);
  }

  async function longUnused(user, now) {
    if (!usable() || typeof db.listSignIns !== 'function' || typeof db.countSignInsBefore !== 'function') return false;
    const since = isoOf(now - UNUSED_DAYS * DAY_MS);
    if (!(Date.parse(user.createdAt || '') < Date.parse(since))) return false;
    if ((await db.listSignIns(user.id, { from: since, to: isoOf(now), ok: true, limit: 1 })).length) return false;
    return (await db.countSignInsBefore({ before: since })) > 0;
  }

  async function watch(user, { ok, reason, ended }, now) {
    if (demo || !mail || typeof mail.unusualSignIn !== 'function') return;
    if (!ok) {
      await countFailure(user, reason, now);
      if (ended) await tell(user, 'second_step', {}, now);
      return;
    }
    const unused = longUnused(user, now);
    unused.catch(() => {});
    const count = await failuresBefore(user, now);
    if (count >= MANY_FAILURES) await tell(user, 'after_failures', { count }, now);
    else if (await unused) await tell(user, 'long_unused', {}, now);
  }

  const seen = new Map();
  const perDay = new Map();

  function allowFailure(userId, ip, reason, now) {
    const day = new Date(now).toISOString().slice(0, 10);
    const dayKey = userId + '|' + day;
    const key = userId + '|' + ip + '|' + reason;
    if (seen.size > MEMORY_MAX) {
      for (const [k, t] of seen) if (now - t > COALESCE_MS.too_many_attempts) seen.delete(k);
      if (seen.size > MEMORY_MAX) seen.clear();
    }
    if (perDay.size > MEMORY_MAX) {
      for (const k of perDay.keys()) if (!k.endsWith('|' + day)) perDay.delete(k);
      if (perDay.size > MEMORY_MAX) perDay.clear();
    }
    const last = seen.get(key);
    if (last !== undefined && now - last < (COALESCE_MS[reason] || COALESCE_MS.default)) return false;
    const count = perDay.get(dayKey) || 0;
    if (count >= FAILED_PER_DAY) return false;
    seen.set(key, now);
    perDay.set(dayKey, count + 1);
    return true;
  }

  function record(req, user, { ok, method, reason = '', ended = false }, now = Date.now()) {
    if (!user || !user.id || !METHODS.has(method)) return;
    watch(user, { ok, reason, ended }, now).catch((err) => console.warn(`[sign-ins] could not look for unusual sign-ins: ${err.message}`));
    const row = {
      userId: user.id,
      ok: Boolean(ok),
      method,
      reason: ok ? '' : String(reason || 'failed').replace(/[^a-z_]/g, '').slice(0, 40) || 'failed',
      ip: req && !demo ? String(clientIp(req, trustProxy())).slice(0, 64) : '',
      device: req && !demo ? deviceLabel(req.headers && req.headers['user-agent']) : '',
    };
    if (!row.ok && !allowFailure(user.id, row.ip, row.reason, now)) return;
    if (!usable()) {
      console.log(`[sign-in] ${row.ok ? 'let in' : `refused (${row.reason})`}: account ${row.userId} by ${method}${row.ip ? ` from ${row.ip}` : ''}`);
      return;
    }
    db.addSignIn(row).catch((err) => console.warn(`[sign-ins] not recorded: ${err.message}`));
  }

  let keepFixed = async () => true;
  function useRetention(fn) {
    if (typeof fn === 'function') keepFixed = fn;
  }

  async function prune(days = null, now = Date.now()) {
    if (typeof db.deleteSignInsBefore !== 'function') return { removed: 0 };
    if (days === null && !(await keepFixed())) return { removed: 0, skipped: 'retention' };
    const keep = days === null ? RETENTION_DAYS : days;
    if (!Number.isInteger(keep) || keep < 1) return { removed: 0 };
    return { removed: await db.deleteSignInsBefore(new Date(now - keep * 86400000).toISOString()) };
  }

  function dayStart(zone, now = Date.now()) {
    let name = 'Asia/Bangkok';
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone }).format(0);
      if (zone) name = zone;
    } catch {}
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: name, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    const offset = local - Math.floor(now / 1000) * 1000;
    return new Date(Date.UTC(get('year'), get('month') - 1, get('day')) - offset).toISOString();
  }

  return { record, prune, dayStart, useRetention };
}

module.exports = { createSignIns, RETENTION_DAYS };
