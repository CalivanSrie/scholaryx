'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { internshipWorld } = require('./internships');

const HOUR = 3600e3;
const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const idem = () => crypto.randomUUID();

async function internshipsReviewChecks({ check, root }) {
  const w = await internshipWorld(root);
  const { x, db, ids, user, refused, units, decide, eligible, clock, day, call, company, placement, ownApply, submit, approveAll, access, engine } = w;
  const R = require('../../server/lib/internships/rules');
  const src = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  let n = 0;
  const student = async (label = 'Review Student', patch = {}) => {
    n += 1;
    const made = await db.createUser({
      studentId: `rv${n}${crypto.randomBytes(2).toString('hex')}`, email: `rv${n}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `${label} ${n}`, faculty: '', passwordHash: 'x',
      role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
    });
    if (Object.keys(patch).length) await db.updateUser(made.id, patch);
    await access.reload(db);
    ids[made.id] = made.id;
    return made.id;
  };
  const approvedOf = async (who, over = {}) => {
    const d = await ownApply(who, over);
    const s = await submit(who, d);
    await approveAll(s.caseId);
    return db.getInternship(d.id);
  };
  const doneOf = async (who) => {
    let i = await approvedOf(who);
    await x.setSupervisor(await user('mgr'), i.id, { version: i.version, supervisorId: ids.sup });
    i = await db.getInternship(i.id);
    await x.superviseEvaluate(await user('sup'), i.id, { version: i.version, scores: Object.fromEntries(i.criteria.map((c) => [c.key, 4])) });
    i = await db.getInternship(i.id);
    await x.waiveMentor(await user('mgr'), i.id, { version: i.version, reason: 'no_response' });
    i = await db.getInternship(i.id);
    await x.superviseResult(await user('sup'), i.id, { version: i.version, result: 'fail' });
    return db.getInternship(i.id);
  };
  try {
    await check('internships review 1: a student who also manages internships cannot see, link, waive, correct, supervise or cancel their own internship, and the office list leaves it out', async () => {
      const dual = await student('Dual Role');
      await db.updateUser(dual, { roles: [{ roleId: 'student', scopeUnitId: units.dept.id }, { roleId: 'intern_office', scopeUnitId: units.fac.id }] });
      await access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await access.reload(db);
      const i = await approvedOf(dual);
      const me = await user(dual);
      assert.equal(x.rights.manages(me, i), false);
      assert.equal(x.rights.supervises({ ...me }, { ...i, supervisorId: me.id }), false);
      await refused(x.officeOne(me, i.id), 'not_found', 404);
      await refused(x.createLink(me, i.id, { version: i.version }, ''), 'not_found', 404);
      await refused(x.waiveMentor(me, i.id, { version: i.version, reason: 'other' }), 'not_found', 404);
      await refused(x.setSupervisor(me, i.id, { version: i.version, supervisorId: ids.sup }), 'not_found', 404);
      await refused(x.cancelInternship(me, i.id, { version: i.version, reason: 'self' }), 'not_found', 404);
      await refused(x.correctResult(me, i.id, { version: i.version, result: 'pass', reason: 'self' }), 'not_found', 404);
      const list = await x.office(me, q({ status: 'approved', limit: 200 }));
      assert.ok(!list.items.some((y) => y.id === i.id), 'own internship not in the office list');
    });

    await check('internships review 2: a custom flow step held by an admin right, or an advisor step by the plain advisor link, does not make an admin or an unconfirmed advisor eligible', async () => {
      const TYPE = 'internships.application';
      const { STEPS } = require('../../server/lib/approvals/internships');
      const admin = await user('admin');
      const gate = { id: 'gate', name: { en: 'Gate', th: 'Gate' }, approvers: [{ kind: 'permission', permission: 'admin.settings' }], mode: 'any', parallel: false, slaHours: 24, escalateTo: null, requireProof: false };
      await engine.saveFlow(TYPE, [gate, ...STEPS], admin);
      try {
        const s = await student('Gate Student');
        const d = await ownApply(s);
        const sub = await submit(s, d);
        assert.equal(await eligible('admin', sub.caseId), false);
        assert.equal(await eligible('mgr', sub.caseId), false);
      } finally {
        await engine.saveFlow(TYPE, null, admin);
      }
      const { onlyIf, ...first } = STEPS[0];
      assert.equal(onlyIf, 'advisor');
      const plain = { ...first, approvers: [{ kind: 'advisor' }] };
      await engine.saveFlow(TYPE, [plain, STEPS[1]], admin);
      try {
        const s = await student('Unconfirmed Student', {});
        await db.updateUser(s, { advisorId: ids.teacher, advisorRecords: null });
        const d = await ownApply(s);
        const sub = await submit(s, d);
        assert.equal(await eligible('teacher', sub.caseId), false);
      } finally {
        await engine.saveFlow(TYPE, null, admin);
      }
    });

    await check('internships review 3: assigning a supervisor while the application is pending keeps the case decidable', async () => {
      const s = await student('Pending Supervisor');
      const d = await ownApply(s);
      const sub = await submit(s, d);
      const cur = await db.getInternship(d.id);
      await x.setSupervisor(await user('mgr'), d.id, { version: cur.version, supervisorId: ids.sup });
      const c = await approveAll(sub.caseId);
      assert.equal(c.status, 'approved');
      assert.equal((await db.getInternship(d.id)).status, 'approved');
    });

    await check('internships review 4: a held manager cannot see, import or export internship companies or internships', async () => {
      const imports = require('../../server/lib/imports');
      const type = imports.getType('intern-companies');
      const out = imports.getType('internships');
      const mgr = await user('mgr');
      const ctx = { db, settings: w.settings, access, user: mgr, req: null, state: {} };
      assert.equal(type.enabled(ctx), true);
      access.useHolds((u) => (u && u.id === ids.mgr ? Date.now() + HOUR : 0));
      try {
        assert.equal(type.enabled(ctx), false);
        assert.equal(out.enabled(ctx), false);
        await assert.rejects(type.exportRows(ctx), (e) => e.status === 403);
        await assert.rejects(out.exportRows(ctx), (e) => e.status === 403);
        await assert.rejects(type.commit([], ctx), (e) => e.status === 403);
      } finally {
        access.useHolds(() => 0);
      }
    });

    await check('internships review 5: the office never lists or counts unsubmitted drafts, even when asked for status=draft', async () => {
      const s = await student('Draft Student');
      const d = await ownApply(s);
      const mgr = await user('mgrRoot');
      const asked = await x.office(mgr, q({ status: 'draft', limit: 200 }));
      assert.ok(!asked.items.some((y) => y.id === d.id || y.status === 'draft'));
      assert.ok(!asked.counts.some((c) => c.status === 'draft'));
      const rep = await x.report(mgr, q());
      assert.ok(!rep.rows.some((r) => r.status === 'draft'));
    });

    await check('internships review 6: a proposed company does not block the office or other students from the same registration number, and approving it then is refused with registration_taken', async () => {
      const a = await student('Squat A');
      const b = await student('Squat B');
      const reg = `SQ${crypto.randomBytes(3).toString('hex')}`;
      const prop = { name: { en: 'Squat Works', th: 'Squat Works' }, registrationNo: reg, country: 'TH', address: { city: 'Bangkok' }, contact: {} };
      const da = await ownApply(a, { company: prop });
      const db2 = await ownApply(b, { company: { ...prop, name: { en: 'Other Name', th: 'Other Name' } } });
      assert.ok(db2.id);
      const real = await company('mgr', { registrationNo: reg });
      assert.equal(real.registrationNo, reg);
      const sa = await submit(a, da);
      await refused(decide('mgr', sa.caseId, 'approve'), 'registration_taken', 409);
      assert.equal((await db.getInternship(da.id)).status, 'pending');
    });

    await check('internships review 7: withdrawing after the office approved but before the effect ran is refused, and the effect still approves', async () => {
      const s = await student('Withdraw Race');
      const d = await ownApply(s);
      const sub = await submit(s, d);
      const c = await db.getCase(sub.caseId);
      await db.updateCase(c.id, { status: 'approved' }, { expectedUpdatedAt: c.updatedAt });
      const cur = await db.getInternship(d.id);
      await refused(x.withdrawApplication(await user(s), d.id, { version: cur.version }), 'internship_changed', 409);
      assert.equal((await db.getInternship(d.id)).status, 'pending');
      await x.onDecided(await db.getCase(c.id));
      assert.equal((await db.getInternship(d.id)).status, 'approved');
    });

    await check('internships review 8: the case link has no fragment so the inbox keeps it, and the office page opens the office tab for ?case=', async () => {
      const def = require('../../server/lib/workflow').types.get('internships.application');
      const href = def.href({ id: 'wf_abcDEF123-_x' });
      assert.ok(/^\/(?!\/)[A-Za-z0-9\-._~/?=&%]{0,200}$/.test(href), href);
      assert.ok(!href.includes('#'));
      const page = src('public/js/pages/internships-office.js');
      assert.ok(/has\('case'\)/.test(page) && /#office/.test(page));
    });

    await check('internships review 9: switching the language on the evaluation page keeps the one-time token for the reload', async () => {
      const page = src('public/js/pages/intern-evaluate.js');
      assert.ok(/onPick/.test(page), 'language switch hook');
      assert.ok(/replaceState\(null, '', `\$\{location\.pathname\}#\$\{raw\}`\)/.test(page), 'token put back into the fragment before reload');
    });

    await check('internships review 10: creating a mentor link answers the new version and the open panel uses it', async () => {
      const s = await student('Link Version');
      const i = await approvedOf(s);
      const res = await x.createLink(await user('mgr'), i.id, { version: i.version }, '');
      assert.equal(res.version, (await db.getInternship(i.id)).version);
      const page = src('public/js/pages/internships-supervise.js');
      assert.ok(/i\.version = res\.version/.test(page) && /linkBox\(cur, say\)/.test(page) && /officeForms\(cur, reload, say\)/.test(page));
    });

    await check('internships review 11: a returned application for a placement whose application window passed can still be edited and sent again', async () => {
      const s = await student('Returned Late');
      const p = await placement('mgr', { seats: 3 });
      const a = await x.createApplication(await user(s), { idemKey: idem(), placementId: p.id, mentor: {} });
      const sa = await submit(s, a.internship);
      await decide('mgr', sa.caseId, 'return', 'fix the mentor');
      clock.add(12 * DAY);
      try {
        await x.closeDue();
        assert.equal((await db.getInternPlacement(p.id)).status, 'closed');
        let cur = await db.getInternship(a.internship.id);
        const edited = await x.updateApplication(await user(s), cur.id, { version: cur.version, placementId: p.id, mentor: { name: 'Fixed Mentor' } });
        cur = await db.getInternship(cur.id);
        const again = await x.submitApplication(await user(s), cur.id, { version: edited.internship.version });
        assert.equal(again.internship.status, 'pending');
        const other = await student('Late New');
        await refused(x.createApplication(await user(other), { idemKey: idem(), placementId: p.id, mentor: {} }), 'apply_closed', 409);
      } finally {
        clock.reset();
      }
    });

    await check('internships review 12: correcting a result keeps the original result time, so the 30-day window cannot be stretched', async () => {
      const s = await student('Result Window');
      const i = await doneOf(s);
      const first = i.resultAt;
      clock.add(29 * DAY);
      try {
        await x.correctResult(await user('mgr'), i.id, { version: i.version, result: 'fail', reason: 'review' });
        const cur = await db.getInternship(i.id);
        assert.equal(cur.resultAt, first);
        clock.add(2 * DAY);
        await refused(x.correctResult(await user('mgr'), i.id, { version: cur.version, result: 'pass', reason: 'late' }), 'result_closed', 409);
      } finally {
        clock.reset();
      }
    });

    await check('internships review 13: a student can withdraw an unsubmitted draft, which frees the draft slot and retires its proposed company', async () => {
      const s = await student('Draft Withdraw');
      const d = await ownApply(s);
      const out = await x.withdrawApplication(await user(s), d.id, { version: d.version });
      assert.equal(out.internship.status, 'withdrawn');
      assert.equal((await db.getInternCompany((await db.getInternship(d.id)).companyId)).status, 'inactive');
      const page = src('public/js/pages/internships.js');
      assert.ok(/\['draft', 'pending', 'returned'\]\.includes\(i\.status\)/.test(page));
    });

    await check('internships review 14: a decision that cannot save the internship after three conflicts throws so the effect is retried', async () => {
      const s = await student('Effect Retry');
      const d = await ownApply(s);
      const sub = await submit(s, d);
      const c = await db.getCase(sub.caseId);
      const real = db.approveInternship;
      db.approveInternship = async () => { throw Object.assign(new Error('version'), { code: 'SCX_CONFLICT', field: 'version' }); };
      try {
        await assert.rejects(x.onDecided({ ...c, status: 'approved' }));
      } finally {
        db.approveInternship = real;
      }
    });

    await check('internships review 15: importing a company updates the row with the exact registration number even when many numbers contain it', async () => {
      const imports = require('../../server/lib/imports');
      const type = imports.getType('intern-companies');
      const tag = crypto.randomBytes(2).toString('hex');
      for (let k = 1; k <= 21; k += 1) await company('mgr', { name: { en: `A${String(k).padStart(2, '0')} ${tag}`, th: 'A' }, registrationNo: `${tag}9${String(k).padStart(3, '0')}`, country: 'VN' });
      const zebra = await company('mgr', { name: { en: `Zebra ${tag}`, th: 'Z' }, registrationNo: `${tag}9`, country: 'VN' });
      const ctx = { db, settings: w.settings, access, user: await user('mgr'), req: null, state: {} };
      const value = x.readCompany({ name: { en: `Zebra Renamed ${tag}` }, registrationNo: `${tag}9`, country: 'VN', address: { city: 'Hanoi' }, contact: {} }, {}, 'company');
      const out = await type.commit([{ line: 2, value }], ctx);
      assert.deepEqual([out.created, out.updated, out.errors.length], [0, 1, 0]);
      assert.equal((await db.getInternCompany(zebra.id)).name.en, `Zebra Renamed ${tag}`);
    });

    await check('internships review 16: open placements of a deactivated company are not offered, and a draft placement cannot open for an inactive company', async () => {
      const c = await company('mgr');
      const p = await placement('mgr', { companyId: c.id });
      const d = await placement('mgr', { companyId: c.id, status: 'draft' });
      await x.updateCompany(await user('mgr'), c.id, { ...(await db.getInternCompany(c.id)), status: 'inactive' });
      const seen = await x.studentPlacements(await user('student3'), q({ limit: 200 }));
      assert.ok(!seen.items.some((y) => y.id === p.id));
      const cur = await db.getInternPlacement(d.id);
      await refused(x.updatePlacement(await user('mgr'), d.id, { ...cur, status: 'open' }), 'invalid_fields', 400);
    });

    await check('internships review 17: the supervisor finder for a unit looks only at holders whose scope covers that unit', async () => {
      const far = [];
      for (let k = 0; k < 205; k += 1) {
        far.push({ studentId: `sv${k}${crypto.randomBytes(2).toString('hex')}`, email: `sv${k}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `Aaa Far Supervisor ${String(k).padStart(3, '0')}`, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.dept2.id, roles: [{ roleId: 'intern_sup', scopeUnitId: units.dept2.id }] });
      }
      for (const u of far) await db.createUser(u);
      const near = await db.createUser({ studentId: `svn${crypto.randomBytes(2).toString('hex')}`, email: `svn${crypto.randomBytes(3).toString('hex')}@example.org`, name: 'Zed Near Supervisor', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.dept.id, roles: [{ roleId: 'intern_sup', scopeUnitId: units.dept.id }] });
      await access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await access.reload(db);
      const out = await x.supervisors(await user('mgr'), q({ unitId: units.dept.id, q: 'Supervisor' }));
      assert.ok(out.items.some((u) => u.id === near.id), JSON.stringify(out.items.map((u) => u.name)));
    });

    await check('internships review 18: sending an empty week checks the text first and keeps the saved version', async () => {
      const page = src('public/js/pages/internships-logs.js');
      assert.ok(/if \(!text\.value\.trim\(\)\)/.test(page));
      assert.ok(/cur = saved\.log/.test(page));
    });

    await check('internships review 19: a notice link to an intern on a later page opens the detail directly', async () => {
      const page = src('public/js/pages/internships-supervise.js');
      assert.ok(!/data\.items\.some\(\(i\) => i\.id === id\)/.test(page));
    });

    await check('internships review not sure 1: two identical creates with the same idemKey at once both answer the first row', async () => {
      const s = await user(await student('Idem Race'));
      const body = { idemKey: idem(), termId: '2569-1', kind: 'internship', company: { name: { en: 'Idem Race Ltd' }, country: 'TH', address: { city: 'Bangkok' }, contact: {} }, fromDate: day(1), toDate: day(20), role: 'Ops', mentor: { name: 'M' } };
      const two = await Promise.all([x.createApplication(s, body), x.createApplication(s, body)]);
      assert.equal(two[0].internship.id, two[1].internship.id);
      assert.equal((await db.listInternCompanies({ q: 'Idem Race Ltd', status: 'proposed' })).length, 1);
      const mgr = await user('mgr');
      const cb = { idemKey: idem(), name: { en: 'Idem Office Co' }, registrationNo: '', country: 'TH', address: { city: 'Bangkok' }, contact: {} };
      const cs = await Promise.all([x.createCompany(mgr, cb), x.createCompany(mgr, cb)]);
      assert.equal(cs[0].company.id, cs[1].company.id);
      const c = await company('mgr');
      const pb = { idemKey: idem(), unitId: units.fac.id, companyId: c.id, termId: '2569-1', kind: 'internship', title: { en: 'Idem placement' }, description: {}, seats: 2, fromDate: day(30), toDate: day(60), applyFrom: day(-1), applyTo: day(10), unitIds: [], status: 'open' };
      const ps = await Promise.all([x.createPlacement(mgr, pb), x.createPlacement(mgr, pb)]);
      assert.equal(ps[0].placement.id, ps[1].placement.id);
    });

    await check('internships review not sure 2: the adapter never saves fewer seats than those taken', async () => {
      const p = await placement('mgr', { seats: 2 });
      for (const k of [0, 1]) {
        const s = await student(`Seat ${k}`);
        const a = await x.createApplication(await user(s), { idemKey: idem(), placementId: p.id, mentor: {} });
        const sa = await submit(s, a.internship);
        await approveAll(sa.caseId);
      }
      const cur = await db.getInternPlacement(p.id);
      assert.equal(cur.taken, 2);
      await assert.rejects(db.saveInternPlacement({ ...cur, seats: 1 }, { expectedVersion: cur.version }), (e) => e.code === 'SCX_CONFLICT');
    });

    await check('internships review not sure 3: an internship or placement longer than 52 log weeks is refused as too_long', async () => {
      const monday = R.mondayOf(day(40));
      const s = await student('Long Span');
      await refused(ownApply(s, { fromDate: monday, toDate: R.addDays(monday, 364) }), 'invalid_fields', 400);
      assert.ok(await ownApply(s, { fromDate: monday, toDate: R.addDays(monday, 363) }));
      await refused(placement('mgr', { fromDate: monday, toDate: R.addDays(monday, 364) }), 'invalid_fields', 400);
    });

    await check('internships review Q1: internship application cases send no workflow mails', async () => {
      const def = require('../../server/lib/workflow').types.get('internships.application');
      assert.equal(def.quiet, true);
    });

    await check('internships review Q2: the mentor link limit counts per staff member and internship, so an 11th intern still gets a link', async () => {
      const first = await approvedOf(await student('Link A'));
      const second = await approvedOf(await student('Link B'));
      const mgr = await user('mgr');
      let last = null;
      for (let k = 0; k < 11; k += 1) {
        const cur = await db.getInternship(first.id);
        last = await call('POST', `/api/internships/${first.id}/link`, { user: mgr, body: { version: cur.version } });
      }
      assert.equal(last.status, 429);
      const other = await call('POST', `/api/internships/${second.id}/link`, { user: mgr, body: { version: (await db.getInternship(second.id)).version } });
      assert.equal(other.status, 200, `${other.code}`);
      assert.ok(/\$\{user\.id\}:\$\{id\(params\)\}/.test(src('server/api/internships.js')));
    });

    await check('internships review Q3: approving an application whose company was deactivated meanwhile is refused with company_inactive', async () => {
      const c = await company('mgr');
      const s = await student('Inactive Company');
      const d = await ownApply(s, { company: { id: c.id } });
      const sub = await submit(s, d);
      await x.updateCompany(await user('mgr'), c.id, { ...(await db.getInternCompany(c.id)), status: 'inactive' });
      await refused(decide('mgr', sub.caseId, 'approve'), 'company_inactive', 409);
      assert.equal((await db.getInternship(d.id)).status, 'pending');
    });
  } finally {
    w.cleanup();
  }
}

async function internshipsReviewPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const tag = `rv${crypto.randomBytes(4).toString('hex')}`;
  const made = { companies: [], placements: [], internships: [] };
  const co = async (over = {}) => {
    const c = await db.saveInternCompany({ name: { en: `Review ${tag}`, th: 'R' }, registrationNo: '', country: 'TH', address: { city: 'Bangkok' }, contact: {}, status: 'active', ...over }, { expectedVersion: 0 });
    made.companies.push(c.id);
    return c;
  };
  try {
    await check('internships review (postgres): proposed companies hold no registration number, exact number lookup, approval refuses a taken number, inactive companies hide their placements, seats never below taken, drafts left out of counts, exceptStudentId', async () => {
      const reg = `${tag}R1`;
      const proposed = await co({ registrationNo: reg, status: 'proposed' });
      const real = await co({ registrationNo: reg.toLowerCase() });
      await assert.rejects(co({ registrationNo: reg }), (e) => e.field === 'registration');
      const found = await db.listInternCompanies({ country: 'TH', registrationNo: reg, status: ['active', 'inactive'], limit: 5 });
      assert.deepEqual(found.map((c) => c.id), [real.id]);
      const base = { unitId: `ou_${tag}`, termId: tag, kind: 'internship', fromDate: '2031-01-06', toDate: '2031-03-06', role: 'R', mentor: {}, criteria: [] };
      const i = await db.saveInternship({ ...base, studentId: `${tag}s1`, companyId: proposed.id, status: 'pending' }, { expectedVersion: 0 });
      made.internships.push(i.id);
      await assert.rejects(db.approveInternship({ id: i.id, expectedVersion: i.version, criteria: [] }), (e) => e.field === 'registration');
      assert.equal((await db.getInternship(i.id)).status, 'pending');
      const off = await co();
      const p = await db.saveInternPlacement({ companyId: off.id, unitId: `ou_${tag}`, termId: tag, kind: 'internship', title: { en: 'R' }, description: {}, seats: 1, fromDate: '2031-01-06', toDate: '2031-03-06', applyFrom: '2030-12-01', applyTo: '2030-12-20', unitIds: [], status: 'open' }, { expectedVersion: 0 });
      made.placements.push(p.id);
      assert.equal(await db.countPlacementsFor({ unitIds: [`ou_${tag}`], today: '2030-12-10', termId: tag }), 1);
      await db.saveInternCompany({ ...off, status: 'inactive' }, { expectedVersion: off.version });
      assert.equal(await db.countPlacementsFor({ unitIds: [`ou_${tag}`], today: '2030-12-10', termId: tag }), 0);
      const seated = await db.saveInternship({ ...base, studentId: `${tag}s2`, placementId: p.id, companyId: off.id, status: 'approved' }, { expectedVersion: 0 });
      made.internships.push(seated.id);
      const cur = await db.getInternPlacement(p.id);
      const raised = await db.saveInternPlacement({ ...cur, seats: 2 }, { expectedVersion: cur.version });
      await assert.rejects(db.saveInternPlacement({ ...raised, seats: 0 }, { expectedVersion: raised.version }), (e) => e.field === 'seats_taken');
      const draft = await db.saveInternship({ ...base, studentId: `${tag}s3`, companyId: real.id, status: 'draft' }, { expectedVersion: 0 });
      made.internships.push(draft.id);
      assert.ok(!(await db.internshipCounts({ termId: tag })).some((r) => r.status === 'draft'));
      const except = await db.listInternships({ termId: tag, exceptStudentId: `${tag}s1`, limit: 10 });
      assert.ok(except.length === 2 && !except.some((x) => x.studentId === `${tag}s1`));
    });
  } finally {
    const pg = require('pg');
    const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
    await client.connect().catch(() => {});
    await client.query('DELETE FROM scx_internships WHERE id = ANY($1::text[])', [made.internships]).catch(() => {});
    await client.query('DELETE FROM scx_intern_placements WHERE id = ANY($1::text[])', [made.placements]).catch(() => {});
    await client.query('DELETE FROM scx_intern_companies WHERE id = ANY($1::text[])', [made.companies]).catch(() => {});
    await client.end().catch(() => {});
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { internshipsReviewChecks, internshipsReviewPostgresChecks };
