// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');
const { everyPoint, GONE } = require('./registration-one-step');

const key = () => crypto.randomUUID();
const hex = (n) => crypto.randomBytes(n).toString('hex');

async function moneyChecks({ check, root }) {
  const w = await require('./fees').feesWorld(root);
  const { x, db, ids, user, units, item, invoice, today, engine } = w;
  const settle = () => engine.runEffects();
  const caseState = async (id) => (id ? ((await db.getCase(id)) || { status: 'missing' }).status : null);
  const payments = async ({ inv }) => Promise.all((await db.listFeePayments({ invoiceId: inv.id, limit: 100 })).map(async (p) => [p.status, p.reason, await caseState(p.caseId)].join(' ')));
  const plans = async ({ inv }) => Promise.all((await db.listFeePlans({ invoiceId: inv.id, limit: 100 })).map(async (p) => [p.status, await caseState(p.caseId)].join(' ')));
  try {
    const it = await item('ONE1', 100000);
    const bill = async () => ({ inv: await invoice('student3', [{ itemId: it.id }]) });
    const cash = async (inv) => x.recordPayment(await user('collector'), { invoiceId: inv.id, amountSatang: 100000, channel: 'cash', paidOn: today, idemKey: key() });
    const parts = () => [{ dueOn: x.addDays(today, 10), amountSatang: 50000 }, { dueOn: x.addDays(today, 20), amountSatang: 50000 }];
    const plan = async (inv) => x.askPlan(await user('student3'), { invoiceId: inv.id, parts: parts(), reason: 'income', idemKey: key() });

    await check('one step: wherever the database goes away while a payment is recorded, the payment waits with its approval or there is neither', async () => {
      await everyPoint({ db, prepare: bill, act: ({ inv }) => cash(inv), look: payments });
    });

    await check('one step: taking a payment back closes its approval too', async () => {
      await everyPoint({
        db, look: payments, settle,
        prepare: async () => {
          const { inv } = await bill();
          return { inv, p: (await cash(inv)).payment };
        },
        act: async ({ p }) => x.withdrawPayment(await user('collector'), p.id, { version: p.version }),
      });
    });

    await check('one step: a bank file is saved with its payments and its approval or not at all', async () => {
      const batches = async (at) => [await payments(at), (await db.listFeeBatches({ limit: 5000 })).filter((b) => b.fileSha256 === at.sha).map((b) => b.status)];
      await everyPoint({
        db, look: batches,
        prepare: async () => ({ ...(await bill()), sha: hex(32) }),
        act: async ({ inv, sha }) => x.importBatch(await user('collector'), [{ line: 2, invoiceId: inv.id, studentId: ids.student3, unitId: units.dept.id, currency: 'THB', amountSatang: 100000, paidOn: today, reference: `ONE${hex(4)}` }], sha),
      });
    });

    await check('one step: an instalment plan is asked for with its approval, and taken back with it', async () => {
      await x.saveConfig(await user('feeRoot'), { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      await everyPoint({ db, prepare: bill, act: ({ inv }) => plan(inv), look: plans });
      await everyPoint({
        db, look: plans, settle,
        prepare: async () => {
          const { inv } = await bill();
          return { inv, p: (await plan(inv)).plan };
        },
        act: async ({ p }) => x.cancelPlan(await user('student3'), p.id, { version: p.version }),
      });
    });

    await check('one step: the same payment sent again gives the first one, and a payment over the amount leaves no approval behind', async () => {
      const { inv } = await bill();
      const body = { invoiceId: inv.id, amountSatang: 60000, channel: 'cash', paidOn: today, idemKey: key() };
      const [a, b] = [await x.recordPayment(await user('collector'), body), await x.recordPayment(await user('collector'), body)];
      assert.equal(a.payment.id, b.payment.id);
      const before = (await db.listCases({ type: 'fees.payment', limit: 5000 })).length;
      await assert.rejects(x.recordPayment(await user('collector'), { ...body, idemKey: key() }), (e) => e.code === 'over_outstanding');
      assert.equal((await db.listCases({ type: 'fees.payment', limit: 5000 })).length, before);
      assert.equal((await db.listFeePayments({ invoiceId: inv.id, limit: 100 })).length, 1);
    });

    await check('one step: an adapter without saveTogether works as before and takes the payment back when the approval cannot be made', async () => {
      const kept = db.saveTogether;
      const create = db.createCase;
      db.saveTogether = undefined;
      try {
        const { inv } = await bill();
        db.createCase = async () => { throw new Error(GONE); };
        await assert.rejects(cash(inv), /went away/);
        assert.deepEqual(await payments({ inv }), ['rejected system missing']);
        db.createCase = create;
        await cash(inv);
        assert.deepEqual((await payments({ inv })).sort(), ['pending  pending', 'rejected system missing']);
      } finally {
        Object.assign(db, { saveTogether: kept, createCase: create });
      }
    });
  } finally {
    w.cleanup();
  }
}

async function requestChecks({ check, root }) {
  const s = await require('./scholarships').scholarshipWorld(root);
  try {
    const { db, x, user, open, draft, submitted, decide, caseOf } = s;
    const look = async ({ id }) => {
      const a = await db.getScholarshipApplication(id);
      const c = a.caseId ? await db.getCase(a.caseId) : null;
      return [a.status, Boolean(a.caseId), c ? [c.status, c.round, c.payload.version === a.version] : null];
    };
    const act = async ({ id }) => x.submit(await user('student'), id, { version: (await db.getScholarshipApplication(id)).version });
    const away = async () => {
      for (const a of await db.listScholarshipApplications({ studentId: s.ids.student, status: ['draft', 'submitted', 'returned'], limit: 100 })) await x.withdraw(await user('student'), a.id, { version: a.version });
    };
    await check('one step: a scholarship application is sent with its approval, also when it was returned before', async () => {
      await everyPoint({
        db, act, look,
        prepare: async () => {
          await away();
          return { id: (await draft('student', await open())).id };
        },
      });
      await everyPoint({
        db, act, look,
        prepare: async () => {
          await away();
          const a = await submitted('student', await open());
          await decide('rev1', (await caseOf(a.id)).id, 'return', 'please add details');
          assert.equal((await db.getScholarshipApplication(a.id)).status, 'returned');
          return { id: a.id };
        },
      });
    });
  } finally {
    s.sink.drop();
    s.cleanup();
  }

  const a = await require('./activities').activityWorld(root);
  try {
    const { db, x, user, day, ids } = a;
    const known = new Set();
    const look = async () => Promise.all((await db.listActivityClaims({ userId: ids.student, limit: 5000 })).filter((c) => !known.has(c.id)).map(async (c) => [c.status, Boolean(await db.getCase(c.caseId))].join(' ')));
    await check('one step: a claim of activity hours is sent with its approval', async () => {
      const { file: evidence } = await x.saveClaimFile(await user('student'), files.PDF.ok);
      await everyPoint({
        db, look,
        prepare: async () => {
          for (const c of await db.listActivityClaims({ userId: ids.student, limit: 5000 })) known.add(c.id);
          return { file: evidence };
        },
        act: async ({ file }) => x.createClaim(await user('student'), { category: 'sport', title: 'Race', organiser: 'Club', on: day(-2), minutes: 60, fileIds: [file.id], idemKey: key() }),
      });
    });
  } finally {
    a.cleanup();
  }

  const b = await require('./bookings').bookingWorld(root);
  try {
    const { db, x, user, day, ids, resource } = b;
    await check('one step: a booking holds its room together with its approval', async () => {
      await everyPoint({
        db,
        prepare: async () => ({ r: await resource('mgr', { requiresApproval: true, managerIds: [ids.mgr] }) }),
        act: async ({ r }) => x.book(await user('student'), { resourceId: r.id, date: day(3), start: '09:00', end: '10:00', purpose: 'Study' }),
        look: async ({ r }) => [await Promise.all((await db.listBookings({ resourceId: r.id, limit: 10 })).map(async (k) => [k.status, Boolean(await db.getCase(k.caseId))].join(' '))),
          (await db.busySlots({ resourceId: r.id, from: day(3), to: day(3) })).length],
      });
    });
  } finally {
    b.cleanup();
  }

  const n = await require('./internships').internshipWorld(root);
  try {
    const { db, x, user, ownApply, ids } = n;
    await check('one step: an internship application is sent with its approval', async () => {
      await everyPoint({
        db,
        prepare: async () => {
          for (const i of await db.listInternships({ studentId: ids.student, limit: 100 })) if (['draft', 'pending', 'returned'].includes(i.status)) await x.withdrawApplication(await user('student'), i.id, { version: i.version });
          return { i: await ownApply('student') };
        },
        act: async ({ i }) => x.submitApplication(await user('student'), i.id, { version: i.version }),
        look: async ({ i }) => {
          const now = await db.getInternship(i.id);
          return [now.status, now.caseId ? Boolean(await db.getCase(now.caseId)) : null];
        },
      });
    });
  } finally {
    n.cleanup();
  }

  const t = await require('./class-lists').t4World(root, 'os');
  try {
    const { db, user, ids, prove, flows } = t;
    const body = (version) => ({ version, institution: { name: 'Old University', country: 'TH' }, items: [{ from: { code: 'A1', name: 'Old A1', credits: 3, letter: 'B', term: '1/2023' }, to: 'TC101' }] });
    const open = async () => (await db.listTransferRequests({ userId: ids.student, status: ['draft', 'pending'], limit: 10 }));
    await check('one step: a request for credit transfer is sent with its approval, and one that an older version left without one can be taken back', async () => {
      await everyPoint({
        db,
        prepare: async () => {
          for (const r of await open()) await flows.transfer.withdraw(await user('student'), r.id);
          return { r: (await flows.transfer.saveDraft(await user('student'), body(0))).draft };
        },
        act: async ({ r }) => flows.transfer.submit(await user('student'), { version: r.version }, { prove }),
        look: async ({ r }) => {
          const now = await db.getTransferRequest(r.id);
          return [now.status, now.caseId ? Boolean(await db.getCase(now.caseId)) : null];
        },
      });
      for (const r of await open()) await flows.transfer.withdraw(await user('student'), r.id);
      const left = await db.saveTransferRequest({ id: `tr_${hex(9)}`, userId: ids.student, status: 'pending', caseId: `wf_${hex(12)}`, items: [], evidenceIds: [], institution: {}, source: 'student', createdBy: ids.student }, { expectedVersion: 0 });
      await flows.transfer.withdraw(await user('student'), left.id);
      assert.equal((await db.getTransferRequest(left.id)).status, 'withdrawn');
    });
  } finally {
    t.close();
  }
}

async function gradeOneStepChecks({ check, root }) {
  const w = await require('./grades-flow').gradeWorld(root);
  const { db, grades: g, engine, ids, user } = w;
  const prove = async () => {};
  const settle = () => engine.runEffects();
  let n = 0;
  const section = async () => {
    n += 1;
    const code = `ON${100 + n}`;
    await db.saveCourse({ code, name: { en: code, th: code }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
    return w.section(code);
  };
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const enter = async (s, letters) => {
    const v = await g.view(await user('teacher'), s.id);
    const items = Object.entries(letters).map(([who, given]) => ({ userId: ids[who], version: (v.entries.find((e) => e.userId === ids[who]) || { version: 0 }).version, ...given }));
    return g.saveEntries(await user('teacher'), s.id, { sheetVersion: v.sheet.version, items });
  };
  const send = async (s) => {
    const v = await g.view(await user('teacher'), s.id);
    return g.submit(await user('teacher'), s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
  };
  const published = async () => {
    const s = await section();
    await enter(s, { student: { letter: 'C' }, student2: { letter: 'B' } });
    const { caseId } = await send(s);
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await db.getGradeSheet(s.id)).status, 'published');
    return { s };
  };
  const asked = async () => {
    const { s } = await published();
    const { change } = await g.createChange(await user('teacher'), { sectionId: s.id, items: [{ userId: ids.student, to: 'A', reason: 'Marked again' }] }, { prove });
    for (const who of ['head', 'dean']) await decide(who, change.caseId);
    return { s, change };
  };
  const history = async (s) => (await db.listGradeAudit({ sectionId: s.id, limit: 1000 })).map((a) => [a.what, a.from, a.to].join(' ')).sort();
  const sheetState = async ({ s }) => {
    const sheet = await db.getGradeSheet(s.id);
    const c = sheet && sheet.caseId ? await db.getCase(sheet.caseId) : null;
    return { sheet: sheet ? [sheet.status, sheet.cutoffs] : null, case: sheet && sheet.caseId ? (c || { status: 'missing' }).status : null, history: await history(s), letters: (await db.listGradeEntries(s.id)).map((e) => e.letter) };
  };
  const gradeState = async ({ s, change }) => ({
    letters: (await db.listGrades({ sectionId: s.id })).map((x) => x.letter).sort(), history: await history(s),
    changes: await Promise.all((await db.listGradeChanges({ sectionId: s.id })).map(async (c) => [c.status, Boolean(await db.getCase(c.caseId))].join(' '))), asked: Boolean(change),
  });

  try {
    await check('one step: grades are kept with the line that tells who changed them', async () => {
      await everyPoint({
        db, look: sheetState,
        prepare: async () => {
          const s = await section();
          await enter(s, { student: { letter: 'C' } });
          return { s };
        },
        act: ({ s }) => enter(s, { student: { letter: 'A' }, student2: { letter: 'B' } }),
      });
    });

    await check('one step: new cut-offs and the letters they give are saved together', async () => {
      const components = [{ id: 'final', name: { en: 'Final', th: 'ปลายภาค' }, weight: 100, max: 100 }];
      await everyPoint({
        db, look: sheetState,
        prepare: async () => {
          const s = await section();
          await g.update(await user('teacher'), s.id, { version: 0, components });
          await enter(s, { student: { scores: { final: 78 } }, student2: { scores: { final: 60 } } });
          return { s, version: (await db.getGradeSheet(s.id)).version };
        },
        act: async ({ s, version }) => g.update(await user('teacher'), s.id, { version, cutoffs: { A: 75, 'B+': 70, B: 65, 'C+': 60, C: 55, 'D+': 50, D: 45 } }),
      });
    });

    await check('one step: a grade sheet is sent with its approval, and approving, returning and publishing it leave nothing half done', async () => {
      const filled = async () => {
        const s = await section();
        await enter(s, { student: { letter: 'C' }, student2: { letter: 'B' } });
        return { s };
      };
      const sent = async () => {
        const { s } = await filled();
        return { s, caseId: (await send(s)).caseId };
      };
      const full = async (at) => ({ ...(await sheetState(at)), grades: (await db.listGrades({ sectionId: at.s.id })).map((x) => x.letter).sort() });
      await everyPoint({ db, look: sheetState, prepare: filled, act: ({ s }) => send(s) });
      await everyPoint({ db, look: sheetState, settle, prepare: sent, act: ({ caseId }) => decide('head', caseId, 'return', 'look again') });
      await everyPoint({
        db, look: full, settle,
        prepare: async () => {
          const at = await sent();
          await decide('head', at.caseId);
          return at;
        },
        act: ({ caseId }) => decide('registrar', caseId),
      });
    });

    await check('one step: a grade change is asked for with its approval', async () => {
      await everyPoint({
        db, look: gradeState, prepare: published,
        act: async ({ s }) => g.createChange(await user('teacher'), { sectionId: s.id, items: [{ userId: ids.student, to: 'A', reason: 'Marked again' }] }, { prove }),
      });
    });

    await check('one step: an approved grade change that is cut off is finished by the next run as applied, with its line in the history', async () => {
      await everyPoint({ db, look: gradeState, settle, prepare: asked, act: ({ change }) => decide('registrar', change.caseId) });
      const { s, change } = await asked();
      await decide('registrar', change.caseId);
      const now = await gradeState({ s, change });
      assert.deepEqual([now.letters, now.changes], [['A', 'B'], ['applied true']]);
      assert.equal(now.history.filter((x) => x === 'grade C A').length, 1);
    });

    await check('one step: a grade change that an older version left between the grade and the end of the request is finished as applied', async () => {
      const { s, change } = await asked();
      const kept = db.saveTogether;
      const real = db.updateGradeChange;
      db.saveTogether = undefined;
      db.updateGradeChange = async () => { throw new Error(GONE); };
      try {
        await decide('registrar', change.caseId).catch(() => {});
      } finally {
        Object.assign(db, { saveTogether: kept, updateGradeChange: real });
      }
      assert.deepEqual([(await db.getGradeChange(change.id)).status, (await gradeState({ s })).letters], ['pending', ['A', 'B']]);
      await settle();
      const now = await gradeState({ s, change });
      assert.deepEqual([now.changes, now.history.filter((x) => x === 'grade C A').length], [['applied true'], 1]);
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

function caseRow(tag, extra = {}) {
  const at = new Date().toISOString();
  return {
    id: `wf_${crypto.randomBytes(12).toString('base64url')}`, reference: `ONE-${tag}-${hex(3)}`, type: 'grades.change', subjectUserId: 'u', createdBy: 'u', unitId: null, title: { en: 'x', th: 'x' }, payload: {}, context: {}, version: 'v',
    status: 'pending', round: 1, steps: [{ stepId: 'a', status: 'active', assignees: ['u'] }], history: [], participants: [], createdAt: at, updatedAt: at, ...extra,
  };
}

async function adapterChecks({ check, root }) {
  for (const { name, db, cleanup } of await require('./class-lists').adapters(root)) {
    const tag = hex(4);
    const change = (extra = {}) => ({ id: `gc_${hex(9)}`, kind: 'change', sectionId: `one-${tag}`, createdBy: 'u', items: [{ gradeId: 'x', userId: 'u' }], reason: '', status: 'pending', caseId: null, digest: 'd', ...extra });
    const has = async (c, k) => [Boolean(await db.getGradeChange(c.id)), Boolean(await db.getCase(k.id))];
    const conflict = (field) => (e) => e.code === 'SCX_CONFLICT' && e.field === field;
    try {
      await check(`one step (${name}): several methods are saved together, answer in order, and none is kept when one refuses`, async () => {
        const c = change();
        const k = caseRow(tag);
        const [a, b, d] = await db.saveTogether([['createGradeChange', c], ['createCase', k], ['addGradeAudit', [{ by: 'u', sectionId: c.sectionId, what: 'grade', from: 'A', to: 'B', caseId: k.id }]]]);
        assert.deepEqual([a.id, b.id, d.length, d[0].caseId], [c.id, k.id, 1, k.id]);
        assert.deepEqual(await has(c, k), [true, true]);
        const other = change();
        await assert.rejects(db.saveTogether([['createGradeChange', other], ['createCase', caseRow(tag, { reference: k.reference })]]), conflict('reference'));
        await assert.rejects(db.saveTogether([['createGradeChange', other], ['createCase', caseRow(tag, { id: k.id })]]), conflict('id'));
        await assert.rejects(db.saveTogether([['createGradeChange', other], ['updateCase', k.id, { status: 'approved' }, { expectedUpdatedAt: '2001-01-01T00:00:00.000Z' }]]), conflict('case'));
        await assert.rejects(db.saveTogether([['createGradeChange', other], ['updateCase', 'wf_not_there', { status: 'approved' }, {}]]), conflict('case'));
        assert.equal(await db.getGradeChange(other.id), null);
        const third = caseRow(tag);
        await assert.rejects(db.saveTogether([['createGradeChange', c], ['createCase', third]]), conflict('id'));
        assert.equal(await db.getCase(third.id), null);
        const [, moved] = await db.saveTogether([['createGradeChange', other], ['updateCase', k.id, { status: 'approved' }, { expectedUpdatedAt: (await db.getCase(k.id)).updatedAt }]]);
        assert.deepEqual([moved.status, (await db.getCase(k.id)).status], ['approved', 'approved']);
      });

      await check(`one step (${name}): a first method that finds its row saved before ends it there, also when two are sent at once`, async () => {
        const money = { studentId: `one${tag}`, currency: 'THB' };
        const { invoice } = await db.issueFeeInvoice({ ...money, unitId: null, termId: null, kind: 'other', dueOn: '2031-04-01', lines: [{ itemId: 'i', code: 'X', name: { en: 'X', th: 'X' }, quantity: 1, unitSatang: 1000, amountSatang: 1000 }],
          totalSatang: 1000, sourceKey: `one|${tag}`, idemHash: '', number: require('../../server/lib/fees/ledger').numberSpec(`ONE${tag}-{seq:6}`, '2031-03-03'), issuedBy: 'u', issuedAt: new Date().toISOString() });
        const pay = (id) => ({ ...money, id, unitId: null, invoiceId: invoice.id, amountSatang: 1000, channel: 'cash', paidOn: '2031-03-01', reference: '', caseId: null, recordedBy: 'u', recordedAt: new Date().toISOString(), idemKey: `one|${tag}`, idemHash: 'h' });
        const cases = [caseRow(tag), caseRow(tag), caseRow(tag)];
        const both = await Promise.all(cases.slice(0, 2).map((k) => db.saveTogether([['recordFeePayment', pay(`pay_${key()}`)], ['createCase', k]])));
        assert.deepEqual(both.map((r) => r.length).sort(), [1, 2]);
        const again = await db.saveTogether([['recordFeePayment', pay(`pay_${key()}`)], ['createCase', cases[2]]]);
        assert.deepEqual([again.length, again[0].existing], [1, true]);
        assert.equal((await Promise.all(cases.map((k) => db.getCase(k.id)))).filter(Boolean).length, 1);
        const plan = { invoiceId: invoice.id, studentId: money.studentId, parts: [{ n: 1, dueOn: '2031-04-01', amountSatang: 1000 }], reason: null, status: 'pending', createdBy: 'u', createdAt: new Date().toISOString(), decidedAt: null, idemKey: `one|${tag}`, idemHash: 'h', caseId: null };
        const planned = await Promise.all([0, 1].map(() => db.saveTogether([['saveFeePlan', { ...plan, id: `fp_${key()}` }, { expectedVersion: 0 }], ['createCase', caseRow(tag)]])));
        assert.deepEqual(planned.map((r) => r.length).sort(), [1, 2]);
      });

      if (name === 'postgres') {
        await check('one step (postgres): cut off at any statement, nothing of it is kept; other work on the database goes on beside it', async () => {
          const { Client } = require('pg');
          const real = Client.prototype.query;
          let point = 0;
          for (let cut = true; cut; point += 1) {
            const c = change();
            const k = caseRow(tag);
            let n = 0;
            Client.prototype.query = function query(text, ...rest) {
              const ends = typeof text === 'string' && /^(?:ROLLBACK|BEGIN)/.test(text);
              if (!ends && rest.every((y) => typeof y !== 'function') && typeof (text && text.submit) !== 'function') {
                n += 1;
                if (n > point) return Promise.reject(new Error(GONE));
              }
              return real.call(this, text, ...rest);
            };
            const failed = await db.saveTogether([['createGradeChange', c], ['createCase', k], ['addGradeAudit', [{ by: 'u', sectionId: c.sectionId, what: 'grade', caseId: k.id }]]]).then(() => false, () => true).finally(() => { Client.prototype.query = real; });
            cut = n > point;
            assert.equal(failed, cut);
            assert.deepEqual(await has(c, k), [!cut, !cut], `cut at ${point}`);
          }
          assert.ok(point > 8, `${point} points`);
          const many = await Promise.all(Array.from({ length: 30 }, async (_, i) => {
            const c = change();
            const k = caseRow(tag);
            if (i % 2) await db.saveTogether([['createGradeChange', c], ['createCase', k]]);
            else await db.createGradeChange(c);
            return (await db.getGradeChange(c.id)) !== null;
          }));
          assert.ok(many.every(Boolean));
        });
      }
    } finally {
      await cleanup();
    }
  }
}

async function oneStepChecks({ check, root }) {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await moneyChecks({ check, root });
    await requestChecks({ check, root });
    await gradeOneStepChecks({ check, root });
    await adapterChecks({ check, root });
  } finally {
    console.warn = warn;
  }
}

module.exports = { oneStepChecks };
