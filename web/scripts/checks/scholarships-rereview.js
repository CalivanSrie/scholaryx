'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { scholarshipWorld } = require('./scholarships');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function scholarshipRereviewChecks({ check, root }) {
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, decide, refused, open, submitted, caseOf, score, mails, engine } = w;
  x.log = { warn() {}, log() {}, error() {} };
  const people = async (n, label = 'Rereview Student') => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      out.push((await db.createUser({
        studentId: `rr${crypto.randomBytes(4).toString('hex')}`, email: `${crypto.randomBytes(5).toString('hex')}@example.org`, name: `${label} ${i}`, faculty: '', passwordHash: 'x', role: 'student',
        orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }],
      })).id);
    }
    await w.access.reload(db);
    return out;
  };
  const staff = async (label, roles) => {
    const id = (await db.createUser({
      studentId: `rs${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff',
      orgUnitId: w.units.fac.id, roles,
    })).id;
    await w.access.reload(db);
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };
  const awardOf = async (applicationId) => (await db.listScholarshipAwards({ applicationId, limit: 1 }))[0];
  const setSteps = async (caseId, change) => {
    const cur = await db.getCase(caseId);
    await db.updateCase(caseId, { steps: change(cur.steps.map((s) => ({ ...s }))) }, { expectedUpdatedAt: cur.updatedAt });
  };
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
  const atFinance = async (over = {}) => {
    const [who] = await people(1);
    const c = await open({ minReviews: 1, committeeIds: [ids.rev1], ...over });
    const a = await submitted(who, c);
    const k = await caseOf(a.id);
    await score('rev1', a.id, 70);
    await decide('rev1', k.id);
    return { who, c, a, k };
  };
  const announce = async (c) => x.callAction(await user('mgr'), c.id, 'announce', { version: (await db.getScholarshipCall(c.id)).version });
  try {
    await check('scholarship re-review 1: before the announcement the student’s case view carries no effect key or retry that tells the outcome', async () => {
      for (const action of ['approve', 'reject']) {
        const { who, c, a, k } = await atFinance();
        await decide('fin', k.id, action, action === 'reject' ? 'no budget' : '');
        assert.notEqual((await db.getCase(k.id)).status, 'pending');
        const v = await engine.view(k.id, await user(who));
        assert.equal(v.status, 'pending');
        assert.equal(v.effect, null);
        assert.equal(v.can.retry, false);
        const text = JSON.stringify(v);
        for (const bad of ['approved', 'rejected', ':approved', ':rejected']) assert.ok(!text.includes(bad), `${action}: ${bad}`);
        const cur = await db.getScholarshipCall(c.id);
        await x.callAction(await user('mgr'), c.id, 'announce', { version: cur.version });
        const after = await engine.view(k.id, await user(who));
        assert.ok(after.effect && after.effect.state === 'done', action);
        assert.ok(a.id);
      }
    });

    await check('scholarship re-review 2a: an award ended while its credit is granted keeps the credit key when the credit cannot be withdrawn yet, so the hourly job withdraws it', async () => {
      useSink();
      try {
        const { a, k, c } = await atFinance({ kind: 'tuition', termId: '2569-2' });
        onGrant = async () => {
          const made = await awardOf(a.id);
          await x.withdrawAward(await user('fin'), made.id, { version: made.version, reason: 'error' }, { prove: w.prove });
          failWithdraw = 1;
        };
        await decide('fin', k.id);
        await announce(c);
        const award = await awardOf(a.id);
        const key = `sch|${award.id}`;
        assert.equal(award.status, 'withdrawn');
        assert.equal(credits.get(key).status, 'applied');
        assert.equal(award.creditKey, key);
        await x.closeDue();
        assert.equal(credits.get(key).status, 'withdrawn');
        assert.equal((await db.getScholarshipAward(award.id)).creditStatus, 'withdrawn');
      } finally {
        onGrant = null;
        failWithdraw = 0;
        fc.dropCreditSink();
      }
    });

    await check('scholarship re-review 2b: an award ended while its credit is granted and fees are switched off is settled once fees are back on', async () => {
      useSink();
      try {
        const { a, k, c } = await atFinance({ kind: 'tuition', termId: '2569-2' });
        onGrant = async () => {
          const made = await awardOf(a.id);
          await x.withdrawAward(await user('fin'), made.id, { version: made.version, reason: 'error' }, { prove: w.prove });
          w.off.add('fees');
        };
        try {
          await decide('fin', k.id);
          await announce(c);
        } finally {
          w.off.delete('fees');
        }
        const award = await awardOf(a.id);
        const key = `sch|${award.id}`;
        assert.equal(award.status, 'withdrawn');
        assert.equal(award.creditKey, key);
        await x.closeDue();
        assert.equal(credits.get(key).status, 'withdrawn');
      } finally {
        onGrant = null;
        w.off.delete('fees');
        fc.dropCreditSink();
      }
    });

    await check('scholarship re-review 2c: a credit granted before its key was saved is still withdrawn when the award ends while fees are off', async () => {
      useSink();
      try {
        const { a, k, c } = await atFinance({ kind: 'tuition', termId: '2569-2' });
        await decide('fin', k.id);
        await announce(c);
        let award = await awardOf(a.id);
        const key = award.creditKey;
        assert.equal(credits.get(key).status, 'applied');
        award = await db.saveScholarshipAward({ id: award.id, payout: 'outside', creditKey: null, creditStatus: null }, { expectedVersion: award.version });
        w.off.add('fees');
        try {
          await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove });
        } finally {
          w.off.delete('fees');
        }
        await x.closeDue();
        assert.equal(credits.get(key).status, 'withdrawn');
        assert.equal((await db.getScholarshipAward(award.id)).creditStatus, 'withdrawn');
      } finally {
        w.off.delete('fees');
        fc.dropCreditSink();
      }
    });

    await check('scholarship re-review 2d: an ended tuition award that never had a credit leaves the job’s list after one pass', async () => {
      useSink();
      try {
        const { a, k } = await atFinance({ kind: 'tuition', termId: '2569-2' });
        w.off.add('fees');
        try {
          await decide('fin', k.id);
        } finally {
          w.off.delete('fees');
        }
        const award = await awardOf(a.id);
        assert.equal(award.payout, 'outside');
        await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove });
        await x.closeDue();
        const open2 = await db.listScholarshipAwards({ status: ['withdrawn', 'declined'], creditOpen: true, limit: 200 });
        assert.equal(open2.some((y) => y.id === award.id), false);
        assert.equal((await db.getScholarshipAward(award.id)).creditStatus, null);
        assert.equal(credits.has(`sch|${award.id}`), false);
      } finally {
        w.off.delete('fees');
        fc.dropCreditSink();
      }
    });

    await check('scholarship re-review 6a: with an optional step moved after finance and no award left, the finance approval is refused with awards_full instead of closing the case', async () => {
      const first = await atFinance({ awards: 1 });
      await decide('fin', first.k.id);
      assert.equal((await db.getScholarshipApplication(first.a.id)).status, 'awarded');
      const [who] = await people(1);
      const a = await submitted(who, first.c);
      const k = await caseOf(a.id);
      await score('rev1', a.id, 70);
      await decide('rev1', k.id);
      await setSteps(k.id, (steps) => {
        const advisor = { ...steps.find((s) => s.stepId === 'advisor'), status: 'waiting', doneAt: null };
        return [...steps.filter((s) => s.stepId !== 'advisor'), advisor];
      });
      await refused(decide('fin', k.id), 'awards_full', 409);
      assert.equal((await db.getCase(k.id)).status, 'pending');
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'submitted');
    });

    await check('scholarship re-review 6b: with a finance step that needs every holder, a holder added while an approval retries no longer wedges the case', async () => {
      const fin2 = await staff('Finance Rereview', [{ roleId: 'sch_award', scopeUnitId: w.units.fac.id }]);
      const run = async (last) => {
        const { a, k } = await atFinance();
        await setSteps(k.id, (steps) => steps.map((s) => (s.stepId === 'finance' ? { ...s, mode: 'all', assignees: [ids.fin] } : s)));
        const real = x.guard;
        let once = true;
        x.guard = async (kc, opts) => {
          await real(kc, opts);
          if (once) {
            once = false;
            await setSteps(k.id, (steps) => steps.map((s) => (s.stepId === 'finance' ? { ...s, assignees: [ids.fin, fin2] } : s)));
          }
        };
        try {
          await decide('fin', k.id);
        } finally {
          x.guard = real;
        }
        assert.equal((await db.getCase(k.id)).status, 'pending');
        await decide(fin2, k.id, last, last === 'approve' ? '' : 'no budget');
        return { a, k };
      };
      const one = await run('approve');
      assert.equal((await db.getCase(one.k.id)).status, 'approved');
      assert.equal((await db.getScholarshipApplication(one.a.id)).status, 'awarded');
      assert.equal(await db.countScholarshipAwards({ applicationId: one.a.id, status: 'active' }), 1);
      const two = await run('reject');
      assert.equal((await db.getCase(two.k.id)).status, 'rejected');
      assert.equal((await db.getScholarshipApplication(two.a.id)).status, 'not_awarded');
      assert.equal(await db.countScholarshipAwards({ applicationId: two.a.id, status: 'active' }), 0);
    });

    await check('scholarship re-review 3: a minReviews-only edit moves no case; a committee change moves a bounded first batch at once and the hourly job moves the rest with the newest committee, retrying a failed case', async () => {
      const real = engine.refresh;
      let calls = 0;
      let failNext = false;
      engine.refresh = async (...args) => {
        calls += 1;
        if (failNext) {
          failNext = false;
          throw new Error('database busy');
        }
        return real(...args);
      };
      try {
        const c = await open({ minReviews: 1, committeeIds: [ids.rev1, ids.rev2], awards: 100 });
        const students = await people(55);
        const apps = [];
        for (const s of students) apps.push(await submitted(s, c));
        let cur = await db.getScholarshipCall(c.id);
        calls = 0;
        await x.updateCall(await user('mgr'), c.id, { version: cur.version, minReviews: 2 });
        assert.equal(calls, 0);
        const before = await db.getScholarshipCall(c.id);
        calls = 0;
        await x.updateCall(await user('mgr'), c.id, { version: before.version, committeeIds: [ids.rev3], minReviews: 1 });
        assert.ok(calls > 0 && calls <= 50, `inline ${calls}`);
        const moved = async () => {
          let n = 0;
          for (const a of apps) {
            const k = await caseOf(a.id);
            if (JSON.stringify(k.context.committee) === JSON.stringify([ids.rev3]) && JSON.stringify(k.steps.find((s) => s.stepId === 'committee').assignees) === JSON.stringify([ids.rev3])) n += 1;
          }
          return n;
        };
        assert.ok((await moved()) < 55);
        failNext = true;
        await x.closeDue();
        assert.ok((await moved()) < 55);
        await x.closeDue();
        assert.equal(await moved(), 55);
        await x.syncCommittee(before);
        assert.equal(await moved(), 55);
        cur = await db.getScholarshipCall(c.id);
        assert.deepEqual(cur.committeeIds, [ids.rev3]);
      } finally {
        engine.refresh = real;
      }
    });

    await check('scholarship re-review 4: removing the only member still to decide a committee step that needs every member moves the case on to finance', async () => {
      const [who] = await people(1);
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1, ids.rev2] });
      const a = await submitted(who, c);
      const k = await caseOf(a.id);
      await setSteps(k.id, (steps) => steps.map((s) => (s.stepId === 'committee' ? { ...s, mode: 'all' } : s)));
      await score('rev1', a.id, 70);
      await decide('rev1', k.id);
      assert.equal((await db.getCase(k.id)).steps.find((s) => s.stepId === 'committee').status, 'active');
      const cur = await db.getScholarshipCall(c.id);
      await x.updateCall(await user('mgr'), c.id, { version: cur.version, committeeIds: [ids.rev1], minReviews: 1 });
      const now = await db.getCase(k.id);
      const committee = now.steps.find((s) => s.stepId === 'committee');
      assert.equal(committee.status, 'done');
      assert.equal(Boolean(committee.stuck), false);
      assert.equal(now.steps.find((s) => s.stepId === 'finance').status, 'active');
      await decide('fin', k.id);
      assert.equal((await db.getCase(k.id)).status, 'approved');
    });

    await check('scholarship re-review 5: a manager of one unit who sits on a committee in another unit finds that call in the review list', async () => {
      const both = await staff('Manager And Reviewer', [{ roleId: 'sch_manage', scopeUnitId: w.units.fac2.id }, { roleId: 'sch_review', scopeUnitId: w.units.fac.id }]);
      const c = await open({ minReviews: 1, committeeIds: [both] });
      const managed = await x.officeCalls(await user(both), q({ status: 'open' }));
      assert.equal(managed.items.some((i) => i.id === c.id), false);
      const review = await x.officeCalls(await user(both), q({ status: 'open', committee: 1 }));
      assert.ok(review.items.some((i) => i.id === c.id));
      await refused(x.officeCalls(await user('mgrFar'), q({ committee: 1 })), 'forbidden', 403);
      const page = require('node:fs').readFileSync(require('node:path').join(root, 'public', 'js', 'pages', 'scholarships-office-review.js'), 'utf8');
      assert.ok(page.includes('committee=1'));
    });

    await check('scholarship re-review 7: an award rolled back before the announcement gives no award-ended notice after it', async () => {
      const { who, c, a, k } = await atFinance();
      await decide('fin', k.id);
      const award = await awardOf(a.id);
      await x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'error' }, { prove: w.prove });
      await pause(5);
      const cur = await db.getScholarshipCall(c.id);
      await x.callAction(await user('mgr'), c.id, 'announce', { version: cur.version });
      const notes = await x.noticesFor(await user(who), new Date(Date.now() - 3600e3).toISOString());
      assert.equal(notes.some((n) => n.kind === 'scholarship_award_ended'), false);
      assert.ok(notes.some((n) => n.kind === 'scholarship_result'));
    });

    await check('scholarship re-review 8: the waiting count asks only for scholarship cases', async () => {
      const realList = db.listCases;
      const seen = [];
      db.listCases = async (f) => {
        seen.push(f);
        return realList.call(db, f);
      };
      try {
        const [who] = await people(1);
        await submitted(who, await open({ minReviews: 1, committeeIds: [ids.rev2] }));
        await x.noticesFor(await user('rev2'), new Date(Date.now() - 2 * 86400e3).toISOString());
      } finally {
        db.listCases = realList;
      }
      const asked = seen.filter((f) => f && Array.isArray(f.assignee));
      assert.ok(asked.length > 0);
      assert.ok(asked.every((f) => f.type === x.TYPE), JSON.stringify(asked));
    });

    await check('scholarship re-review 16: the report counts are read for one page of calls only, and the total is the number of calls', async () => {
      const realCounts = db.scholarshipCounts;
      const seen = [];
      db.scholarshipCounts = async (f) => {
        seen.push(f);
        return realCounts.call(db, f);
      };
      try {
        const page = await x.report(await user('mgr'), q({ limit: 2, offset: 1 }));
        assert.ok(seen.length > 0 && seen.every((f) => Array.isArray(f.callIds) && f.callIds.length <= 2), JSON.stringify(seen));
        const scope = x.scopeOf(await user('mgr'), ['scholarships.manage']);
        assert.equal(page.total, await db.countScholarshipCalls(scope ? { unitIds: scope } : {}));
        assert.ok(new Set(page.rows.map((r) => r.callId)).size <= 2);
      } finally {
        db.scholarshipCounts = realCounts;
      }
    });

    await check('scholarship re-review Q1: a scholarship case with nobody to decide sends no mail; the workflow manager still gets the stuck notice', async () => {
      const [who] = await people(1);
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const rev = await db.findUserById(ids.rev1);
      await db.updateUser(ids.rev1, { roles: [] });
      await w.access.reload(db);
      try {
        const from = mails.length;
        const a = await submitted(who, c);
        const k = await caseOf(a.id);
        assert.ok(k.steps.find((s) => s.stepId === 'committee').stuck);
        assert.deepEqual(mails.slice(from).filter((m) => m.text.includes(k.id)), []);
        const notes = await engine.notificationsFor(await user('admin'), Date.now() - 3600e3);
        assert.ok(notes.some((n) => n.kind === 'case_stuck' && n.caseId === k.id));
      } finally {
        await db.updateUser(ids.rev1, { roles: rev.roles });
        await w.access.reload(db);
      }
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { scholarshipRereviewChecks };
