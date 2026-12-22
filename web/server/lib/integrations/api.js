'use strict';

const LIMIT_MAX = 200;
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;
const ID = /^[A-Za-z0-9_|.:-]{1,80}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z)?$/;

function kinds() {
  const K = require('../access-log/kinds');
  if (!K.kindOf('api.people')) K.defineKind({ what: 'api.people', feature: 'integrations', name: { en: 'Account details read by a connected system', th: 'ข้อมูลบัญชีที่ระบบที่เชื่อมต่ออ่าน' } });
  if (!K.kindOf('api.enrolments')) K.defineKind({ what: 'api.enrolments', feature: 'integrations', name: { en: 'Class enrolment read by a connected system', th: 'การลงทะเบียนเรียนที่ระบบที่เชื่อมต่ออ่าน' } });
}

module.exports = function api(svc) {
  const { db } = svc;
  kinds();

  const bad = (field) => svc.fail(400, 'bad_request', { field });
  const limitOf = (query) => {
    const raw = svc.get(query, 'limit');
    if (!raw) return 50;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw bad('limit');
    return Math.min(LIMIT_MAX, n);
  };
  const cursorOf = (query) => {
    const raw = svc.get(query, 'after');
    if (!raw) return null;
    if (!CURSOR.test(raw)) throw bad('after');
    try {
      const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
      if (v && typeof v === 'object' && (typeof v.k === 'string' || Number.isInteger(v.o))) return v;
    } catch {
      throw bad('after');
    }
    throw bad('after');
  };
  const cursorText = (v) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
  const sinceOf = (query) => {
    const raw = svc.get(query, 'updatedSince');
    if (!raw) return '';
    if (!INSTANT.test(raw) || Number.isNaN(Date.parse(raw.length === 10 ? `${raw}T00:00:00Z` : raw))) throw bad('updatedSince');
    return new Date(raw.length === 10 ? `${raw}T00:00:00Z` : raw).toISOString();
  };
  const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

  function keyset(list, key, query) {
    const limit = limitOf(query);
    const c = cursorOf(query);
    if (c && typeof c.k !== 'string') throw bad('after');
    const sorted = [...list].sort(byKey(key));
    const rest = c ? sorted.filter((x) => String(x[key]) > c.k) : sorted;
    const items = rest.slice(0, limit);
    return { items, next: rest.length > limit ? cursorText({ k: String(items[items.length - 1][key]) }) : null };
  }

  async function paged(query, load) {
    const limit = limitOf(query);
    const c = cursorOf(query);
    if (c && !Number.isInteger(c.o)) throw bad('after');
    const offset = c ? Math.max(0, c.o) : 0;
    const got = await load(limit + 1, offset);
    const items = got.slice(0, limit);
    return { items, next: got.length > limit ? cursorText({ o: offset + limit }) : null };
  }

  const need = (...methods) => {
    if (methods.some((m) => typeof db[m] !== 'function')) throw svc.fail(404, 'not_found');
  };
  const inside = (machine, unitId) => {
    const sub = svc.subtree(machine.unitId);
    return sub === null || (Boolean(unitId) && sub.includes(unitId));
  };
  const since = (list, at, field = 'updatedAt') => (at ? list.filter((x) => x[field] && new Date(x[field]).toISOString() >= at) : list);

  const unitOut = (u) => ({ id: u.id, kind: u.kind, parentId: u.parentId || null, code: u.code || '', name: u.name || {}, active: u.active !== false, updatedAt: u.updatedAt || null });
  const termOut = (t) => ({ id: t.id, year: t.year, code: t.code, name: t.name || {}, kind: t.kind, startsOn: t.startsOn || null, endsOn: t.endsOn || null, status: t.status, updatedAt: t.updatedAt || null });
  const eventOut = (e) => ({ id: e.id, termId: e.termId, kind: e.kind, name: e.name || {}, startsOn: e.startsOn || null, endsOn: e.endsOn || null, unitId: e.unitId || null });
  const courseOut = (c) => ({ code: c.code, name: c.name || {}, credits: c.credits, creditPattern: c.creditPattern || '', unitId: c.unitId || null, prerequisites: Array.isArray(c.prerequisites) ? c.prerequisites : [], active: c.active !== false });
  const curriculumOut = (c) => ({
    id: c.id, code: c.code, unitId: c.unitId || null, name: c.name || {}, degree: c.degree || '', year: c.year || null, totalCredits: c.totalCredits || 0,
    categories: (c.categories || []).map((x) => ({ key: x.key, name: x.name || {}, minCredits: x.minCredits || 0 })),
    courses: (c.courses || []).map((x) => ({ courseCode: x.courseCode, categoryKey: x.categoryKey || '', required: x.required === true })), active: c.active !== false,
  });
  const sectionOut = (s) => ({ id: s.id, termId: s.termId, courseCode: s.courseCode, section: s.section, seats: Number.isInteger(s.seats) ? s.seats : null, schedule: (s.schedule || []).map((x) => ({ day: x.day, start: x.start, end: x.end, room: x.room || '' })), unitId: s.unitId || null });
  const announcementOut = (a) => ({ id: a.id, title: a.title || {}, body: a.body || {}, important: a.important === true, publishedAt: a.publishedAt || null });
  const personOut = (u) => ({
    id: u.id, accountNumber: u.studentId || '', name: u.name || '', email: u.email || '', unitId: u.orgUnitId || null,
    roles: [...new Set((Array.isArray(u.roles) ? u.roles : []).map((r) => r && r.roleId).filter((r) => typeof r === 'string'))].sort(), active: u.active !== false,
  });

  async function logPeople(machine, what, subjects, ref = '') {
    if (!subjects.length) return;
    await require('../access-log').log(svc.ctx, { viewerKind: 'apikey', viewerRef: machine.keyId, subjects, what, ref });
  }

  const handlers = {
    'GET /api/v1/org/units': {
      scope: 'org.read',
      run: async ({ machine, query }) => {
        const at = sinceOf(query);
        const list = (await db.listOrgUnits()).filter((u) => inside(machine, u.id));
        return keyset(since(list, at).map(unitOut), 'id', query);
      },
    },
    'GET /api/v1/terms': {
      scope: 'academics.read',
      run: async ({ query }) => {
        need('listTerms');
        const at = sinceOf(query);
        return keyset(since(await db.listTerms(), at).map(termOut), 'id', query);
      },
    },
    'GET /api/v1/calendar/events': {
      scope: 'academics.read',
      run: async ({ machine, query }) => {
        need('listCalendarEvents');
        const termId = svc.get(query, 'termId');
        if (termId && !/^[0-9]{4}-[a-z0-9]{1,8}$/.test(termId)) throw bad('termId');
        const list = (await db.listCalendarEvents({ termId })).filter((e) => !e.unitId || inside(machine, e.unitId));
        return keyset(list.map(eventOut), 'id', query);
      },
    },
    'GET /api/v1/courses': {
      scope: 'academics.read',
      run: async ({ machine, query }) => {
        need('listCourses');
        const unitIds = svc.subtree(machine.unitId) || undefined;
        return paged(query, async (limit, offset) => (unitIds && !unitIds.length ? [] : (await db.listCourses({ unitIds, limit, offset })).map(courseOut)));
      },
    },
    'GET /api/v1/curricula': {
      scope: 'academics.read',
      run: async ({ machine, query }) => {
        need('listCurricula');
        const unitIds = svc.subtree(machine.unitId) || undefined;
        return keyset(unitIds && !unitIds.length ? [] : (await db.listCurricula({ unitIds })).map(curriculumOut), 'id', query);
      },
    },
    'GET /api/v1/sections': {
      scope: 'academics.read',
      run: async ({ machine, query }) => {
        need('listSections');
        const termId = svc.get(query, 'termId');
        if (termId && !/^[0-9]{4}-[a-z0-9]{1,8}$/.test(termId)) throw bad('termId');
        const unitIds = svc.subtree(machine.unitId) || undefined;
        return paged(query, async (limit, offset) => (unitIds && !unitIds.length ? [] : (await db.listSections({ termId: termId || undefined, unitIds, limit, offset })).map(sectionOut)));
      },
    },
    'GET /api/v1/announcements': {
      scope: 'announcements.read',
      run: async ({ query }) => {
        need('listAnnouncements');
        return keyset((await db.listAnnouncements({ limit: 500, today: require('../announcements').todayOf(svc.settings) })).map(announcementOut), 'id', query);
      },
    },
    'GET /api/v1/verify/:code': {
      scope: 'documents.verify',
      run: async ({ params }) => require('../../api/verify').answerFor(db, params.code, svc.mode() === 'demo'),
    },
    'GET /api/v1/people': {
      scope: 'people.read',
      run: async ({ machine, query }) => {
        const limit = limitOf(query);
        const c = cursorOf(query);
        if (c && typeof c.k !== 'string') throw bad('after');
        const sub = svc.subtree(machine.unitId);
        const got = sub && !sub.length ? [] : await db.listApiPeople({ unitIds: sub, after: c ? c.k : '', limit: limit + 1 });
        const items = got.slice(0, limit).map(personOut);
        await logPeople(machine, 'api.people', items.map((p) => ({ id: p.id, unitId: p.unitId })));
        return { items, next: got.length > limit ? cursorText({ k: items[items.length - 1].id }) : null };
      },
    },
    'GET /api/v1/people/:id': {
      scope: 'people.read',
      run: async ({ machine, params }) => {
        const id = typeof params.id === 'string' && ID.test(params.id) ? params.id : '';
        const u = id ? await db.findUserById(id) : null;
        if (!u || (svc.subtree(machine.unitId) !== null && !inside(machine, u.orgUnitId))) throw svc.fail(404, 'not_found');
        const person = personOut(u);
        await logPeople(machine, 'api.people', [{ id: person.id, unitId: person.unitId }], person.id);
        return { person };
      },
    },
    'GET /api/v1/sections/:id/enrolments': {
      scope: 'enrolments.read',
      run: async ({ machine, params, query }) => {
        need('getSection', 'listSectionEnrollments');
        const id = typeof params.id === 'string' && ID.test(params.id) ? params.id : '';
        const s = id ? await db.getSection(id) : null;
        if (!s || !inside(machine, s.unitId)) throw svc.fail(404, 'not_found');
        const rows = (await db.listSectionEnrollments({ sectionId: s.id })).map((e) => ({ userId: e.userId, status: e.status }));
        const page = keyset(rows, 'userId', query);
        const teachers = Array.isArray(s.teacherIds) ? s.teacherIds.filter((x) => typeof x === 'string') : [];
        await logPeople(machine, 'api.enrolments', [...new Set([...page.items.map((r) => r.userId), ...teachers])], s.id);
        return { section: { id: s.id, termId: s.termId, courseCode: s.courseCode, section: s.section }, teachers, items: page.items, next: page.next };
      },
    },
  };

  svc.machineList = () => Object.entries(handlers).map(([key, h]) => {
    const [method, pattern] = key.split(' ');
    return { method, pattern, scope: h.scope, run: h.run };
  });

  svc.machineHandler = ({ method, pattern, run }) => async (args) => {
    const started = svc.clock();
    const ip = svc.ipOf(args.req);
    try {
      const out = await run(args);
      const rows = out && Array.isArray(out.items) ? out.items.length : out && (out.person || out.valid !== undefined) ? 1 : 0;
      await svc.recordCall({ keyId: args.machine.keyId, method, route: pattern, status: 200, ms: svc.clock() - started, ip, rows });
      return out;
    } catch (err) {
      await svc.recordCall({ keyId: args.machine.keyId, method, route: pattern, status: (err && err.status) || 500, ms: svc.clock() - started, ip });
      throw err;
    }
  };

  for (const r of svc.machineList()) svc.addPattern(r.method, r.pattern);
};
