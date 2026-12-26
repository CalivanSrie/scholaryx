'use strict';

const crypto = require('node:crypto');
const P = require('../permissions');
const { HttpError } = require('../http');
const languages = require('../languages');
const W = require('./words');

const HOUR = 3600e3;
const HOURS = 24;
const LOAD_DAYS = 31;
const SOURCES = ['sso', 'directory', 'mail'];
const ZONE = 'Asia/Bangkok';

const idOf = (by) => (by && typeof by === 'object' ? String(by.id || '') : typeof by === 'string' ? by : '');
const nameOf = (by) => (by && typeof by === 'object' ? String(by.name || '') : '');
const iso = (ms) => new Date(ms).toISOString();
const newId = () => `hold_${crypto.randomBytes(12).toString('base64url')}`;
const cleanReason = (r) => (typeof r === 'string' && /^[a-z_]{1,40}$/.test(r) ? r : 'changed');
const cleanFields = (list) => [...new Set((Array.isArray(list) ? list : []).filter((f) => typeof f === 'string' && /^[\w.]{1,80}$/.test(f)))].slice(0, 40);

function covers(source, user) {
  if (!user || user.active === false) return false;
  if (source === 'sso') return Boolean(user.ssoSubject);
  if (source === 'directory') return Boolean(user.directoryId);
  if (source === 'mail') return Boolean(user.email);
  return false;
}

function applyRow(accounts, sources, row) {
  const map = row.userId ? accounts : row.source ? sources : null;
  if (!map) return;
  const key = row.userId || row.source;
  if (row.kind === 'lift') {
    map.delete(key);
    return;
  }
  const until = Date.parse(row.until);
  if (Number.isFinite(until) && until > (map.get(key) || 0)) map.set(key, until);
}

function summarize(rows) {
  const accounts = new Map();
  const sources = new Map();
  for (const row of rows) applyRow(accounts, sources, row);
  return { accounts, sources };
}

function createProtectedHolds({ db, settings, access, mail = null, demoGuard = null, supportEmail = '', now = Date.now, log = console }) {
  const accounts = new Map();
  const sources = new Map();
  let rows = [];
  const ready = () => Boolean(db) && typeof db.addProtectedHold === 'function' && typeof db.listProtectedHolds === 'function';
  const exempt = (user) => Boolean(demoGuard && user && demoGuard.isProtected(user));

  const apply = (row) => applyRow(accounts, sources, row);

  async function load() {
    if (!ready()) return;
    const before = new Set(rows.map((r) => r.id));
    const saved = await db.listProtectedHolds({ since: iso(now() - LOAD_DAYS * 24 * HOUR) });
    const have = new Set(saved.map((r) => r.id));
    rows = [...saved, ...rows.filter((r) => !before.has(r.id) && !have.has(r.id))];
    accounts.clear();
    sources.clear();
    rows.forEach(apply);
  }

  function heldUntil(user, { personal = false } = {}) {
    if (!user || !user.id || exempt(user)) return 0;
    let end = accounts.get(user.id) || 0;
    if (!personal) for (const [source, until] of sources) if (until > end && covers(source, user)) end = until;
    return end > now() ? end : 0;
  }

  const holdsProtected = (user) => [...P.PROTECTED].some((k) => access.scopesHeld({ ...user, active: true }, k).length > 0);
  const recordsOn = () => typeof access.featureOn !== 'function' || access.featureOn('studentRecords');
  const hasRecord = (user) => recordsOn() && access.is.student({ ...user, active: true });

  async function advisesWithRecords(user) {
    if (!recordsOn() || typeof db.listUsers !== 'function' || !access.is.teacher({ ...user, active: true })) return false;
    const advisees = await db.listUsers({ advisorId: user.id, advisorRecords: user.id, active: true, limit: 5 });
    return advisees.some((u) => u.id !== user.id && u.advisorId === user.id && u.advisorRecords === user.id);
  }

  async function applies(user) {
    if (!user) return false;
    if (holdsProtected(user) || hasRecord(user)) return true;
    if (await advisesWithRecords(user)) return true;
    if (typeof db.getStudentRecord !== 'function') return false;
    return Boolean(await db.getStudentRecord(user.id));
  }

  const when = (ms, lang) => languages.formatDate(iso(ms), { lang, withTime: true, timeZone: ZONE }) || iso(ms);
  const both = (ms) => ({ th: when(ms, 'th'), en: when(ms, 'en') });

  function tellAccount(target, row) {
    if (!mail || typeof mail.letter !== 'function' || !target.email) return;
    const what = W.REASONS[row.reason] || W.REASONS.changed;
    try {
      mail.letter({ id: target.id, lang: target.lang, name: target.name, email: target.email }, W.ACCOUNT_SUBJECT, {
        heading: W.ACCOUNT_SUBJECT,
        body: W.accountBody(target.studentId || ''),
        rows: [
          { th: 'สิ่งที่เปลี่ยน', en: 'What changed', value: what },
          { th: 'เมื่อ', en: 'When', value: both(Date.parse(row.at)) },
          { th: 'โดย', en: 'By', value: row.byName || W.SYSTEM },
          { th: 'พักสิทธิ์ถึง', en: 'Paused until', value: both(Date.parse(row.until)), tone: 'warn' },
        ],
        after: W.accountAfter(supportEmail),
        pool: 'security',
        priority: holdsProtected(target) || access.isWorkingAdmin(target),
      });
    } catch (err) {
      log.warn(`[holds] the notice to the account could not be sent: ${err.message}`);
    }
  }

  function tellAdmin(admin, row, pausing) {
    if (!mail || typeof mail.letter !== 'function' || !admin.email) return;
    const what = W.SOURCES[row.source] || W.SOURCES.mail;
    const off = row.fields.includes('turnedOff');
    try {
      mail.letter(admin, off ? W.SOURCE_OFF_SUBJECT : W.SOURCE_SUBJECT, {
        heading: off ? W.SOURCE_OFF_SUBJECT : W.SOURCE_SUBJECT,
        body: off ? W.sourceOffBody(what) : W.sourceBody(what, pausing),
        rows: [
          { th: 'แหล่งเข้าสู่ระบบ', en: 'Sign-in source', value: what },
          { th: 'ค่าที่เปลี่ยน', en: 'Settings changed', value: row.fields.join(', ') || '–' },
          { th: 'เมื่อ', en: 'When', value: both(Date.parse(row.at)) },
          { th: 'โดย', en: 'By', value: row.byName || W.SYSTEM },
          ...(pausing ? [{ th: 'พักสิทธิ์ถึง', en: 'Paused until', value: both(Date.parse(row.until)), tone: 'warn' }] : []),
        ],
        after: off ? W.SOURCE_OFF_AFTER : W.SOURCE_AFTER,
        pool: 'security',
        priority: true,
      });
    } catch (err) {
      log.warn(`[holds] the notice to an admin could not be sent: ${err.message}`);
    }
  }

  async function hold(userId, { reason = 'changed', by = null, before = null } = {}) {
    if (!ready()) return null;
    const target = before && before.id === userId ? before : userId ? await db.findUserById(userId) : null;
    if (!target || exempt(target)) return null;
    const at = now();
    const until = Math.max(accounts.get(target.id) || 0, at + HOURS * HOUR);
    const row = await db.addProtectedHold({
      id: newId(), kind: 'hold', userId: target.id, source: null, reason: cleanReason(reason), at: iso(at), until: iso(until), by: idOf(by), byName: nameOf(by), fields: [],
    });
    rows.push(row);
    apply(row);
    settings.audit({ action: 'protected_hold', name: `${target.studentId || target.id}: ${row.reason} until ${row.until}`, by: idOf(by) || 'system', byName: nameOf(by) });
    let told = false;
    try {
      told = await applies(target);
    } catch (err) {
      log.warn(`[holds] could not tell whether the account holds protected data: ${err.message}`);
    }
    if (told) tellAccount(target, row);
    return { until: row.until, told };
  }

  async function anyoneProtected(first) {
    for (const role of access.roles()) {
      if (![...access.rolePermissions(role.id)].some((k) => P.PROTECTED.has(k))) continue;
      if (typeof db.listUsers === 'function' && (await db.listUsers({ roleId: role.id, active: true, limit: 1 })).length) return true;
    }
    if (!first && recordsOn() && typeof db.listUsers === 'function' && (await db.listUsers({ roleId: 'student', active: true, limit: 1 })).length) return true;
    return typeof db.listStudentRecords === 'function' && (await db.listStudentRecords({ limit: 1 })).length > 0;
  }

  async function admins() {
    if (typeof db.listUsers !== 'function') return [];
    return (await db.listUsers({ roleId: 'admin', active: true, limit: 1000 })).filter((u) => access.isWorkingAdmin(u));
  }

  async function holdSource(source, { by = null, fields = [] } = {}) {
    if (!ready() || !SOURCES.includes(source)) return null;
    const off = cleanFields(fields).includes('turnedOff');
    const pausing = !off && (await anyoneProtected(cleanFields(fields).includes('turnedOn')));
    const at = now();
    const until = pausing ? Math.max(sources.get(source) || 0, at + HOURS * HOUR) : at;
    const row = await db.addProtectedHold({
      id: newId(), kind: 'hold', userId: null, source, reason: `source_${source}`, at: iso(at), until: iso(until), by: idOf(by), byName: nameOf(by), fields: cleanFields(fields),
    });
    rows.push(row);
    apply(row);
    settings.audit({
      action: pausing ? 'protected_source_hold' : 'protected_source_changed',
      name: `${source}: ${row.fields.join(', ')}${pausing ? ` until ${row.until}` : ''}`,
      by: idOf(by) || 'system',
      byName: nameOf(by),
    });
    for (const admin of await admins().catch(() => [])) tellAdmin(admin, row, pausing);
    return { until: pausing ? row.until : null };
  }

  function noticesFor(user, sinceMs) {
    if (!user) return [];
    const out = [];
    const admin = access.isWorkingAdmin(user);
    const affected = holdsProtected(user) || hasRecord(user);
    for (const r of rows) {
      if (r.kind !== 'hold' || Date.parse(r.at) < sinceMs) continue;
      const base = { at: r.at, who: r.byName || '', until: r.until };
      if (r.userId === user.id) out.push({ ...base, kind: 'hold', reason: r.reason, href: '/profile' });
      else if (r.source && admin) out.push({ ...base, kind: 'hold_source', source: r.source, paused: r.until > r.at, href: '/console' });
      else if (r.source && affected && r.until > r.at && covers(r.source, user) && !exempt(user)) out.push({ ...base, kind: 'hold_source_paused', source: r.source, href: '/profile' });
    }
    return out;
  }

  function viewFor(user) {
    const until = heldUntil(user);
    return until ? { until: iso(until), contact: supportEmail || '' } : null;
  }

  return { ready, load, hold, holdSource, heldUntil, noticesFor, viewFor, applies, HOURS };
}

function assertOwnOpen(access, user) {
  const until = access && typeof access.heldUntil === 'function' ? access.heldUntil(user) : 0;
  if (!until) return;
  const err = new HttpError(403, 'protected_hold');
  err.detail = iso(until);
  throw err;
}

async function holdBefore(ctx, target, { reason, by }) {
  if (!ctx || !ctx.protectedHolds || !target) return null;
  return ctx.protectedHolds.hold(target.id, { reason, by, before: target });
}

async function holdSourceBefore(ctx, source, { by, fields }) {
  if (!ctx || !ctx.protectedHolds || !fields.length) return null;
  return ctx.protectedHolds.holdSource(source, { by, fields });
}

function changedKeys(before, after, keys) {
  const pick = (o, k) => JSON.stringify(o && o[k] !== undefined ? o[k] : null);
  return keys.filter((k) => pick(before, k) !== pick(after, k));
}

module.exports = { createProtectedHolds, summarize, newId, LOAD_DAYS, assertOwnOpen, holdBefore, holdSourceBefore, changedKeys, covers, SOURCES, HOURS };
