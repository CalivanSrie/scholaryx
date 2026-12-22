'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { internshipWorld } = require('./internships');

const idem = () => crypto.randomUUID();

async function internshipsRereviewChecks({ check, root }) {
  const w = await internshipWorld(root);
  const { x, db, ids, user, refused, units, company, ownApply, submit, access } = w;
  const src = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  let n = 0;
  const student = async (label = 'Rereview Student') => {
    n += 1;
    const made = await db.createUser({
      studentId: `rr${n}${crypto.randomBytes(2).toString('hex')}`, email: `rr${n}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `${label} ${n}`, faculty: '', passwordHash: 'x',
      role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
    });
    await access.reload(db);
    ids[made.id] = made.id;
    return made.id;
  };
  const prop = (reg) => ({ name: { en: `Retired Works ${reg}`, th: 'Retired Works' }, registrationNo: reg, country: 'TH', address: { city: 'Bangkok' }, contact: {} });
  const forceApproved = async (caseId) => {
    const c = await db.getCase(caseId);
    await db.updateCase(c.id, { status: 'approved' }, { expectedUpdatedAt: c.updatedAt });
    return db.getCase(c.id);
  };
  try {
    await check('step 9b mails: the activity claim and internship application types send no workflow mail, also when a case is stuck', async () => {
      const types = require('../../server/lib/workflow').types;
      for (const t of ['activities.claim', 'internships.application', 'scholarships.application']) assert.equal(types.get(t).noMail, true, t);
    });

    await check('internships pages: an application rejected by the system shows a translated reason, never the raw code', async () => {
      for (const file of ['public/js/pages/internships.js', 'public/js/pages/internships-supervise.js']) assert.ok(src(file).includes('internships.systemNote.'), file);
      for (const lang of ['en', 'th']) {
        const texts = JSON.parse(src('public/i18n/' + lang + '.json'));
        for (const code of ['seats_full', 'registration_taken', 'company_inactive']) assert.ok(texts['internships.systemNote.' + code], lang + ' ' + code);
      }
    });

    await check('internships rereview 1: a proposed company retired by a withdrawn draft gives up its registration number, so the office can still add a company with it', async () => {
      const s = await student('Retire Draft');
      const reg = `RT${crypto.randomBytes(3).toString('hex')}`;
      const d = await ownApply(s, { company: prop(reg) });
      await x.withdrawApplication(await user(s), d.id, { version: d.version });
      const c = await db.getInternCompany((await db.getInternship(d.id)).companyId);
      assert.equal(c.status, 'inactive');
      assert.equal(c.registrationNo, '');
      const real = await company('mgr', { registrationNo: reg });
      assert.equal(real.registrationNo, reg);
    });

    await check('internships rereview 2: when another company takes the number between the decision and the effect, the application is rejected and its proposed company is retired without the number', async () => {
      const s = await student('Retire Race');
      const reg = `RR${crypto.randomBytes(3).toString('hex')}`;
      const d = await ownApply(s, { company: prop(reg) });
      const sub = await submit(s, d);
      await company('mgr', { registrationNo: reg });
      await x.onDecided(await forceApproved(sub.caseId));
      const i = await db.getInternship(d.id);
      assert.equal(i.status, 'rejected');
      assert.equal(i.note, 'registration_taken');
      const c = await db.getInternCompany((await db.getInternship(d.id)).companyId);
      assert.equal(c.status, 'inactive');
      assert.equal(c.registrationNo, '');
    });

    await check('internships rereview 3: withdrawing a draft that was sent meanwhile is refused and leaves the sent application and its case alone', async () => {
      const s = await student('Draft Withdraw Race');
      const d = await ownApply(s);
      const me = await user(s);
      const real = db.getInternship;
      let armed = true;
      db.getInternship = async (id) => {
        const got = await real.call(db, id);
        if (armed && id === d.id) {
          armed = false;
          await x.submitApplication(me, d.id, { version: d.version });
        }
        return got;
      };
      try {
        await refused(x.withdrawApplication(me, d.id, { version: d.version }), 'internship_changed', 409);
      } finally {
        db.getInternship = real;
      }
      const i = await db.getInternship(d.id);
      assert.equal(i.status, 'pending');
      assert.equal((await db.getCase(i.caseId)).status, 'pending');
    });

    await check('internships rereview 4: two identical company requests racing with a registration number both answer the one company', async () => {
      const mgr = await user('mgr');
      const reg = `ID${crypto.randomBytes(3).toString('hex')}`;
      const body = { idemKey: idem(), name: { en: 'Twin Request Ltd', th: 'Twin Request Ltd' }, registrationNo: reg, country: 'TH', address: { city: 'Bangkok' }, contact: {} };
      const first = await x.createCompany(mgr, body);
      const real = db.listInternCompanies;
      let armed = true;
      db.listInternCompanies = async (filter = {}) => {
        if (armed && filter.idemKey) {
          armed = false;
          return [];
        }
        return real.call(db, filter);
      };
      let again;
      try {
        again = await x.createCompany(mgr, body);
      } finally {
        db.listInternCompanies = real;
      }
      assert.equal(again.company.id, first.company.id);
      assert.equal(again.repeated, true);
    });

    await check('internships rereview 5: choosing the language already in use on the evaluation page does not put the one-time token back into the address', async () => {
      const page = src('public/js/pages/intern-evaluate.js');
      assert.ok(/onPick: \(code\) =>/.test(page), 'hook reads the picked language');
      assert.ok(/code !== getLang\(\) && !sent && TOKEN\.test\(raw\)/.test(page), 'token only restored for a real language change');
    });

    await check('internships rereview 6: a company deactivated after the decision but before the effect ran makes the application rejected with company_inactive instead of approved', async () => {
      const c = await company('mgr');
      const s = await student('Inactive Race');
      const d = await ownApply(s, { company: { id: c.id } });
      const sub = await submit(s, d);
      const cur = await db.getInternCompany(c.id);
      await db.saveInternCompany({ ...cur, status: 'inactive' }, { expectedVersion: cur.version });
      await assert.rejects(db.approveInternship({ id: d.id, expectedVersion: (await db.getInternship(d.id)).version, criteria: [] }), (e) => e.field === 'company_inactive');
      await x.onDecided(await forceApproved(sub.caseId));
      const i = await db.getInternship(d.id);
      assert.equal(i.status, 'rejected');
      assert.equal(i.note, 'company_inactive');
    });
  } finally {
    w.cleanup();
  }
}

async function internshipsRereviewPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const tag = `rr${crypto.randomBytes(4).toString('hex')}`;
  const made = { companies: [], internships: [] };
  const co = async (over = {}) => {
    const c = await db.saveInternCompany({ name: { en: `Rereview ${tag}`, th: 'R' }, registrationNo: '', country: 'TH', address: { city: 'Bangkok' }, contact: {}, status: 'active', ...over }, { expectedVersion: 0 });
    made.companies.push(c.id);
    return c;
  };
  try {
    await check('internships rereview (postgres): idempotency key and student filters bind values, a retired proposal frees its number, and approval refuses an inactive company', async () => {
      const key = `${tag}-idem`;
      const keyed = await co({ idemKey: key, idemHash: 'h' });
      assert.deepEqual((await db.listInternCompanies({ idemKey: key, limit: 5 })).map((c) => c.id), [keyed.id]);
      const reg = `${tag}R`;
      const proposed = await co({ registrationNo: reg, status: 'proposed' });
      await db.saveInternCompany({ ...proposed, status: 'inactive', registrationNo: '' }, { expectedVersion: proposed.version });
      const real = await co({ registrationNo: reg });
      assert.equal(real.registrationNo, reg);
      const off = await co();
      const base = { unitId: `ou_${tag}`, termId: tag, kind: 'internship', fromDate: '2031-01-06', toDate: '2031-03-06', role: 'R', mentor: {}, criteria: [] };
      const i = await db.saveInternship({ ...base, studentId: `${tag}s1`, companyId: off.id, status: 'pending' }, { expectedVersion: 0 });
      made.internships.push(i.id);
      assert.equal(await db.countInternships({ studentId: `${tag}s1` }), 1);
      await db.saveInternCompany({ ...off, status: 'inactive' }, { expectedVersion: off.version });
      await assert.rejects(db.approveInternship({ id: i.id, expectedVersion: i.version, criteria: [] }), (e) => e.field === 'company_inactive');
      assert.equal((await db.getInternship(i.id)).status, 'pending');
    });
  } finally {
    const pg = require('pg');
    const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
    await client.connect().catch(() => {});
    await client.query('DELETE FROM scx_internships WHERE id = ANY($1::text[])', [made.internships]).catch(() => {});
    await client.query('DELETE FROM scx_intern_companies WHERE id = ANY($1::text[])', [made.companies]).catch(() => {});
    await client.end().catch(() => {});
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { internshipsRereviewChecks, internshipsRereviewPostgresChecks };
