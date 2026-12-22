'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { scholarshipWorld } = require('./scholarships');

async function scholarshipAwardsChecks({ check, root }) {
  const w = await scholarshipWorld(root);
  const { x, db, ids, units, user, decide, open, submitted, caseOf, score } = w;
  try {
    const people = [];
    for (let i = 0; i < 20; i += 1) {
      people.push((await db.createUser({
        studentId: `scr${i}${crypto.randomBytes(2).toString('hex')}`, email: `scr${i}${crypto.randomBytes(2).toString('hex')}@example.org`, name: `Applicant ${i}`, faculty: '', passwordHash: 'x',
        role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
      })).id);
    }
    await w.access.reload(db);

    await check('scholarship awards race: 20 finance approvals at once on a call with 5 awards — 5 awards, the other 15 cases stay pending with 409 awards_full', async () => {
      const c = await open({ awards: 5, minReviews: 1, committeeIds: [ids.rev1] });
      const caseIds = [];
      for (const id of people) {
        const a = await submitted(id, c);
        await score('rev1', a.id, 70);
        const k = await caseOf(a.id);
        await decide('rev1', k.id);
        caseIds.push(k.id);
      }
      const all = await Promise.allSettled(caseIds.map((id) => decide('fin', id)));
      assert.equal(all.filter((r) => r.status === 'fulfilled').length, 5);
      assert.deepEqual([...new Set(all.filter((r) => r.status === 'rejected').map((r) => r.reason.code))], ['awards_full']);
      assert.equal(await db.countScholarshipAwards({ callId: c.id, status: 'active' }), 5);
      assert.equal(await db.countScholarshipApplications({ callId: c.id, status: 'awarded' }), 5);
      assert.equal(await db.countScholarshipApplications({ callId: c.id, status: 'submitted' }), 15);
      const rows = await db.scholarshipCounts({ callIds: [c.id] });
      assert.deepEqual(rows.map((r) => [r.status, r.count, r.awards, r.awardedSatang]), [['awarded', 5, 5, 2500000], ['submitted', 15, 5, 2500000]]);
      const again = await Promise.allSettled(caseIds.map((id) => decide('fin', id)));
      assert.equal(again.filter((r) => r.status === 'fulfilled').length, 0);
      const award = (await db.listScholarshipAwards({ callId: c.id, limit: 1 }))[0];
      await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'error' }, { prove: w.prove });
      const left = caseIds.filter((id, i) => again[i].reason && again[i].reason.code === 'awards_full');
      await decide('fin', left[0]);
      assert.equal(await db.countScholarshipAwards({ callId: c.id, status: 'active' }), 5);
    });

    await check('scholarship awards: the same award asked twice returns the first; concurrent submits never pass maxOpen', async () => {
      const c = await open({ awards: 3, minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted(people[0], c);
      const award = { id: `saw_${crypto.randomUUID()}`, callId: c.id, applicationId: a.id, studentId: people[0], amountSatang: c.amountSatang, currency: c.currency, termId: null, kind: c.kind, payout: 'outside', by: ids.fin };
      const both = await Promise.all([db.createScholarshipAward({ award, max: 3 }), db.createScholarshipAward({ award: { ...award, id: `saw_${crypto.randomUUID()}` }, max: 3 })]);
      assert.equal(both[0].id, both[1].id);
      assert.deepEqual(both.map((b) => b.existing).sort(), [false, true]);
      x.saveSettings('scholarships', { ...x.config(), maxOpen: 2 });
      try {
        const drafts = [];
        for (let i = 0; i < 6; i += 1) drafts.push((await x.createApplication(await user(people[1]), { callId: (await open({ minReviews: 1, committeeIds: [ids.rev1] })).id, idemKey: crypto.randomUUID() })).application);
        const res = await Promise.allSettled(drafts.map(async (d) => x.submit(await user(people[1]), d.id, { version: d.version })));
        assert.equal(res.filter((r) => r.status === 'fulfilled').length, 2);
        assert.deepEqual([...new Set(res.filter((r) => r.status === 'rejected').map((r) => r.reason.code))], ['too_many']);
      } finally {
        x.saveSettings('scholarships', { ...x.config(), maxOpen: 3 });
      }
    });
  } finally {
    w.cleanup();
  }
}

async function pgOf(root) {
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  return { pg, db, client };
}

async function scholarshipAwardsPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { db, client } = await pgOf(root);
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const callRow = (n, over = {}) => ({
    id: `sc_${crypto.randomUUID()}`, unitId: `ou_${tag}`, code: `${tag.toUpperCase()}-${n}`.slice(0, 20), name: { en: 'Race', th: 'Race' }, description: { en: '', th: '' }, sponsor: '', kind: 'grant',
    amountSatang: 123400, currency: 'THB', awards: 5, opensOn: '2031-01-01', closesOn: '2031-02-01', termId: null, eligibility: { unitIds: [], admitYears: [], minGpax: null, showGpax: false },
    documents: [], committeeIds: [`${tag}r`], minReviews: 1, advisorStep: false, status: 'open', createdBy: 'fx', ...over,
  });
  const appRow = (callId, studentId) => ({ id: `sa_${crypto.randomUUID()}`, callId, studentId, unitId: `ou_${tag}`, status: 'draft', documents: [], reviews: [] });
  try {
    await check('scholarship awards race (postgres): 20 concurrent awards on 5 places — 5 made, 15 awards_full; a repeat returns the first; code and one-per-call uniqueness', async () => {
      const c = await db.saveScholarshipCall(callRow(1), { expectedVersion: 0 });
      await assert.rejects(db.saveScholarshipCall({ ...callRow(1), code: c.code.toLowerCase() }, { expectedVersion: 0 }), (e) => e.field === 'code');
      const apps = [];
      for (let i = 0; i < 20; i += 1) {
        const a = await db.saveScholarshipApplication(appRow(c.id, `${tag}s${i}`), { expectedVersion: 0 });
        apps.push(await db.submitScholarshipApplication({ id: a.id, expectedVersion: a.version, maxOpen: 3, at: new Date().toISOString() }));
      }
      await assert.rejects(db.saveScholarshipApplication(appRow(c.id, `${tag}s0`), { expectedVersion: 0 }), (e) => e.field === 'applied');
      const all = await Promise.allSettled(apps.map((a) => db.createScholarshipAward({
        award: { id: `saw_${crypto.randomUUID()}`, callId: c.id, applicationId: a.id, studentId: a.studentId, amountSatang: 123400, currency: 'THB', kind: 'grant', payout: 'outside', by: 'fx' }, max: 5,
      })));
      assert.equal(all.filter((r) => r.status === 'fulfilled').length, 5);
      assert.deepEqual([...new Set(all.filter((r) => r.status === 'rejected').map((r) => r.reason.field))], ['awards_full']);
      const won = all.find((r) => r.status === 'fulfilled').value;
      const again = await db.createScholarshipAward({ award: { id: `saw_${crypto.randomUUID()}`, callId: c.id, applicationId: won.applicationId, studentId: won.studentId, amountSatang: 123400, currency: 'THB', kind: 'grant', by: 'fx' }, max: 5 });
      assert.equal(again.id, won.id);
      assert.equal(again.existing, true);
      const rows = await db.scholarshipCounts({ callIds: [c.id] });
      assert.deepEqual(rows.map((r) => [r.status, r.count, r.awards, r.awardedSatang]), [['awarded', 5, 5, 617000], ['submitted', 15, 5, 617000]]);
      const one = await db.getScholarshipApplication(apps[0].id);
      const reviewed = await Promise.all([1, 2, 3].map((n) => db.saveScholarshipReview({ id: one.id, expectedVersion: one.version, review: { by: `${tag}r${n}`, score: n, note: '', at: new Date().toISOString() } })));
      assert.equal(reviewed.length, 3);
      assert.equal((await db.getScholarshipApplication(one.id)).reviews.length, 3);
    });

    await check('scholarship submit race (postgres): 6 concurrent submits by one student with maxOpen 2 — 2 kept, the rest too_many', async () => {
      const drafts = [];
      for (let i = 0; i < 6; i += 1) {
        const c = await db.saveScholarshipCall(callRow(10 + i), { expectedVersion: 0 });
        drafts.push(await db.saveScholarshipApplication(appRow(c.id, `${tag}solo`), { expectedVersion: 0 }));
      }
      const all = await Promise.allSettled(drafts.map((d) => db.submitScholarshipApplication({ id: d.id, expectedVersion: d.version, maxOpen: 2, at: new Date().toISOString() })));
      assert.equal(all.filter((r) => r.status === 'fulfilled').length, 2);
      assert.deepEqual([...new Set(all.filter((r) => r.status === 'rejected').map((r) => r.reason.field))], ['too_many']);
    });
  } finally {
    await client.query('DELETE FROM scx_scholarship_awards WHERE by_id = $1', ['fx']);
    await client.query('DELETE FROM scx_scholarship_applications WHERE unit_id = $1', [`ou_${tag}`]);
    await client.query('DELETE FROM scx_scholarship_calls WHERE unit_id = $1', [`ou_${tag}`]);
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

async function scholarshipScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { pg, db, client } = await pgOf(root);
  const students = Math.max(1000, Math.min(10000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000));
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`scholarships scale (postgres): 2,000 calls, 50,000 applications over ${students} students — callsForStudent, listScholarshipApplications and scholarshipCounts are one query each`, async () => {
      await client.query(`INSERT INTO scx_scholarship_calls (id, unit_id, code, name, kind, amount_satang, currency, awards, opens_on, closes_on, eligibility, elig_units, admit_years, status, created_by)
        SELECT 'sc_' || $1 || '_' || n, 'ou_' || $1 || (n % 20), upper($1) || n, '{"en":"Call"}', 'grant', 100000 + n, 'THB', 10, '2031-01-01', '2031-03-01',
          '{"unitIds":[],"admitYears":[],"minGpax":null,"showGpax":false}', CASE WHEN n % 3 = 0 THEN ARRAY['ou_' || $1 || (n % 20)] ELSE '{}'::text[] END,
          CASE WHEN n % 5 = 0 THEN ARRAY[2020 + n % 5] ELSE '{}'::int[] END, CASE WHEN n % 4 = 0 THEN 'closed' ELSE 'open' END, 'fx'
        FROM generate_series(0, 1999) n`, [tag]);
      await client.query(`INSERT INTO scx_scholarship_applications (id, call_id, student_id, unit_id, status, reviews, submitted_at)
        SELECT 'sa_' || $1 || '_' || n, 'sc_' || $1 || '_' || (n % 2000), $1 || 'u' || (((n % 2000) * 25 + n / 2000) % $2::int), 'ou_' || $1 || (n % 20),
          (ARRAY['draft','submitted','awarded','not_awarded','withdrawn'])[1 + n % 5], '[{"by":"r1","score":70,"note":"","at":"2031-01-02T00:00:00.000Z"}]', now()
        FROM generate_series(0, 49999) n`, [tag, students]);
      await client.query(`INSERT INTO scx_scholarship_awards (id, call_id, application_id, student_id, amount_satang, currency, kind, payout, status, by_id)
        SELECT 'saw_' || $1 || '_' || n, 'sc_' || $1 || '_' || (n % 2000), 'sa_' || $1 || '_' || n, $1 || 'u' || (((n % 2000) * 25 + n / 2000) % $2::int), 100000, 'THB', 'grant', 'outside', 'active', 'fx'
        FROM generate_series(2, 49999, 5) n`, [tag, students]);
      await client.query('ANALYZE scx_scholarship_calls; ANALYZE scx_scholarship_applications; ANALYZE scx_scholarship_awards');
      const open = await counted(() => db.callsForStudent({ unitIds: [`ou_${tag}3`], admitYear: 2020, today: '2031-01-15', limit: 50 }));
      assert.equal(open.n, 1);
      assert.ok(open.out.length > 0 && open.out.every((c) => c.status === 'open'));
      const list = await counted(() => db.listScholarshipApplications({ callId: `sc_${tag}_7`, status: ['submitted', 'awarded'], limit: 200 }));
      assert.equal(list.n, 1);
      const counts = await counted(() => db.scholarshipCounts({ unitIds: Array.from({ length: 20 }, (_, i) => `ou_${tag}${i}`) }));
      assert.equal(counts.n, 1);
      assert.equal(counts.out.reduce((s, r) => s + r.count, 0), 50000);
    });
  } finally {
    await client.query('DELETE FROM scx_scholarship_awards WHERE id LIKE $1', [`saw_${tag}_%`]);
    await client.query('DELETE FROM scx_scholarship_applications WHERE id LIKE $1', [`sa_${tag}_%`]);
    await client.query('DELETE FROM scx_scholarship_calls WHERE id LIKE $1', [`sc_${tag}_%`]);
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { scholarshipAwardsChecks, scholarshipAwardsPostgresChecks, scholarshipScaleChecks };
