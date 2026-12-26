'use strict';

const { HttpError } = require('../http');
const AR = require('../academics/rules');
const BR = require('../bookings/rules');

const PAGE_MAX = 200;
const EXPORT_MAX = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_|.:@-]{1,80}$/;
const ROLE_CACHE_MS = 5 * 60 * 1000;

const fail = (status, code) => new HttpError(status, code);
const invalid = (fields) => {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
};
const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
const validDay = (d) => {
  const t = typeof d === 'string' && DAY.test(d) && d >= '1900-01-01' ? Date.parse(`${d}T00:00:00Z`) : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};

module.exports = function views(svc) {
  const { db, access } = svc;

  svc.timezone = () => AR.settingsOf(svc.settings).timezone || 'Asia/Bangkok';
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.dayBounds = (day) => ({ from: BR.instantOf(day, '00:00', svc.timezone()), to: BR.instantOf(BR.addDays(day, 1), '00:00', svc.timezone()) });

  svc.pageOf = (query, max = PAGE_MAX) => ({
    limit: Math.max(1, Math.min(max, Math.floor(Number(get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.floor(Number(get(query, 'offset')) || 0)),
  });

  svc.rangeOf = (query) => {
    const from = get(query, 'from');
    const to = get(query, 'to');
    const fields = {};
    if (from && !validDay(from)) fields.from = 'invalid';
    if (to && !validDay(to)) fields.to = 'invalid';
    if (!Object.keys(fields).length && from && to && to < from) fields.to = 'before_from';
    if (Object.keys(fields).length) throw invalid(fields);
    return { ...(from ? { from: svc.dayBounds(from).from } : {}), ...(to ? { to: svc.dayBounds(to).to } : {}) };
  };

  svc.sourcesOn = () => ['access', ...(svc.featureOn('grades') ? ['grades'] : []), ...(svc.featureOn('studentRecords') ? ['records'] : [])];
  svc.kindsOn = () => svc.kinds.kinds().filter((k) => svc.featureOn(k.feature)).map((k) => k.what);

  let roles = { until: 0, byId: new Map() };
  svc.roleNames = async () => {
    if (roles.until > svc.clock()) return roles.byId;
    const list = typeof db.listRoles === 'function' ? await db.listRoles() : [];
    roles = { until: svc.clock() + ROLE_CACHE_MS, byId: new Map(list.map((r) => [r.id, r.name || {}])) };
    return roles.byId;
  };
  svc.roleOf = (u, names) => {
    if (!u) return null;
    const ids = typeof access.roleIdsOf === 'function' ? access.roleIdsOf(u) : [];
    const id = ids.find((x) => x !== 'student') || ids[0] || u.role || '';
    const name = names.get(id);
    if (!name) return null;
    const en = String(name.en || name.th || id);
    const th = String(name.th || name.en || id);
    return { en, th };
  };

  svc.usersOf = async (ids) => {
    const list = [...new Set(ids.filter((x) => typeof x === 'string' && x))];
    const out = new Map();
    for (let i = 0; i < list.length; i += 200) for (const u of await db.listUsers({ ids: list.slice(i, i + 200), limit: 200 })) out.set(u.id, u);
    return out;
  };

  const systemsOf = async (rows) => {
    const refs = [...new Set(rows.filter((r) => r.viewerKind === 'apikey' && r.viewerRef).map((r) => r.viewerRef))];
    return refs.length ? svc.systemNamesOf('apikey', refs) : new Map();
  };

  svc.myViews = async (user, query) => {
    if (!svc.on() || !svc.rights.active(user)) throw fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const filter = { subjectId: user.id, ...svc.rangeOf(query), sources: svc.sourcesOn(), accessWhats: svc.kindsOn() };
    const [list, total] = await Promise.all([db.listPersonalViews({ ...filter, limit, offset }), db.countPersonalViews(filter)]);
    const [users, names, systems] = await Promise.all([svc.usersOf(list.filter((v) => v.viewerKind === 'user').map((v) => v.viewerId)), svc.roleNames(), systemsOf(list)]);
    const viewerOf = (v) => {
      if (v.viewerKind === 'apikey') return { system: 'apikey', name: systems.get(v.viewerRef) || '' };
      if (v.viewerKind === 'system') return { system: 'job' };
      const u = users.get(v.viewerId);
      return { name: u ? u.name || '' : '', role: svc.roleOf(u, names) };
    };
    return { items: list.map((v) => ({ at: v.at, what: v.what, label: svc.kinds.labelOf(v.what), viewer: viewerOf(v) })), total, limit, offset };
  };

  svc.findPerson = async (value) => {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!v || !ID.test(v)) return null;
    const byId = await db.findUserById(v);
    if (byId) return byId;
    if (typeof db.findUsersByStudentIds === 'function') {
      const [hit] = await db.findUsersByStudentIds([v]);
      if (hit) return hit;
    }
    return null;
  };

  svc.unitsFor = (user, unitId) => {
    const scope = svc.rights.scope(user);
    if (!unitId) return scope;
    const tree = access.tree();
    if (typeof unitId !== 'string' || !tree.byId.has(unitId)) throw fail(404, 'not_found');
    if (scope !== null && !scope.includes(unitId)) throw fail(404, 'not_found');
    return [...tree.descendants(unitId)];
  };

  svc.officeFilter = async (user, query) => {
    if (!svc.rights.audits(user)) throw fail(403, 'forbidden');
    const filter = { ...svc.rangeOf(query) };
    const unitIds = svc.unitsFor(user, get(query, 'unitId'));
    if (unitIds) filter.unitIds = unitIds;
    const what = get(query, 'what');
    if (what) {
      if (!svc.kinds.kindOf(what)) throw invalid({ what: 'invalid' });
      filter.what = what;
    }
    const used = [];
    if (get(query, 'subject')) {
      const subject = await svc.findPerson(get(query, 'subject'));
      if (!subject || !svc.rights.auditsSubject(user, subject)) throw fail(404, 'not_found');
      filter.subjectId = subject.id;
      used.push('subject');
    }
    if (get(query, 'viewer')) {
      const viewer = await svc.findPerson(get(query, 'viewer'));
      if (!viewer) throw fail(404, 'not_found');
      filter.viewerId = viewer.id;
      used.push('viewer');
    }
    for (const k of ['what', 'unitId', 'from', 'to']) if (get(query, k)) used.push(k);
    return { filter, used };
  };

  svc.officeRows = async (list) => {
    const ids = list.flatMap((r) => [r.subjectId, r.viewerKind === 'user' ? r.viewerId : null]);
    const [users, names, systems] = await Promise.all([svc.usersOf(ids), svc.roleNames(), systemsOf(list)]);
    const person = (id) => {
      const u = users.get(id);
      return { id, name: u ? u.name || '' : '', studentId: u ? u.studentId || '' : '' };
    };
    return list.map((r) => ({
      id: r.id, at: r.at, what: r.what, label: svc.kinds.labelOf(r.what), ref: r.ref, unitId: r.unitId,
      subject: person(r.subjectId),
      viewer: r.viewerKind === 'user' ? { kind: 'user', ...person(r.viewerId), role: svc.roleOf(users.get(r.viewerId), names) }
        : r.viewerKind === 'apikey' ? { kind: 'apikey', ref: r.viewerRef, name: systems.get(r.viewerRef) || '' } : { kind: 'system', ref: r.viewerRef },
    }));
  };

  svc.office = async (user, query) => {
    const { filter } = await svc.officeFilter(user, query);
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listDataAccess({ ...filter, limit, offset }), db.countDataAccess(filter)]);
    const items = (await svc.officeRows(list)).map((r) => (r.ref === r.subject.id ? { ...r, ref: '' } : r));
    return { items, total, limit, offset };
  };

  svc.officeExport = async (user, query) => {
    const { filter, used } = await svc.officeFilter(user, query);
    const list = await db.listDataAccess({ ...filter, limit: EXPORT_MAX, offset: 0 });
    const rows = await svc.officeRows(list);
    return { rows, used };
  };

  svc.kindList = () => svc.kinds.kinds().filter((k) => svc.featureOn(k.feature)).map((k) => ({ what: k.what, name: k.name }));

  svc.EXPORT_MAX = EXPORT_MAX;
  svc.validDay = validDay;
  svc.get = get;
  svc.invalid = invalid;
  svc.fail = fail;
};
