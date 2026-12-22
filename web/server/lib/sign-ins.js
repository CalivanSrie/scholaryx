'use strict';

const { clientIp } = require('./security');
const { deviceLabel } = require('./device');

const RETENTION_DAYS = 180;
const COALESCE_MS = { too_many_attempts: 15 * 60000, default: 60000 };
const FAILED_PER_DAY = 50;
const MEMORY_MAX = 20000;
const METHODS = new Set(['password', 'passkey', 'sso', 'two_step']);

function createSignIns({ db, features, config, demo = false }) {
  const trustProxy = () => Boolean(((config && config.app && config.app.server) || {}).trustProxy);
  const usable = () => typeof db.addSignIn === 'function' && features.on('signInStats');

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

  function record(req, user, { ok, method, reason = '' }, now = Date.now()) {
    if (!user || !user.id || !usable() || !METHODS.has(method)) return;
    const row = {
      userId: user.id,
      ok: Boolean(ok),
      method,
      reason: ok ? '' : String(reason || 'failed').replace(/[^a-z_]/g, '').slice(0, 40) || 'failed',
      ip: req && !demo ? String(clientIp(req, trustProxy())).slice(0, 64) : '',
      device: req && !demo ? deviceLabel(req.headers && req.headers['user-agent']) : '',
    };
    if (!row.ok && !allowFailure(user.id, row.ip, row.reason, now)) return;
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
