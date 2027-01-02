'use strict';

const AR = require('../academics/rules');
const ER = require('../evaluation/rules');
const { createBase } = require('../exams/common');
const R = require('./rules');
const S = require('./settings');
const { createRights } = require('./rights');
const { createFileArea } = require('./files');

const DB_METHODS = ['addIssue', 'getIssue', 'getIssueByRef', 'listIssues', 'countIssues', 'saveIssue', 'listIssueEvents', 'issueCounts', 'closeResolvedIssues', 'issuePhotoUse', 'appendIssueEvents'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const NAME_PAGE = 500;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const CONTROL_LONG = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

function createIssues({ db, settings, access, features = null, uploads = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'issues', tag: 'issues' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.on = () => supported(db) && baseOn();
  const baseText = svc.text;
  const baseLongText = svc.longText;
  svc.text = (v, max) => baseText(typeof v === 'string' ? v.replace(CONTROL, ' ') : v, max);
  svc.longText = (v, max) => baseLongText(typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(CONTROL_LONG, ' ') : v, max);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => ER.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  svc.uploads = uploads;
  svc.files = uploads && uploads.dir ? createFileArea(uploads.dir) : null;
  svc.org = () => ({ tree: access.tree(), rootId: access.tree().rootId });
  svc.config = () => S.fallback((settings.get() || {}).issues, svc.org());
  svc.readSettings = (given) => {
    try {
      return S.readSettings(given, svc.org());
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.saveConfig = (next) => settings.saveOverrides({ ...settings.getOverrides(), issues: next, issuesSetup: { handled: true } });
  svc.categoryOf = (key) => svc.config().categories.find((c) => c.key === key) || null;
  svc.slaOf = (key) => (svc.categoryOf(key) || { slaHours: R.SLA_DEFAULT }).slaHours;
  svc.instantOf = (date, end = false) => {
    if (!AR.validDate(date)) return null;
    return ER.midnightIn(end ? ER.addDays(date, 1) : date, svc.timezone());
  };
  svc.issueOf = async (id) => (typeof id === 'string' && R.ISSUE_ID.test(id) ? db.getIssue(id) : null);
  svc.versionOf = (body) => {
    const v = body && typeof body === 'object' ? body.version : undefined;
    if (!Number.isInteger(v) || v < 1) throw svc.invalid({ version: 'invalid' });
    return v;
  };
  svc.plain = (body, allowed) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_setting';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.names = async (ids) => {
    const out = new Map();
    const list = [...new Set(ids.filter((x) => typeof x === 'string' && x))];
    for (let i = 0; i < list.length; i += NAME_PAGE) {
      for (const u of await db.listUsers({ ids: list.slice(i, i + NAME_PAGE), limit: NAME_PAGE })) out.set(u.id, u);
    }
    return out;
  };
  svc.save = async (issue, expected, events) => {
    try {
      return await db.saveIssue(issue, { expectedVersion: expected, events });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'issue_changed');
      throw err;
    }
  };
  svc.touch = async (id, make) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const cur = await svc.issueOf(id);
      if (!cur) throw svc.fail(404, 'not_found');
      const { next, events, quiet = false } = make(cur);
      try {
        if (quiet) return await db.appendIssueEvents(cur.id, { expectedVersion: cur.version, events });
        return await db.saveIssue(next, { expectedVersion: cur.version, events });
      } catch (err) {
        if (!svc.conflict(err) || attempt === 2) throw svc.conflict(err) ? svc.fail(409, 'issue_changed') : err;
      }
    }
    return null;
  };
  svc.rangeOf = (query) => {
    const from = svc.get(query, 'from');
    const to = svc.get(query, 'to');
    const fields = {};
    const a = from ? svc.instantOf(from) : null;
    const b = to ? svc.instantOf(to, true) : null;
    if (from && !a) fields.from = 'invalid';
    if (to && !b) fields.to = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { from: a || undefined, to: b || undefined };
  };

  require('./photos')(svc);
  require('./reports')(svc);
  require('./reporter')(svc);
  require('./office')(svc);
  require('./notices')(svc);

  svc.session = async (user) => ({
    report: svc.rights.active(user), handling: svc.rights.handlesAny(user), office: svc.rights.managesAny(user), root: svc.rights.managesRoot(user),
  });

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createIssues({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, uploads: ctx.uploads }));
  return made.get(ctx.db);
}

module.exports = { createIssues, forCtx, supported, DB_METHODS };
