'use strict';

const assert = require('node:assert/strict');
const { scholarshipWorld } = require('./scholarships');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function scholarshipFixChecks({ check, root }) {
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, decide, refused, open, newCall, submitted, caseOf, score, mails, engine } = w;
  const since = () => new Date(Date.now() - 3600e3).toISOString();
  const logs = [];
  x.log = { warn: (...a) => logs.push(a.join(' ')), log() {}, error: (...a) => logs.push(a.join(' ')) };
  const fresh = async () => {
    const crypto = require('node:crypto');
    const id = (await db.createUser({
      studentId: `sn${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Fresh Student', faculty: '', passwordHash: 'x', role: 'student',
      orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }],
    })).id;
    await w.access.reload(db);
    return id;
  };
  try {
    await check('scholarship fixes 1: no case mails; before the announcement the student sees the case as pending without steps, names or notes; after it the outcome shows without committee or finance names', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const from = mails.length;
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 70);
      await decide('rev1', k.id, 'approve');
      await decide('fin', k.id, 'approve');
      assert.equal((await db.getCase(k.id)).status, 'approved');
      assert.deepEqual(mails.slice(from).filter((m) => m.text.includes(k.id)), []);
      const student = await user('student2');
      const v = await engine.view(k.id, student);
      assert.equal(v.status, 'pending');
      assert.deepEqual(v.steps, []);
      const text = JSON.stringify(v);
      for (const bad of ['Committee One', 'Finance One', ids.rev1, ids.fin, '"approve"']) assert.ok(!text.includes(bad), bad);
      const own = await engine.mine(student, {});
      assert.equal(own.items.find((i) => i.id === k.id).status, 'pending');
      const notes = await engine.notificationsFor(student, Date.now() - 3600e3);
      assert.equal(notes.some((n) => n.caseId === k.id), false);
      const cur = await db.getScholarshipCall(c.id);
      await x.callAction(await user('mgr'), c.id, 'announce', { version: cur.version });
      const after = await engine.view(k.id, student);
      assert.equal(after.status, 'approved');
      const later = JSON.stringify(after);
      for (const bad of ['Committee One', 'Finance One', ids.rev1, ids.fin]) assert.ok(!later.includes(bad), bad);
      assert.equal((await engine.mine(student, {})).items.find((i) => i.id === k.id).status, 'approved');
      const office = await engine.view(k.id, await user('fin'));
      assert.equal(office.status, 'approved');
    });

    await check('scholarship fixes 1b: a return note still reaches the student, without the name of who returned it', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student3', c);
      const k = await caseOf(a.id);
      await decide('rev1', k.id, 'return', 'RETURN-NOTE-1 add the form');
      const v = await engine.view(k.id, await user('student3'));
      assert.equal(v.status, 'returned');
      const text = JSON.stringify(v);
      assert.ok(text.includes('RETURN-NOTE-1'));
      assert.ok(!text.includes('Committee One') && !text.includes(ids.rev1));
    });

    await check('scholarship fixes 15b: the case link opens the student page for the student, the office page for office holders and nothing for the advisor', async () => {
      await db.updateUser(ids.student2, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      try {
        const c = await open({ minReviews: 1, committeeIds: [ids.rev1], advisorStep: true });
        const a = await submitted('student2', c);
        const k = await caseOf(a.id);
        assert.equal((await engine.view(k.id, await user('student2'))).href, `/scholarships?id=${encodeURIComponent(a.id)}`);
        assert.equal((await engine.view(k.id, await user('teacher'))).href, '');
        await decide('teacher', k.id);
        assert.equal((await engine.view(k.id, await user('rev1'))).href, `/scholarships-office?case=${encodeURIComponent(k.id)}`);
        await score('rev1', a.id, 70);
        await decide('rev1', k.id);
        assert.equal((await engine.view(k.id, await user('fin'))).href, `/scholarships-office?case=${encodeURIComponent(k.id)}`);
      } finally {
        await db.updateUser(ids.student2, { advisorId: null, advisorRecords: null });
      }
    });

    await check('scholarship fixes 1c (not sure 1): the SLA job sends no mail for a scholarship case', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student3', c);
      const k = await caseOf(a.id);
      const { createEngine } = require('../../server/lib/workflow/engine');
      const later = createEngine({ db, access: w.access, settings: w.settings, mail: w.ctx.mail, now: () => Date.now() + 900 * 3600e3, features: () => w.features, log: { warn() {}, log() {} } });
      const from = mails.length;
      await later.runSla();
      assert.ok((await db.getCase(k.id)).history.some((h) => h.action === 'overdue'));
      assert.deepEqual(mails.slice(from).filter((m) => m.text.includes(k.id)), []);
    });
    const fc = require('../../server/lib/fee-credits');
    const credits = new Map();
    let onGrant = null;
    let failWithdraw = 0;
    const useSink = () => fc.useCreditSink({
      grant: async (c, args) => {
        if (onGrant) {
          const run = onGrant;
          onGrant = null;
          await run(args);
        }
        if (!credits.has(args.idemKey)) credits.set(args.idemKey, { creditId: `fc_${args.idemKey.slice(4, 16)}`, status: 'applied', appliedSatang: args.amountSatang });
        return credits.get(args.idemKey);
      },
      withdraw: async (c, args) => {
        if (failWithdraw > 0) {
          failWithdraw -= 1;
          throw new Error('sink down');
        }
        const cur = credits.get(args.idemKey);
        if (!cur) return null;
        cur.status = 'withdrawn';
        return { creditId: cur.creditId, status: 'withdrawn' };
      },
      status: async (c, key) => credits.get(key) || null,
    });
    const announce = async (c) => x.callAction(await user('mgr'), c.id, 'announce', { version: (await db.getScholarshipCall(c.id)).version });
    const tuitionAward = async (who) => {
      const c = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted(who, c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 70);
      await decide('rev1', k.id);
      await decide('fin', k.id);
      await announce(c);
      return { c, a, k, award:(await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0] };
    };

    await check('scholarship fixes 2a: with fees off an award that holds a fee credit cannot be ended, so the credit never stays behind', async () => {
      useSink();
      try {
        const { award } = await tuitionAward('student3');
        assert.equal(award.creditStatus, 'applied');
        w.off.add('fees');
        try {
          await refused(x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove }), 'check_unavailable', 409);
        } finally {
          w.off.delete('fees');
        }
        assert.equal((await db.getScholarshipAward(award.id)).status, 'active');
        const ended = (await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove })).award;
        assert.equal(ended.creditStatus, 'withdrawn');
        assert.equal(credits.get(award.creditKey).status, 'withdrawn');
      } finally {
        fc.dropCreditSink();
      }
    });

    await check('scholarship fixes 2b: an award withdrawn while its credit is being granted ends with the credit withdrawn', async () => {
      useSink();
      try {
        const c = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
        const a = await submitted('student2', c);
        const k = await caseOf(a.id);
        await score('rev1', a.id, 70);
        await decide('rev1', k.id);
        onGrant = async () => {
          const made = (await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0];
          await x.withdrawAward(await user('fin'), made.id, { version: made.version, reason: 'error' }, { prove: w.prove });
        };
        await decide('fin', k.id);
        await announce(c);
        const award = (await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0];
        assert.equal(award.status, 'withdrawn');
        assert.equal(credits.get(`sch|${award.id}`).status, 'withdrawn');
        assert.equal(award.creditStatus, 'withdrawn');
      } finally {
        onGrant = null;
        fc.dropCreditSink();
      }
    });

    await check('scholarship fixes 2c: a withdrawal that loses a version race leaves the credit applied; a credit that could not be withdrawn is withdrawn by the hourly job', async () => {
      useSink();
      try {
        const { award } = await tuitionAward('student3');
        const bump = async () => {
          const now = await db.getScholarshipAward(award.id);
          await db.saveScholarshipAward({ id: award.id, payout: now.payout }, { expectedVersion: now.version });
        };
        await refused(x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'left' }, { prove: bump }), 'award_changed', 409);
        assert.equal((await db.getScholarshipAward(award.id)).status, 'active');
        assert.equal(credits.get(award.creditKey).status, 'applied');
        const now = await db.getScholarshipAward(award.id);
        failWithdraw = 1;
        const ended = (await x.withdrawAward(await user('fin'), award.id, { version: now.version, reason: 'left' }, { prove: w.prove })).award;
        assert.equal(ended.status, 'withdrawn');
        assert.equal(credits.get(award.creditKey).status, 'applied');
        await x.closeDue();
        assert.equal(credits.get(award.creditKey).status, 'withdrawn');
        assert.equal((await db.getScholarshipAward(award.id)).creditStatus, 'withdrawn');
      } finally {
        failWithdraw = 0;
        fc.dropCreditSink();
      }
    });

    const raceAt = async (who, action) => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted(who, c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 70);
      await decide('rev1', k.id);
      const real = x.guard;
      let once = true;
      x.guard = async (kc, opts) => {
        await real(kc, opts);
        if (once && opts.action === action) {
          once = false;
          await real(kc, { ...opts, action: 'approve', user: await user('fin') });
        }
      };
      try {
        await decide('fin', k.id, action, 'RACE-NOTE');
      } finally {
        x.guard = real;
      }
      return { c, a, k };
    };

    await check('scholarship fixes 3a: a return that wins over a finance approval ends the award it made, clears it from the application, and the resubmitted application can be awarded again', async () => {
      const { a, k } = await raceAt('student2', 'return');
      assert.equal((await db.getCase(k.id)).status, 'returned');
      const back = await db.getScholarshipApplication(a.id);
      assert.equal(back.status, 'returned');
      assert.equal(back.awardId, null);
      const old = (await db.listScholarshipAwards({ applicationId: a.id, limit: 5 }));
      assert.deepEqual(old.map((x2) => x2.status), ['withdrawn']);
      assert.ok(w.audits.some((e) => e.action === 'scholarship_award_withdrawn' && e.name.startsWith(old[0].id)));
      await x.submit(await user('student2'), a.id, { version: back.version });
      await score('rev1', a.id, 75);
      await decide('rev1', k.id);
      await decide('fin', k.id);
      const now = await db.getScholarshipApplication(a.id);
      assert.equal(now.status, 'awarded');
      const active = await db.listScholarshipAwards({ applicationId: a.id, status: 'active', limit: 5 });
      assert.equal(active.length, 1);
      assert.equal(now.awardId, active[0].id);
    });

    await check('scholarship fixes 3b: a reject that wins over a finance approval leaves no award on the not awarded application', async () => {
      const { a } = await raceAt('student3', 'reject');
      const now = await db.getScholarshipApplication(a.id);
      assert.equal(now.status, 'not_awarded');
      assert.equal(now.awardId, null);
      assert.equal(await db.countScholarshipAwards({ applicationId: a.id, status: 'active' }), 0);
    });

    await check('scholarship fixes 3c: with a finance step that needs every holder, the award is made only by the last approval and another holder may still reject', async () => {
      const crypto = require('node:crypto');
      if (!ids.fin2) {
        ids.fin2 = (await db.createUser({
          studentId: `sf${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Finance Two', faculty: '', passwordHash: 'x', role: 'staff',
          orgUnitId: w.units.fac.id, roles: [{ roleId: 'sch_award', scopeUnitId: w.units.fac.id }],
        })).id;
        await w.access.reload(db);
        await require('../lib/grant-keeper').confirmHolders(db);
        await w.access.reload(db);
      }
      const atFinance = async (who) => {
        const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
        const a = await submitted(who, c);
        const k = await caseOf(a.id);
        await score('rev1', a.id, 70);
        await decide('rev1', k.id);
        let cur = await db.getCase(k.id);
        const steps = cur.steps.map((s) => (s.stepId === 'finance' ? { ...s, mode: 'all' } : s));
        await db.updateCase(k.id, { steps }, { expectedUpdatedAt: cur.updatedAt });
        cur = await db.getCase(k.id);
        assert.deepEqual(cur.steps.find((s) => s.stepId === 'finance').assignees.sort(), [ids.fin, ids.fin2].sort());
        return { a, k };
      };
      const one = await atFinance('student2');
      await decide('fin', one.k.id);
      assert.equal((await db.getScholarshipApplication(one.a.id)).status, 'submitted');
      assert.equal(await db.countScholarshipAwards({ applicationId: one.a.id }), 0);
      await decide('fin2', one.k.id, 'reject', 'no budget');
      assert.equal((await db.getCase(one.k.id)).status, 'rejected');
      assert.equal((await db.getScholarshipApplication(one.a.id)).status, 'not_awarded');
      const two = await atFinance('student3');
      await decide('fin', two.k.id);
      await decide('fin2', two.k.id);
      assert.equal((await db.getCase(two.k.id)).status, 'approved');
      assert.equal((await db.getScholarshipApplication(two.a.id)).status, 'awarded');
      assert.equal(await db.countScholarshipAwards({ applicationId: two.a.id, status: 'active' }), 1);
    });

    await check('scholarship fixes 4: a held student cannot cancel the application case through the workflow; the job still withdraws it when the call is cancelled', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      w.access.useHolds((u) => (u && u.id === ids.student2 ? Date.now() + 3600e3 : 0));
      try {
        await refused(engine.cancel(k.id, ids.student2), 'not_found', 404);
        assert.equal((await db.getCase(k.id)).status, 'pending');
        assert.equal((await db.getScholarshipApplication(a.id)).status, 'submitted');
        assert.equal((await engine.view(k.id, await user('student2'))).can.cancel, false);
        const cur = await db.getScholarshipCall(c.id);
        await x.callAction(await user('mgr'), c.id, 'cancel', { version: cur.version });
        await x.closeDue();
        assert.equal((await db.getCase(k.id)).status, 'cancelled');
        assert.equal((await db.getScholarshipApplication(a.id)).status, 'withdrawn');
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('scholarship fixes 5: a new committee takes over the applications already waiting: the new member sees the case in the inbox and decides it, the removed one no longer does', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1, ids.rev2] });
      const a = await submitted('student3', c);
      const k = await caseOf(a.id);
      const cur = await db.getScholarshipCall(c.id);
      await x.updateCall(await user('mgr'), c.id, { version: cur.version, committeeIds: [ids.rev3], minReviews: 1 });
      const step = (await db.getCase(k.id)).steps.find((s) => s.stepId === 'committee');
      assert.deepEqual(step.assignees, [ids.rev3]);
      assert.ok((await engine.inbox(await user('rev3'), {})).items.some((i) => i.id === k.id));
      assert.equal((await engine.inbox(await user('rev1'), {})).items.some((i) => i.id === k.id), false);
      await score('rev3', a.id, 66);
      await decide('rev3', k.id);
      assert.equal((await db.getCase(k.id)).steps.find((s) => s.stepId === 'finance').status, 'active');
    });

    await check('scholarship fixes 6: an award ended before the announcement gives the student no notice', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 70);
      await decide('rev1', k.id);
      await decide('fin', k.id);
      const award = (await db.listScholarshipAwards({ applicationId: a.id, status: 'active', limit: 1 }))[0];
      await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'error' }, { prove: w.prove });
      const notes = await x.noticesFor(await user('student2'), since());
      assert.equal(notes.some((n) => n.kind === 'scholarship_award_ended' && n.href.includes(a.id)), false);
    });

    await check('scholarship fixes 7: the same idempotency key with another code is refused, two identical requests at once make one call, and a replay outside the manager scope is 404', async () => {
      const crypto = require('node:crypto');
      const base = {
        unitId: w.units.fac.id, name: { en: 'Idem', th: 'Idem' }, kind: 'grant', amountSatang: 1000, awards: 1, opensOn: w.isoDay(-1), closesOn: w.isoDay(10), committeeIds: [ids.rev1], minReviews: 1,
      };
      const key = crypto.randomUUID();
      const made = (await x.createCall(await user('mgr'), { ...base, code: 'IDEM-A1', idemKey: key })).call;
      await refused(x.createCall(await user('mgr'), { ...base, code: 'IDEM-A2', idemKey: key }), 'idempotency_mismatch', 409);
      assert.equal(made.code, 'IDEM-A1');
      const twin = crypto.randomUUID();
      const both2 = await Promise.all([x.createCall(await user('mgr'), { ...base, code: 'IDEM-C1', idemKey: twin + 'c' }), x.createCall(await user('mgr'), { ...base, code: 'IDEM-C1', idemKey: twin + 'c' })].map((p) => p.catch((e) => e)));
      assert.ok(both2.every((r) => r.call), JSON.stringify(both2.map((r) => r.code || 'ok')));
      assert.equal(both2[0].call.id, both2[1].call.id);
      const multi = (await db.createUser({
        studentId: `sm${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Manager Two Units', faculty: '', passwordHash: 'x', role: 'staff',
        orgUnitId: w.units.fac.id, roles: [{ roleId: 'sch_manage', scopeUnitId: w.units.fac.id }, { roleId: 'sch_manage', scopeUnitId: w.units.fac2.id }],
      })).id;
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const farKey = crypto.randomUUID();
      await x.createCall(await user(multi), { ...base, unitId: w.units.fac2.id, committeeIds: [ids.revFar], code: 'IDEM-D1', idemKey: farKey });
      await db.updateUser(multi, { roles: [{ roleId: 'sch_manage', scopeUnitId: w.units.fac.id }] });
      await w.access.reload(db);
      await refused(x.createCall(await user(multi), { ...base, unitId: w.units.fac2.id, committeeIds: [ids.revFar], code: 'IDEM-D1', idemKey: farKey }), 'not_found', 404);
    });

    await check('scholarship fixes 8: a tuition award in another currency than the fees currency is paid outside Scholaryx, not as a fee credit', async () => {
      useSink();
      const before = w.settings.get();
      try {
        const c = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
        assert.equal(c.currency, 'THB');
        w.settings.saveOverrides({ ...before, fees: { ...(before.fees || {}), currency: 'USD' } });
        const a = await submitted('student3', c);
        const k = await caseOf(a.id);
        await score('rev1', a.id, 70);
        await decide('rev1', k.id);
        await decide('fin', k.id);
        const award = (await db.listScholarshipAwards({ applicationId: a.id, status: 'active', limit: 1 }))[0];
        assert.equal(award.payout, 'outside');
        assert.equal(credits.has(`sch|${award.id}`), false);
      } finally {
        w.settings.saveOverrides(before);
        fc.dropCreditSink();
      }
    });

    await check('scholarship fixes 9: the committee picker finds reviewers of the unit even when hundreds of reviewers elsewhere come first by name', async () => {
      const crypto = require('node:crypto');
      for (let i = 0; i < 205; i += 1) {
        await db.createUser({
          studentId: `sx${i}${crypto.randomBytes(2).toString('hex')}`, email: `sx${i}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `Aaa Far Reviewer ${String(i).padStart(3, '0')}`, faculty: '',
          passwordHash: 'x', role: 'staff', orgUnitId: w.units.fac2.id, roles: [{ roleId: 'sch_review', scopeUnitId: w.units.fac2.id }],
        });
      }
      await w.access.reload(db);
      const got = await x.reviewers(await user('mgr'), q({ unitId: w.units.fac.id }));
      assert.ok(got.items.some((i) => i.id === ids.rev1), JSON.stringify(got.items.slice(0, 3)));
    });

    await check('scholarship fixes 11: an announced call cannot be cancelled', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 20);
      await decide('rev1', k.id, 'reject', 'no');
      let cur = await db.getScholarshipCall(c.id);
      await x.callAction(await user('mgr'), c.id, 'announce', { version: cur.version });
      cur = await db.getScholarshipCall(c.id);
      await refused(x.callAction(await user('mgr'), c.id, 'cancel', { version: cur.version }), 'call_changed', 409);
      assert.equal((await db.getScholarshipCall(c.id)).status, 'announced');
    });

    await check('scholarship fixes 10: a manager who also applied finds no trace of the own application in totals, awards or the report', async () => {
      const crypto = require('node:crypto');
      const dual = (await db.createUser({
        studentId: `sd${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Student Manager', faculty: '', passwordHash: 'x', role: 'student',
        orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }, { roleId: 'sch_manage', scopeUnitId: w.units.fac.id }, { roleId: 'sch_award', scopeUnitId: w.units.fac.id }],
      })).id;
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted(dual, c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 90);
      await decide('rev1', k.id);
      await decide('fin', k.id);
      const me = await user(dual);
      const apps = await x.callApplications(me, c.id, q({ status: 'awarded' }));
      assert.deepEqual([apps.items.length, apps.total], [0, 0]);
      const awards = await x.officeAwards(me, q({ callId: c.id }));
      assert.deepEqual([awards.items.length, awards.total], [0, 0]);
      const report = await x.report(me, q());
      assert.equal(report.rows.some((r) => r.callId === c.id), false);
    });

    await check('scholarship fixes 12: an application sent at 01:30 Bangkok time shows that local day in the case details and the export', async () => {
      const realClock = x.clock;
      x.clock = () => Date.parse('2027-01-09T18:30:00.000Z');
      try {
        const c = await open({ minReviews: 1, committeeIds: [ids.rev1], opensOn: '2026-11-01', closesOn: '2027-02-01' });
        const a = await submitted('student2', c);
        const k = await caseOf(a.id);
        const types = require('../../server/lib/workflow').types;
        const rows = types.get(k.type).describe(k);
        assert.equal(rows.find((r) => r.label.en === 'Submitted on').value, '2027-01-10');
        const I = require('../../server/lib/imports');
        const out = await I.getType('scholarship-applications').exportRows({ db, user: await user('mgr'), access: w.access, settings: w.settings, state: {} }, new URLSearchParams());
        const sid = (await user('student2')).studentId;
        assert.equal(out.find((r) => r.student_number === sid && r.call_code === c.code).submitted_on, '2027-01-10');
      } finally {
        x.clock = realClock;
      }
    });

    await check('scholarship fixes 15a: a committee member without the manage right lists the calls to score, and the waiting count holds only applications at the committee step', async () => {
      await db.updateUser(ids.student2, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      try {
        const c = await open({ minReviews: 1, committeeIds: [ids.rev2], advisorStep: true });
        const atAdvisor = await submitted('student2', c);
        const from = new Date(Date.now() - 2 * 86400e3).toISOString();
        const count = async () => {
          const n = (await x.noticesFor(await user('rev2'), from)).find((y) => y.kind === 'scholarship_reviews_waiting');
          return n ? Number(n.title.en.split(': ')[1]) : 0;
        };
        const listed = await x.officeCalls(await user('rev2'), q({ status: 'open' }));
        assert.ok(listed.items.some((i) => i.id === c.id));
        assert.ok(!JSON.stringify(listed.items).includes('"committee"'));
        const before = await count();
        await decide('teacher', (await caseOf(atAdvisor.id)).id);
        assert.equal(await count(), before + 1);
        await refused(x.officeCalls(await user('teacher'), q()), 'forbidden', 403);
      } finally {
        await db.updateUser(ids.student2, { advisorId: null, advisorRecords: null });
      }
    });

    await check('scholarship fixes 16: the report is paged by call and each row carries the call code and currency', async () => {
      const all = await x.report(await user('mgr'), q({ limit: 200 }));
      assert.ok(all.total >= 3);
      assert.ok(all.rows.length > 0 && all.rows.every((r) => r.code && r.currency === 'THB'));
      const page = await x.report(await user('mgr'), q({ limit: 2, offset: 1 }));
      assert.equal(page.total, all.total);
      assert.ok(new Set(page.rows.map((r) => r.callId)).size <= 2);
      assert.ok(page.rows.every((r) => all.rows.some((y) => y.callId === r.callId && y.status === r.status && y.count === r.count)));
    });

    await check('scholarship fixes 14: cancelling a call withdraws its applications at once, and an application of a cancelled call never counts toward maxOpen', async () => {
      const one = await fresh();
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted(one, c);
      const cur = await db.getScholarshipCall(c.id);
      await x.callAction(await user('mgr'), c.id, 'cancel', { version: cur.version });
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'withdrawn');
      assert.equal((await caseOf(a.id)).status, 'cancelled');
      x.saveSettings('scholarships', { ...x.config(), maxOpen: 1 });
      try {
        const gone = await open({ minReviews: 1, committeeIds: [ids.rev1] });
        await submitted(one, gone);
        const g = await db.getScholarshipCall(gone.id);
        await db.saveScholarshipCall({ ...g, status: 'cancelled' }, { expectedVersion: g.version });
        const next = await open({ minReviews: 1, committeeIds: [ids.rev1] });
        const b = await submitted(one, next);
        assert.equal(b.status, 'submitted');
      } finally {
        x.saveSettings('scholarships', { ...x.config(), maxOpen: 3 });
      }
    });

    await check('scholarship fixes 17: the call import refuses an amount with a tab inside, rechecks the unit scope at commit, and a code taken after the preview skips only that row', async () => {
      const I = require('../../server/lib/imports');
      const type = I.getType('scholarship-calls');
      const ctx = { db, user: await user('mgr'), access: w.access, settings: w.settings, state: {} };
      await type.prepare(ctx);
      const row = (code, amount = '1000') => ({
        code, name_en: 'Imported', name_th: '', sponsor: '', kind: 'grant', amount, awards: 2, opens_on: w.isoDay(1), closes_on: w.isoDay(20), term: '', unit: 'ex-faculty',
      });
      assert.ok((await type.parseRow(row('IMP-TAB', '1\t000'), ctx)).errors);
      assert.deepEqual(await type.unitsOf((await type.parseRow(row('IMP-U1'), ctx)).value, ctx), [w.units.fac.id]);
      const a = (await type.parseRow(row('IMP-A1'), ctx)).value;
      const b = (await type.parseRow(row('IMP-B1'), ctx)).value;
      const taken = await newCall({ code: 'IMP-B1' });
      assert.equal(taken.code, 'IMP-B1');
      const out = await type.commit([{ line: 2, value: a }, { line: 3, value: b }], ctx);
      assert.equal(out.created, 1);
      assert.deepEqual(out.errors, [{ line: 3, column: 'code', code: 'code_taken' }]);
      assert.equal(await db.countScholarshipCalls({ code: 'IMP-A1' }), 1);
    });

    await check('scholarship fixes 18: scores kept from twenty removed members never block a current member from scoring', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student3', c);
      const cur = await db.getScholarshipApplication(a.id);
      const old = Array.from({ length: 20 }, (_, i) => ({ by: `gone_member_${i}`, score: 50, note: '', at: new Date().toISOString() }));
      await db.saveScholarshipApplication({ ...cur, reviews: old }, { expectedVersion: cur.version });
      const k = await caseOf(a.id);
      const now = await db.getScholarshipApplication(a.id);
      await db.updateCase(k.id, { payload: { ...k.payload, version: now.version } }, { expectedUpdatedAt: k.updatedAt });
      const r = await score('rev1', a.id, 81);
      assert.equal(r.application.myScore, 81);
      assert.equal((await db.getScholarshipApplication(a.id)).reviews.length, 21);
    });

    await check('scholarship fixes Q1: the GPAX a student agreed to share reaches live committee members only, never the manager or finance', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1], eligibility: { showGpax: true } });
      const who = await fresh();
      const d = await w.draft(who, c, { shareGpax: true });
      await x.submit(await user(who), d.id, { version: d.version });
      const member = await x.officeApplication(await user('rev1'), d.id);
      assert.equal('gpax' in member, true);
      for (const who of ['mgr', 'fin']) assert.equal('gpax' in await x.officeApplication(await user(who), d.id), false, who);
    });

    await check('scholarship fixes not sure 2: a call cannot be made for an inactive unit or list one in its eligibility, also by import; a unit that became inactive later does not block editing', async () => {
      const crypto = require('node:crypto');
      const { newUnitId } = require('../../server/lib/org');
      const gone = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: w.units.fac.id, code: 'sch-gone', name: { en: 'Gone', th: 'Gone' }, subtype: '', siteCode: '', active: false, sort: 9 });
      const later = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: w.units.fac.id, code: 'sch-later', name: { en: 'Later', th: 'Later' }, subtype: '', siteCode: '', active: true, sort: 9 });
      await w.access.reload(db);
      await refused(newCall({ unitId: gone.id }), 'invalid_fields', 400);
      await refused(newCall({ eligibility: { unitIds: [gone.id] } }), 'invalid_fields', 400);
      const made = await newCall({ eligibility: { unitIds: [later.id] }, code: `NS${crypto.randomBytes(2).toString('hex').toUpperCase()}` });
      await db.updateOrgUnit(later.id, { active: false });
      await w.access.reload(db);
      const edited = (await x.updateCall(await user('mgr'), made.id, { version: made.version, sponsor: 'Still fine', eligibility: { unitIds: [later.id] } })).call;
      assert.equal(edited.sponsor, 'Still fine');
      await refused(x.updateCall(await user('mgr'), made.id, { version: edited.version, eligibility: { unitIds: [later.id, gone.id] } }), 'invalid_fields', 400);
      const I = require('../../server/lib/imports');
      const type = I.getType('scholarship-calls');
      const ctx = { db, user: await user('mgrRoot'), access: w.access, settings: w.settings, state: {} };
      await type.prepare(ctx);
      const r = await type.parseRow({ code: 'NS-IMP', name_en: 'x', name_th: '', sponsor: '', kind: 'grant', amount: '10', awards: 1, opens_on: w.isoDay(1), closes_on: w.isoDay(9), term: '', unit: 'sch-gone' }, ctx);
      assert.deepEqual(r.errors, [{ column: 'unit', code: 'unknown_reference' }]);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { scholarshipFixChecks };
