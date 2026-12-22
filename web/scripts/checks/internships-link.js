'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');

async function seatRace(db, mk) {
  const company = await db.saveInternCompany({ name: { en: `Race ${mk.tag}`, th: `Race ${mk.tag}` }, registrationNo: '', country: 'TH', address: { city: 'Bangkok' }, contact: {}, status: 'active' }, { expectedVersion: 0 });
  const placement = await db.saveInternPlacement({
    companyId: company.id, unitId: mk.unitId, termId: mk.termId, kind: 'internship', title: { en: 'Race', th: 'Race' }, description: {}, seats: 10, fromDate: '2031-01-06', toDate: '2031-03-06',
    applyFrom: '2030-12-01', applyTo: '2030-12-20', unitIds: [], status: 'open',
  }, { expectedVersion: 0 });
  const pending = [];
  for (let k = 0; k < 30; k += 1) {
    pending.push(await db.saveInternship({
      studentId: `${mk.tag}s${k}`, unitId: mk.unitId, placementId: placement.id, companyId: company.id, termId: mk.termId, kind: 'internship', fromDate: '2031-01-06', toDate: '2031-03-06',
      role: 'Race', status: 'pending', mentor: {}, criteria: [],
    }, { expectedVersion: 0 }));
  }
  const out = await Promise.allSettled(pending.map((i) => db.approveInternship({ id: i.id, expectedVersion: i.version, criteria: [{ key: 'quality', name: { en: 'Q', th: 'Q' }, max: 5 }] })));
  const ok = out.filter((r) => r.status === 'fulfilled').length;
  const full = out.filter((r) => r.status === 'rejected' && r.reason && r.reason.field === 'seats_full').length;
  const again = await db.approveInternship({ id: pending[0].id, expectedVersion: pending[0].version }).catch((e) => e);
  return { ok, full, taken: (await db.getInternPlacement(placement.id)).taken, placement, company, again };
}

async function oneLink(db, i) {
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(`scx-intern|${token}`).digest('hex');
  const cur = await db.getInternship(i.id);
  await db.saveInternship({ ...cur, linkHash: hash, linkExpiresAt: new Date(Date.now() + 864e5).toISOString() }, { expectedVersion: cur.version });
  const tries = await Promise.allSettled(Array.from({ length: 10 }, (_, k) => db.submitMentorEvaluation({ hash, evaluation: { scores: { quality: k % 6 }, total: k % 6, max: 5, name: 'M', comment: '', at: new Date().toISOString() } })));
  return tries.filter((r) => r.status === 'fulfilled').length;
}

async function internshipsRaceChecks({ check, root }) {
  const { internshipWorld } = require('./internships');
  const w = await internshipWorld(root);
  try {
    await check('internships race (json): 30 concurrent approvals for 10 seats give 10 approved and 20 seats_full; approving again returns the existing one; ten concurrent mentor submissions on one link store one', async () => {
      const r = await seatRace(w.db, { tag: 'rc', unitId: w.units.dept.id, termId: '2569-1' });
      assert.deepEqual([r.ok, r.full, r.taken], [10, 20, 10]);
      assert.ok(r.again.existing === true || r.again.code === 'SCX_CONFLICT');
      const approved = (await w.db.listInternships({ placementId: r.placement.id, status: 'approved', limit: 1 }))[0];
      assert.equal(await oneLink(w.db, approved), 1);
      await assert.rejects(w.db.saveInternship({ ...(await w.db.getInternship(approved.id)), id: undefined, status: 'pending' }, { expectedVersion: 0 }), (e) => e.field === 'already_placed');
    });
  } finally {
    w.cleanup();
  }
}

async function internshipsPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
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
    await check('internships race (postgres): 30 concurrent approvals for 10 seats give 10; one mentor submission per link', async () => {
      const r = await seatRace(db, { tag, unitId: `ou_${tag}`, termId: tag });
      assert.deepEqual([r.ok, r.full, r.taken], [10, 20, 10]);
      const approved = (await db.listInternships({ placementId: r.placement.id, status: 'approved', limit: 1 }))[0];
      assert.equal(await oneLink(db, approved), 1);
    });

    await check('internships scale (postgres): 20,000 internships and 400,000 weekly logs — listInternships, placementsFor and logCounts are one query each', async () => {
      await client.query(`INSERT INTO scx_intern_companies (id, name, country, address, contact, status) SELECT 'ico_' || $1 || '_' || n, '{"en":"Co"}', 'TH', '{"city":"Bangkok"}', '{}', 'active'
        FROM generate_series(0, 499) n`, [tag]);
      await client.query(`INSERT INTO scx_intern_placements (id, company_id, unit_id, term_id, kind, title, seats, from_date, to_date, apply_from, apply_to, unit_ids, status)
        SELECT 'ipl_' || $1 || '_' || n, 'ico_' || $1 || '_' || (n % 500), 'ou_' || $1 || (n % 10), $1, 'internship', '{"en":"Intern"}', 50, '2031-01-06', '2031-05-06', '2030-12-01', '2030-12-31',
          CASE WHEN n % 3 = 0 THEN '[]'::jsonb ELSE jsonb_build_array('ou_' || $1 || (n % 10)) END, 'open' FROM generate_series(0, 1999) n`, [tag]);
      await client.query(`INSERT INTO scx_internships (id, student_id, unit_id, placement_id, company_id, term_id, kind, from_date, to_date, role, status, supervisor_id)
        SELECT 'int_' || $1 || '_' || n, $1 || 'u' || n, 'ou_' || $1 || (n % 10), 'ipl_' || $1 || '_' || (n % 2000), 'ico_' || $1 || '_' || (n % 500), $1, 'internship', '2031-01-06', '2031-05-06',
          'Intern', CASE WHEN n % 5 = 0 THEN 'done' ELSE 'approved' END, $1 || 'sup' || (n % 600) FROM generate_series(0, 19999) n`, [tag]);
      await client.query(`INSERT INTO scx_intern_logs (internship_id, week, from_date, text, hours, status)
        SELECT 'int_' || $1 || '_' || (n / 20), (n % 20) + 1, '2031-01-06', 'x', 8, CASE WHEN n % 3 = 0 THEN 'submitted' ELSE 'reviewed' END FROM generate_series(0, 399999) n`, [tag]);
      await client.query('ANALYZE scx_internships; ANALYZE scx_intern_logs; ANALYZE scx_intern_placements');
      const list = await counted(() => db.listInternships({ unitIds: [`ou_${tag}1`], termId: tag, status: ['approved', 'done'], q: 'intern', limit: 50, offset: 0 }));
      assert.deepEqual([list.n, list.out.length], [1, 50]);
      const mine = await counted(() => db.listInternships({ supervisorId: `${tag}sup7`, status: 'approved', limit: 200 }));
      assert.equal(mine.n, 1);
      const open = await counted(() => db.placementsFor({ unitIds: [`ou_${tag}2`], today: '2030-12-15', termId: tag, limit: 50 }));
      assert.equal(open.n, 1);
      assert.ok(open.out.length === 50 && open.out.every((p) => typeof p.taken === 'number'));
      const logs = await counted(() => db.logCounts({ internshipIds: list.out.map((i) => i.id) }));
      assert.equal(logs.n, 1);
      assert.ok(logs.out.every((x) => x.submitted + x.reviewed === 20 && x.hours === 160));
      const counts = await counted(() => db.internshipCounts({ termId: tag }));
      assert.equal(counts.n, 1);
    });
  } finally {
    await client.query('DELETE FROM scx_intern_logs WHERE internship_id LIKE $1', [`int_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_internships WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_intern_placements WHERE term_id = $1', [tag]).catch(() => {});
    await client.query("DELETE FROM scx_intern_companies WHERE id LIKE $1 OR name->>'en' = $2", [`ico_${tag}_%`, `Race ${tag}`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { internshipsRaceChecks, internshipsPostgresChecks };
