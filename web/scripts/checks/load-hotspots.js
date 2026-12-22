'use strict';

/**
 * The hot spots found by the step 12 load test (scripts/load-test.js, 30,000 students on PostgreSQL), kept fixed:
 *   - the current term is found with one database call, not one call per term (it runs several times per page)
 *   - the "who can I ask" check on every page load no longer reads the whole term's timetable
 *   - names, sections and seat counts on lists are read in one batch, not one query per row
 *   - the answers stay the same as the old row-by-row code (the old path is still there for other adapters)
 * The json adapter always; on PostgreSQL (SCX_DB_ADAPTER=postgres) also the new index on account names.
 */

const crypto = require('node:crypto');
const assert = require('node:assert/strict');

/** Counts the calls of some database methods until restore() puts the originals back. */
function counting(db, names) {
  const calls = Object.fromEntries(names.map((n) => [n, 0]));
  const saved = Object.fromEntries(names.map((n) => [n, db[n]]));
  for (const n of names) {
    if (typeof saved[n] !== 'function') continue;
    db[n] = async (...a) => {
      calls[n] += 1;
      return saved[n].apply(db, a);
    };
  }
  return { calls, restore: () => Object.assign(db, saved) };
}

/** Runs fn with these database methods taken away, so the code takes its old row-by-row path. */
async function without(db, names, fn) {
  const saved = Object.fromEntries(names.map((n) => [n, db[n]]));
  for (const n of names) db[n] = undefined;
  try {
    return await fn();
  } finally {
    Object.assign(db, saved);
  }
}

async function loadHotspotChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, user, sec, section, settings, access } = w;
  const { currentTermId } = require('../../server/lib/academics');
  const tt = require('../../server/lib/timetable');

  try {
    await section('GR101', { termId: '2567-1', teachers: ['teacher'], students: ['student', 'student2'] });
    await section('GR102', { termId: '2567-2', teachers: ['teacher2'], students: ['student'] });
    const reg = await sec('RG101', { teachers: ['teacher2', 'teacher'] });
    await sec('RG102', { teachers: ['teacherFar'] });

    await check('load hot spot: the current term takes one database call (no listSections per term) and is the same term as before', async () => {
      const c = counting(db, ['listSections', 'listTermIdsWithSections']);
      let now;
      try {
        now = await currentTermId(db, settings);
      } finally {
        c.restore();
      }
      assert.deepEqual(c.calls, { listSections: 0, listTermIdsWithSections: 1 });
      const old = await without(db, ['listTermIdsWithSections'], () => currentTermId(db, settings));
      assert.ok(now);
      assert.equal(now, old);
      const terms = await db.listTerms();
      const loop = [];
      for (const t of terms) if ((await db.listSections({ termId: t.id, limit: 1 })).length) loop.push(t.id);
      assert.deepEqual(await db.listTermIdsWithSections(), loop.sort());
      assert.ok(loop.includes('2567-1') && loop.includes('2569-1') && !loop.includes('2569-3'));
    });

    await check('load hot spot: the page-load "who can I ask" check reads no whole timetable and gives the same answer as before', async () => {
      const term = await tt.currentTerm(db, settings);
      const termId = require('../../server/lib/academics/legacy').termIdOf(term);
      const tag = crypto.randomBytes(2).toString('hex');
      const lone = await db.createUser({ studentId: `lh${tag}`, email: `lh${tag}@example.org`, name: `Load Student ${tag}`, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }] });
      const lone2 = await db.createUser({ studentId: `lj${tag}`, email: `lj${tag}@example.org`, name: `Load Student B ${tag}`, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }] });
      const s = (await db.listSections({ termId, limit: 1 }))[0] || reg;
      await db.setEnrollment({ sectionId: s.id, userId: lone.id, status: 'enrolled', source: 'staff', by: 'check' });
      const who = [lone, await db.findUserById(lone2.id), await user('student'), await user('teacher'), await user('teacher2'), await user('teacherFar'), await user('registrar')];
      for (const u of who) {
        const c = counting(db, ['getTimetable', 'listSections']);
        let now;
        try {
          now = await tt.timetableReach(db, settings, u, access.is);
        } finally {
          c.restore();
        }
        assert.equal(c.calls.getTimetable, 0, `${u.name}: no whole-term read`);
        assert.ok(c.calls.listSections <= 2, `${u.name}: ${c.calls.listSections} section reads`);
        const old = await without(db, ['listSections'], () => tt.timetableReach(db, settings, u, access.is));
        assert.deepEqual(now, old, u.name);
      }
      assert.deepEqual(await tt.timetableReach(db, settings, lone, access.is), { canAsk: true, teaches: false });
      assert.deepEqual(await tt.timetableReach(db, settings, lone2, access.is), { canAsk: false, teaches: false });
    });

    await check('load hot spot: registration names are one batch read (no account read per id), the same names as before', async () => {
      const { createRegistrationService } = require('../../server/lib/registration');
      const svc = createRegistrationService({ db, settings, access, features: w.features });
      const asked = [ids.student, ids.student2, ids.teacher, ids.teacher2, ids.student, '', 'missing-account'];
      const c = counting(db, ['findUserById', 'listUsers']);
      let now;
      try {
        now = await svc.namesOf(asked);
      } finally {
        c.restore();
      }
      assert.equal(c.calls.listUsers, 1);
      assert.equal(c.calls.findUserById, 1, 'only the id the batch did not find');
      const old = await without(db, ['listUsers'], () => svc.namesOf(asked));
      assert.deepEqual([...now.keys()].sort(), [...old.keys()].sort());
      for (const [id, u] of old) assert.equal(now.get(id).name, u.name);
      assert.equal(now.size, 4);
    });

    await check('load hot spot: the study plan reads its sections in one batch (no getSection per enrolment), the same plan as before', async () => {
      const { createGradeService } = require('../../server/lib/grades');
      const g = createGradeService({ db, settings, access, features: w.features });
      await sec('RG103', { teachers: ['teacher'] });
      for (const code of ['RG101', 'RG102', 'RG103']) await db.setEnrollment({ sectionId: `2569-1|${code}|01`, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
      const student = await user('student2');
      const c = counting(db, ['getSection', 'listSections']);
      let now;
      try {
        now = await g.myPlan(student);
      } finally {
        c.restore();
      }
      assert.equal(c.calls.getSection, 0);
      assert.equal(c.calls.listSections, 1);
      const old = await without(db, ['listSections'], () => g.myPlan(student));
      assert.deepEqual(now, old);
      assert.ok(now.ungraded.length >= 3);
    });

    await check('load hot spot: the staff section list reads teacher names and seat counts in one batch each, with the same rows as before', async () => {
      const handlers = new Map();
      const route = (method, pattern, handler) => handlers.set(`${method} ${pattern}`, handler);
      require('../../server/api/academics').register(route, { db, settings, access, auth: { currentUser: async () => null }, features: w.features });
      await db.setEnrollment({ sectionId: reg.id, userId: ids.student3, status: 'audit', source: 'staff', by: 'check' });
      await db.setEnrollment({ sectionId: reg.id, userId: ids.taHead, status: 'waitlisted', source: 'staff', by: 'check' });
      const registrar = await user('registrar');
      const ask = () => handlers.get('GET /api/academics/sections')({ user: registrar, query: new URLSearchParams('termId=2569-1') });
      const c = counting(db, ['findUserById', 'listSectionEnrollments', 'listUsers', 'seatCounts']);
      let now;
      try {
        now = await ask();
      } finally {
        c.restore();
      }
      assert.ok(now.sections.length >= 3);
      assert.deepEqual({ findUserById: c.calls.findUserById, listSectionEnrollments: c.calls.listSectionEnrollments, listUsers: c.calls.listUsers, seatCounts: c.calls.seatCounts },
        { findUserById: 0, listSectionEnrollments: 0, listUsers: 1, seatCounts: 1 });
      const old = await without(db, ['listUsers', 'seatCounts'], ask);
      assert.deepEqual(now, old);
      const row = now.sections.find((x) => x.id === reg.id);
      assert.equal(row.enrolled, (await db.listSectionEnrollments({ sectionId: reg.id, status: ['enrolled', 'audit'] })).length);
      assert.deepEqual(row.teachers.map((t) => t.name), ['Grade Teacher Two', 'Grade Teacher']);
    });

    await check('load hot spot: "my class timetable" reads its sections and teacher names in one batch each, with the same answer as before', async () => {
      const handlers = new Map();
      const route = (method, pattern, handler) => handlers.set(`${method} ${pattern}`, handler);
      require('../../server/api/class-timetable').register(route, { db, settings, access });
      const student = await user('student2');
      const ask = () => handlers.get('GET /api/me/class-timetable')({ user: student, query: new URLSearchParams('termId=2569-1') });
      const c = counting(db, ['getSection', 'findUserById', 'listSections', 'listUsers']);
      let now;
      try {
        now = await ask();
      } finally {
        c.restore();
      }
      assert.deepEqual({ getSection: c.calls.getSection, findUserById: c.calls.findUserById, listSections: c.calls.listSections, listUsers: c.calls.listUsers },
        { getSection: 0, findUserById: 0, listSections: 1, listUsers: 1 });
      const old = await without(db, ['listUsers'], () => {
        const keep = db.listSections;
        db.listSections = async () => [];
        return ask().finally(() => { db.listSections = keep; });
      });
      assert.deepEqual(now, old);
      assert.ok(JSON.stringify(now).includes('Grade Teacher Two'));
    });

    await check('load hot spot: cached date formats and role rights give the same answers, and a changed role is seen at once', async () => {
      const AR = require('../../server/lib/academics/rules');
      const BR = require('../../server/lib/bookings/rules');
      for (const tz of ['Asia/Bangkok', 'UTC', 'America/New_York', 'Pacific/Kiritimati']) {
        const fresh = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        assert.equal(AR.today(tz), fresh);
        assert.equal(AR.today(tz), fresh);
        const ms = Date.UTC(2026, 2, 8, 6, 30);
        assert.equal(BR.dayOf(ms, tz), new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)));
      }
      assert.equal(BR.offsetAt(Date.UTC(2026, 0, 1), 'Asia/Bangkok'), 7 * 3600e3);
      assert.equal(BR.offsetAt(Date.UTC(2026, 0, 15), 'America/New_York'), -5 * 3600e3);
      assert.equal(BR.offsetAt(Date.UTC(2026, 6, 15), 'America/New_York'), -4 * 3600e3);
      assert.equal(AR.today('No/Such_Zone'), new Date().toISOString().slice(0, 10));
      const role = (await db.listRoles()).find((r) => r.id === 'teacher');
      const P = require('../../server/lib/permissions');
      const extra = P.PERMISSIONS.map((p) => p.key).find((k) => !role.permissions.includes(k) && !P.PERMISSIONS.find((p) => p.key === k).adminRoleOnly);
      assert.ok(extra);
      const first = access.rolePermissions('teacher');
      assert.deepEqual([...first].sort(), P.cleanPermissions(role.permissions).sort());
      first.add(extra);
      assert.equal(access.rolePermissions('teacher').has(extra), false, 'changing a returned set does not change the role');
      await db.updateRole('teacher', { permissions: [...role.permissions, extra] });
      await access.reload(db);
      try {
        assert.equal(access.rolePermissions('teacher').has(extra), true);
      } finally {
        await db.updateRole('teacher', { permissions: role.permissions });
        await access.reload(db);
      }
      assert.equal(access.rolePermissions('teacher').has(extra), false);
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

/** PostgreSQL only: the new index on account names is there and the sorted account list uses it. */
async function loadIndexChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  try {
    await check('load hot spot (postgres): the account list sorted by name uses the name index, and the terms-with-sections list is one query matching a per-term loop', async () => {
      const idx = await client.query("SELECT indexname FROM pg_indexes WHERE tablename = 'scx_users' AND indexname = 'scx_users_name_idx'");
      assert.equal(idx.rowCount, 1);
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL enable_seqscan = off');
        const plan = (await client.query('EXPLAIN SELECT u.id FROM scx_users u ORDER BY u.name COLLATE scx_name LIMIT 300')).rows.map((r) => r['QUERY PLAN']).join('\n');
        assert.match(plan, /scx_users_name_idx/);
      } finally {
        await client.query('ROLLBACK');
      }
      const orig = pg.Pool.prototype.query;
      let n = 0;
      pg.Pool.prototype.query = function counted(...a) {
        n += 1;
        return orig.apply(this, a);
      };
      let ids;
      try {
        ids = await db.listTermIdsWithSections();
      } finally {
        pg.Pool.prototype.query = orig;
      }
      assert.equal(n, 1);
      const loop = [];
      for (const t of await db.listTerms()) if ((await db.listSections({ termId: t.id, limit: 1 })).length) loop.push(t.id);
      assert.deepEqual(ids, loop.sort());
    });
  } finally {
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { loadHotspotChecks, loadIndexChecks };
