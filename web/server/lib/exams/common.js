'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const AR = require('../academics/rules');

const PAGE_MAX = 200;
const ID = /^[A-Za-z0-9_|.:-]{1,80}$/;
const DAY = 864e5;

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const minutes = (t) => (typeof t === 'string' && /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 0);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

function createBase({ db, settings, access, features, engine = () => null, mail = null, log = console, feature, tag }) {
  const base = {};
  base.fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) {
      err.detail = JSON.stringify(extra);
      Object.assign(err, { extra });
    }
    return err;
  };
  base.invalid = (fields) => {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    return err;
  };
  base.text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '');
  base.longText = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/\r\n?/g, '\n').trim()).slice(0, max).join('') : '');
  base.conflict = (err) => Boolean(err) && err.code === 'SCX_CONFLICT';
  base.nowIso = () => new Date().toISOString();
  base.today = () => AR.today(AR.settingsOf(settings).timezone);
  base.on = () => !features || typeof features.on !== 'function' || features.on(feature);
  base.held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  base.can = (user, right, target) => Boolean(user) && user.active !== false && !base.held(user) && access.can(user, right, target);
  base.isStudent = (user) => Boolean(user) && access.is.student(user);
  base.audit = (entry, by = null) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });
  base.flow = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  base.requireEngine = () => {
    const e = base.flow();
    if (!e) throw base.fail(409, 'approval_unavailable');
    return e;
  };
  base.get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  base.pageOf = (query) => ({
    limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(base.get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.floor(Number(base.get(query, 'offset')) || 0)),
  });
  base.termOf = (query, required = false) => {
    const t = base.get(query, 'termId');
    if (!t && !required) return '';
    if (!AR.TERM_ID.test(t)) throw base.invalid({ termId: 'invalid' });
    return t;
  };
  base.idOf = (v) => (typeof v === 'string' && ID.test(v) ? v : null);
  base.scopeOf = (user, rights) => {
    const sets = rights.filter((k) => base.can(user, k)).map((k) => access.scopeUnits(user, k));
    if (!sets.length) return [];
    if (sets.some((s) => s === null)) return null;
    const tree = access.tree();
    const out = new Set();
    for (const s of sets.flat()) for (const id of tree.descendants(s)) out.add(id);
    return [...out];
  };
  base.unitScope = (user, rights, unitId = '') => {
    const scope = base.scopeOf(user, rights);
    if (!unitId) return scope;
    const tree = access.tree();
    if (!tree.byId.has(unitId)) throw base.fail(404, 'not_found');
    if (scope !== null && !scope.includes(unitId)) throw base.fail(404, 'not_found');
    return [...tree.descendants(unitId)];
  };
  base.namesOf = async (ids) => {
    const out = new Map();
    const list = [...new Set(ids.filter(Boolean))];
    if (typeof db.listUsers === 'function' && list.length) {
      for (let i = 0; i < list.length; i += 500) for (const u of await db.listUsers({ ids: list.slice(i, i + 500), limit: 500 })) out.set(u.id, u);
    }
    for (const id of list) if (!out.has(id)) out.set(id, await db.findUserById(id));
    return out;
  };
  base.person = (u) => (u ? { id: u.id, name: u.name || '', studentId: u.studentId || '' } : null);
  base.termById = async (termId) => (typeof db.listTerms === 'function' ? (await db.listTerms()).find((t) => t.id === termId) || null : null);
  base.send = (person, subject, letter) => {
    if (!mail || typeof mail.letter !== 'function' || !person || person.active === false) return;
    try {
      mail.letter(person, subject, letter);
    } catch (err) {
      log.warn(`[${tag}] could not send a mail: ${err.message}`);
    }
  };
  base.settingsOf = (key, defaults, read) => {
    const saved = settings && typeof settings.get === 'function' ? (settings.get() || {})[key] : null;
    if (!isPlain(saved)) return { ...defaults };
    try {
      return read(saved);
    } catch {
      return { ...defaults };
    }
  };
  base.saveSettings = (key, value) => settings.saveOverrides({ ...settings.getOverrides(), [key]: value });
  base.lastNote = (c, action) => {
    const h = [...(c.history || [])].reverse().find((x) => x && x.action === action);
    return h ? String(h.note || '') : '';
  };
  return base;
}

function readIntSettings(given, defaults, limits, fail) {
  if (!isPlain(given)) throw fail({ settings: 'invalid' });
  const out = { ...defaults };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in defaults)) fields[k] = 'unknown_setting';
  for (const [k, [min, max]] of Object.entries(limits)) {
    if (given[k] === undefined) continue;
    if (!Number.isInteger(given[k]) || given[k] < min || given[k] > max) fields[k] = 'invalid';
    else out[k] = given[k];
  }
  if (Object.keys(fields).length) throw fail(fields);
  return out;
}

module.exports = { createBase, sha, canonical, minutes, addDays, daysBetween, isPlain, readIntSettings, PAGE_MAX, DAY };
