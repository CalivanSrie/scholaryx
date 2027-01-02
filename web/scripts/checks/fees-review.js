'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feesWorld } = require('./fees');

async function feesReviewChecks({ check, root }) {
  const w = await feesWorld(root);
  const { x, db, ids, user, refused, units, item, invoice, pay, approve, today, key } = w;
  try {
    await check('fees review: a cancelled invoice reissued with the same lines keeps its prices, names the confirmer as issuer, and a line that cannot be built stops the approval', async () => {
      const it = await item('RV1', 5000);
      const priced = (await x.manualInvoice(await user('feeRoot'), { studentId: ids.student2, lines: [{ itemId: it.id, quantity: 2, unitSatang: 7000 }], idemKey: key() })).invoice;
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: priced.id, reason: 'error', replacement: { lines: [{ itemId: it.id, quantity: 2 }] }, idemKey: key() });
      assert.equal(JSON.stringify((await db.getCase(fix.caseId)).payload).includes('7000'), false);
      await approve('confirmer', fix.caseId);
      const old = await db.getFeeInvoice(priced.id);
      assert.equal(old.status, 'cancelled');
      const fresh = await db.getFeeInvoice(old.replacedBy);
      assert.deepEqual(fresh.lines.map((l) => [l.quantity, l.unitSatang, l.amountSatang]), [[2, 7000, 14000]]);
      assert.equal(fresh.issuedBy, ids.confirmer);
      const charge = (await db.listFeeEntries({ invoiceId: fresh.id }))[0];
      assert.equal(charge.by, ids.confirmer);
      const zero = await item('RV0', 0, { active: true });
      const termLike = (await x.issueInvoice({ studentId: ids.student2, unitId: units.dept.id, termId: null, kind: 'other', dueOn: x.addDays(today, 30), lines: [x.lineOf(zero, 1, 9000)], sourceKey: `rv|${key()}` }, ids.feeRoot)).invoice;
      const fix2 = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: termLike.id, reason: 'error', replacement: { lines: [{ itemId: zero.id, quantity: 1 }] }, idemKey: key() });
      const other = await item('RV2', 3000);
      const fix3 = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: (await invoice('student2', [{ itemId: it.id }])).id, reason: 'error', replacement: { lines: [{ itemId: other.id }] }, idemKey: key() });
      await x.saveItem(await user('feeRoot'), other.id, { active: false, version: other.version });
      await refused(approve('confirmer', fix3.caseId), 'correction_changed', 409);
      await approve('confirmer', fix2.caseId);
      const t2 = await db.getFeeInvoice(termLike.id);
      assert.equal((await db.getFeeInvoice(t2.replacedBy)).totalSatang, 9000);
    });

    await check('fees review: the PromptPay QR stays on the invoice PDF with the payee and amount, and only when PromptPay is on', async () => {
      const it = await item('RVQ', 123400);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const off = await x.invoicePdf(await user('student3'), inv.id, 'en');
      await x.saveConfig(await user('feeRoot'), { promptPay: { enabled: true, kind: 'phone', id: '+66812345678', name: 'Example University' } });
      try {
        const on = await x.invoicePdf(await user('student3'), inv.id, 'en');
        assert.ok(on.pdf.length > off.pdf.length + 2000, `${on.pdf.length} vs ${off.pdf.length}`);
        const tpl = require('../../server/lib/docgen/templates').DEFAULT_TEMPLATES.find((t) => t.key === 'fee_invoice');
        for (const lang of ['en', 'th']) assert.ok(tpl.body[lang].some((b) => b.type === 'qr' && b.text.includes('{{fees.qr_payee}}') && b.text.includes('{{fees.qr_amount}}')));
      } finally {
        await x.saveConfig(await user('feeRoot'), { promptPay: { enabled: false, kind: 'phone', id: '', name: '' } });
      }
    });

    await check('fees review: a staff member who is also the student cannot record, correct, invoice, plan or import on their own account', async () => {
      const selfId = (await db.createUser({ studentId: `fs${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Student Worker', faculty: '', passwordHash: 'x',
        role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }, { roleId: 'fee_office', scopeUnitId: units.fac.id }] })).id;
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const me = await db.findUserById(selfId);
      const it = await item('RVS', 4000);
      const inv = await invoice(selfId, [{ itemId: it.id }]);
      await refused(x.recordPayment(me, { invoiceId: inv.id, amountSatang: 4000, channel: 'cash', paidOn: today, idemKey: key() }), 'own_request', 403);
      await refused(x.askCorrection(me, { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', idemKey: key() }), 'own_request', 403);
      await refused(x.manualInvoice(me, { studentId: selfId, lines: [{ itemId: it.id }], idemKey: key() }), 'own_request', 403);
      await x.saveConfig(await user('feeRoot'), { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      await refused(x.askPlan(me, { invoiceId: inv.id, parts: [{ dueOn: x.addDays(today, 10), amountSatang: 2000 }, { dueOn: x.addDays(today, 20), amountSatang: 2000 }], idemKey: key() }, { staff: true }), 'own_request', 403);
      await refused(x.importBatch(me, [{ line: 2, invoiceId: inv.id, studentId: selfId, unitId: units.dept.id, currency: 'THB', amountSatang: 4000, paidOn: today, reference: 'SELF1' }], 'a'.repeat(64)), 'own_request', 403);
      assert.equal(await db.countFeePayments({ invoiceId: inv.id }), 0);
    });

    await check('fees review: fee receipts are issued and revoked only by the fees system, a cancelled receipt never gets a document, and a held reader sees no fee document', async () => {
      const T = require('../../server/lib/docgen/templates');
      assert.equal(T.SYSTEM_ONLY.has('fee_receipt'), true);
      const maker = w.ctx.docgen;
      assert.equal((await maker.listTemplates({ issuable: true })).some((t) => t.key === 'fee_receipt'), false);
      const src = require('node:fs').readFileSync(require('node:path').join(root, 'server', 'api', 'docgen.js'), 'utf8');
      assert.match(src, /T\.SYSTEM_ONLY\.has\(template\.key\)/);
      assert.match(src, /T\.SYSTEM_ONLY\.has\(record\.templateKey\)\) throw new HttpError\(409, 'system_document'\)/);
      const it = await item('RVR', 6000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 6000);
      await approve('confirmer', rec.caseId);
      const [r] = await db.listFeeReceipts({ invoiceId: inv.id });
      const fix = await x.askCorrection(await user('collector'), { kind: 'reissue_receipt', targetId: r.id, reason: 'wrong_details', idemKey: key() });
      await approve('confirmer2', fix.caseId);
      const old = await db.getFeeReceipt(r.id);
      assert.equal(old.status, 'cancelled');
      await refused(maker.issue({ templateKey: 'fee_receipt', subjectUserId: ids.student3, lang: 'en', fields: { receipt_id: old.id }, issuedBy: await user('feeRoot'), source: 'staff' }), 'not_found', 404);
      const fdoc = require('../../server/lib/fees/docgen');
      w.access.useHolds((u) => (u && u.id === ids.student3 ? Date.now() + 3600000 : 0));
      try {
        assert.equal(fdoc.mayRead(w.access, await user('student3'), await user('student3')), false);
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('fees review: a bank file needs fees.collect over every row, a collector of two sibling units may import both, and the file is refused as a whole', async () => {
      const imports = require('../../server/lib/imports');
      const def = typeof imports.getType === 'function' ? imports.getType('fee-payments') : null;
      if (def) {
        assert.equal(typeof def.groupOf, 'function');
        assert.deepEqual(await def.unitsOf({ unitId: units.dept.id }), [units.dept.id]);
      }
      await db.createRole({ id: 'fee_collect_only', name: { en: 'Collect', th: 'Collect' }, permissions: ['fees.collect'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      const two = (await db.createUser({ studentId: `fc${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Two Units', faculty: '', passwordHash: 'x', role: 'staff',
        orgUnitId: units.dept.id, roles: [{ roleId: 'fee_collect_only', scopeUnitId: units.dept.id }, { roleId: 'fee_collect_only', scopeUnitId: units.dept2.id }] })).id;
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const it = await item('RVB', 8000);
      const a = await invoice('student3', [{ itemId: it.id }]);
      const b = (await x.manualInvoice(await user('feeRoot'), { studentId: ids.far, lines: [{ itemId: it.id }], idemKey: key() })).invoice;
      const row = (inv, sid, unitId, line) => ({ line, invoiceId: inv.id, studentId: sid, unitId, currency: 'THB', amountSatang: 8000, paidOn: today, reference: `RVB${line}${crypto.randomBytes(2).toString('hex')}` });
      const out = await x.importBatch(await db.findUserById(two), [row(a, ids.student3, units.dept.id, 2), row(b, ids.far, units.dept2.id, 3)], crypto.randomBytes(32).toString('hex'));
      assert.equal(out.payments.length, 2);
      assert.ok(out.payments.every((p) => p.caseId && p.caseId === out.batch.caseId));
      const c = await invoice('student3', [{ itemId: it.id }]);
      await refused(x.importBatch(await user('confirmer'), [row(c, ids.student3, units.dept.id, 2), row(b, ids.far, units.dept2.id, 3)], crypto.randomBytes(32).toString('hex')), 'forbidden', 403);
    });

    await check('fees review: a bank file from another faculty learns neither who an invoice is for nor how it stands', async () => {
      const def = require('../../server/lib/imports').getType('fee-payments');
      const it = await item('RVFAR', 2500);
      const open = await invoice('student3', [{ itemId: it.id }]);
      const closed = await invoice('student2', [{ itemId: it.id }]);
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: closed.id, reason: 'error', idemKey: key() });
      await approve('confirmer', fix.caseId);
      assert.equal((await db.getFeeInvoice(closed.id)).status, 'cancelled');
      const numberOf = async (id) => (await db.findUserById(ids[id])).studentId;
      const read = async (as, inv, student) => {
        const out = await def.parseRow({ invoice_number: inv.number, student_number: student, amount: '25.00', paid_on: today, channel: 'bank_file', reference: 'RVX1' }, { db, access: w.access, settings: w.settings, user: await user(as), state: {} });
        return out.errors ? out.errors.map((e) => `${e.column}:${e.code}`).join() : 'ok';
      };
      const [three, two] = [await numberOf('student3'), await numberOf('student2')];
      const far = [];
      for (const [inv, student] of [[open, three], [open, two], [open, 'nobody'], [closed, two], [closed, three]]) far.push(await read('feeFar', inv, student));
      assert.deepEqual(far, Array(5).fill('invoice_number:out_of_scope'));
      const sent = async (as, numbers) => {
        const rows = numbers.map((number) => `${number},${three},25.00,${today},bank_file,RVX1`);
        const file = Buffer.from(`invoice_number,student_number,amount,paid_on,channel,reference\n${rows.join('\n')}\n`);
        const { entries } = await require('../../server/lib/imports').analyse(def, file, { db, access: w.access, settings: w.settings, user: await user(as) });
        return entries.map((e) => e.errors.map((x2) => `${x2.column}:${x2.code}`).join());
      };
      assert.deepEqual(await sent('feeFar', [open.number, closed.number, 'IV1999-000001']), Array(3).fill('invoice_number:out_of_scope'), 'nor whether it is there');
      assert.deepEqual(await sent('feeRoot', ['IV1999-000001']), ['invoice_number:unknown_invoice']);
      assert.equal(await read('collector', open, three), 'ok');
      assert.equal(await read('collector', open, two), 'student_number:student_mismatch');
      assert.equal(await read('collector', closed, two), 'invoice_number:unknown_invoice');
    });

    await check('fees review: a held recorder cannot cancel a pending fee case through the approval engine, and a rejection names the person who rejected', async () => {
      const it = await item('RVH', 3000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 3000);
      w.access.useHolds((u) => (u && u.id === ids.collector ? Date.now() + 3600000 : 0));
      try {
        await assert.rejects(x.flow().cancel(rec.caseId, ids.collector), (e) => e.status === 404 || e.status === 403);
      } finally {
        w.access.useHolds(() => 0);
      }
      assert.equal((await db.getFeePayment(rec.payment.id)).status, 'pending');
      await w.decide('confirmer', rec.caseId, 'reject', 'no');
      const p = await db.getFeePayment(rec.payment.id);
      assert.equal(p.status, 'rejected');
      assert.equal(p.decidedBy, ids.confirmer);
    });

    await check('fees review: a receipt confirmed just after midnight in the site time zone carries the local date of its yearly number', async () => {
      const dayOf = require('../../server/lib/bookings/rules').dayOf;
      const base = Date.parse(`${today}T00:00:00Z`);
      let at = null;
      for (let h = 0; h < 48 && at === null; h += 1) {
        const t = base + h * 3600000;
        if (dayOf(t, x.timezone()) !== new Date(t).toISOString().slice(0, 10)) at = t;
      }
      if (at === null) return;
      const it = await item('RVT', 2000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 2000);
      x.clock = () => at;
      try {
        await approve('confirmer', rec.caseId);
      } finally {
        x.clock = () => Date.now();
      }
      const [r] = await db.listFeeReceipts({ invoiceId: inv.id });
      assert.equal(r.issuedOn, dayOf(at, x.timezone()));
      assert.ok(r.number.includes(r.issuedOn.slice(0, 4)));
    });

    await check('fees review: overdue in office lists, counts and student flags follows the grace days and an approved plan, as the registration hold does', async () => {
      await x.saveConfig(await user('feeRoot'), { hold: { registration: true, graceDays: 7 }, installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      try {
        const it = await item('RVO', 10000);
        const s = (await db.createUser({ studentId: `fo${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Overdue Probe', faculty: '', passwordHash: 'x',
          role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] })).id;
        await w.access.reload(db);
        const mk = async (daysAgo) => (await x.issueInvoice({ studentId: s, unitId: units.dept.id, termId: null, kind: 'other', dueOn: x.addDays(today, -daysAgo), lines: [x.lineOf(it, 1, 10000)], sourceKey: `rvo|${key()}` }, ids.feeRoot)).invoice;
        const graced = await mk(3);
        const flag = async () => (await x.officeStudents(await user('feeRoot'), { get: (k) => (k === 'q' ? 'Overdue Probe' : '') })).items.find((y) => y.userId === s);
        assert.equal((await flag()).overdue, false);
        const late = await mk(20);
        assert.equal((await flag()).overdue, true);
        const plan = await x.askPlan(await user(s), { invoiceId: late.id, parts: [{ dueOn: x.addDays(today, 10), amountSatang: 5000 }, { dueOn: x.addDays(today, 40), amountSatang: 5000 }], reason: 'income', idemKey: key() });
        await approve('confirmer', plan.plan.caseId);
        const listQ = { get: (k) => (k === 'overdue' ? 'true' : '') };
        assert.equal((await flag()).overdue, false);
        const listed = (await x.officeInvoices(await user('feeRoot'), listQ)).items.map((i) => i.id);
        assert.equal(listed.includes(late.id), false);
        assert.equal(listed.includes(graced.id), false);
        const all = (await x.officeInvoices(await user('feeRoot'), { get: (k) => (k === 'q' ? late.number : '') })).items.find((i) => i.id === late.id);
        assert.equal(all.overdue, false);
        x.clock = () => Date.now() + 25 * 864e5;
        try {
          assert.equal((await flag()).overdue, true);
          assert.ok((await x.officeInvoices(await user('feeRoot'), listQ)).items.some((i) => i.id === late.id));
        } finally {
          x.clock = () => Date.now();
        }
      } finally {
        await x.saveConfig(await user('feeRoot'), { hold: { registration: true, graceDays: 0 } });
      }
    });

    await check('fees review: scholarship credits keep the installment plan status right and go to the term invoice that still has room', async () => {
      await x.saveConfig(await user('feeRoot'), { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      const it = await item('RVC', 1000000);
      const fresh = async (name) => {
        const id = (await db.createUser({ studentId: `fk${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name, faculty: '', passwordHash: 'x',
          role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] })).id;
        await w.access.reload(db);
        return id;
      };
      const termInvoice = async (sid, n) => (await x.issueInvoice({ studentId: sid, unitId: units.dept.id, termId: '2569-1', kind: 'term', dueOn: x.addDays(today, 30), lines: [x.lineOf(it, 1, 1000000)], sourceKey: `term|${sid}|2569-1|${n}` }, ids.feeRoot)).invoice;
      const planned = async (sid, inv) => {
        const plan = await x.askPlan(await user(sid), { invoiceId: inv.id, parts: [{ dueOn: x.addDays(today, 40), amountSatang: 500000 }, { dueOn: x.addDays(today, 70), amountSatang: 500000 }], reason: 'income', idemKey: key() });
        await approve('confirmer', plan.plan.caseId);
        return plan.plan.id;
      };
      const grant = (sid, ref) => x.grantCredit({ idemKey: `sch|${ref}${crypto.randomBytes(4).toString('hex')}`, studentId: sid, termId: '2569-1', amountSatang: 500000, source: 'scholarship', sourceRef: ref, by: ids.feeRoot });
      const a = await fresh('Credit Plan A');
      const invA = await termInvoice(a, 1);
      const planA = await planned(a, invA);
      const credit = await grant(a, 'saw_a');
      assert.equal(credit.status, 'applied');
      const recA = await pay(invA.id, 500000);
      await approve('confirmer', recA.caseId);
      assert.equal((await db.getFeePlan(planA)).status, 'done');
      await x.withdrawCredit({ idemKey: (await db.listFeeCredits({ studentId: a, limit: 5 }))[0].idemKey, by: ids.feeRoot, reason: 'declined' });
      assert.equal((await db.getFeeInvoice(invA.id)).outstandingSatang, 500000);
      assert.equal((await db.getFeePlan(planA)).status, 'approved');
      const b = await fresh('Credit Plan B');
      const invB = await termInvoice(b, 1);
      const planB = await planned(b, invB);
      const recB = await pay(invB.id, 500000);
      await approve('confirmer', recB.caseId);
      await grant(b, 'saw_b');
      assert.equal((await db.getFeeInvoice(invB.id)).outstandingSatang, 0);
      assert.equal((await db.getFeePlan(planB)).status, 'done');
      const c = await fresh('Credit Supplement C');
      const first = await termInvoice(c, 1);
      const recC = await pay(first.id, 1000000);
      await approve('confirmer', recC.caseId);
      const second = await termInvoice(c, 2);
      const cc = await grant(c, 'saw_c');
      assert.equal(cc.status, 'applied');
      assert.equal((await db.getFeeInvoice(second.id)).creditSatang, 500000);
    });

    await check('fees review: the graduation fee job reads every page of approved requests, so a request approved late still gets its invoice', async () => {
      const grad = await item('RVG', 150000, { kind: 'graduation' });
      await x.saveConfig(await user('feeRoot'), { graduationItemId: grad.id });
      const late = { id: `ga_late_${crypto.randomBytes(3).toString('hex')}`, userId: ids.student3, termId: '2569-1', status: 'approved' };
      const filler = Array.from({ length: 500 }, (_, i) => ({ id: `ga_fill_${i}`, userId: `nobody_${i}`, termId: '2569-1', status: 'approved' }));
      const realList = db.listGraduationApplications;
      db.listGraduationApplications = async ({ limit = 500, offset = 0 } = {}) => [...filler, late].slice(offset, offset + limit);
      try {
        assert.equal((await x.graduationStep()).issued, 1);
        assert.equal((await x.graduationStep()).issued, 0);
      } finally {
        db.listGraduationApplications = realList;
        await x.saveConfig(await user('feeRoot'), { graduationItemId: null });
      }
      assert.ok(await db.getFeeInvoiceBySource(`grad|${late.id}`));
    });

    await check('fees review: one uploaded slip belongs to one payment even when sent twice at once, and the cleanup keeps it', async () => {
      const it = await item('RVP', 2500);
      const i1 = await invoice('student3', [{ itemId: it.id }]);
      const i2 = await invoice('student3', [{ itemId: it.id }]);
      const up = await x.uploadSlip(await user('student3'), require('../lib/test-files').PDF.ok);
      const me = await user('student3');
      const both = await Promise.allSettled([i1, i2].map((inv) => x.sendSlip(me, { invoiceId: inv.id, amountSatang: 2500, paidOn: today, fileId: up.file.id, idemKey: key() })));
      assert.equal(both.filter((y) => y.status === 'fulfilled').length, 1);
      const sharing = (await db.listFeePayments({ studentId: ids.student3, slip: true, limit: 5000 })).filter((p) => p.slipFileId === up.file.id);
      assert.equal(sharing.length, 1);
      x.clock = () => Date.now() + 200 * 864e5;
      try {
        await x.cleanupFiles();
      } finally {
        x.clock = () => Date.now();
      }
      assert.ok(await x.files.read(ids.student3, up.file.id));
    });

    await check('fees review: a receipt cancelled while its document is being made gets no document link and the document is revoked', async () => {
      const it = await item('RVD', 3300);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 3300);
      const p = await db.getFeePayment(rec.payment.id);
      const out = await db.confirmFeePayment({ id: p.id, expectedVersion: p.version, by: ids.confirmer, at: x.nowIso(), lang: 'en', number: x.numberOf('receipt') });
      const maker = w.ctx.docgen;
      const realIssue = maker.issue;
      maker.issue = async (args) => {
        const made = await realIssue(args);
        const r = await db.getFeeReceipt(out.receipt.id);
        await db.reissueFeeReceipt({ id: r.id, expectedVersion: r.version, by: ids.confirmer2, at: x.nowIso(), reason: 'wrong_details', lang: 'en', number: x.numberOf('receipt') });
        return made;
      };
      try {
        await x.receiptDocument(out.receipt, ids.confirmer);
      } finally {
        maker.issue = realIssue;
      }
      const after = await db.getFeeReceipt(out.receipt.id);
      assert.equal(after.status, 'cancelled');
      assert.equal(after.documentId, null);
      const doc = await db.getIssuedDocument(`doc_${out.receipt.id.replace('_', '')}`);
      assert.ok(doc && doc.revokedAt);
    });

    await check('fees review: two supplements of one difference sent at once give one invoice and one no_difference, and a run whose lines are out of range is marked failed so the next run goes on', async () => {
      const mgr = await user('feeRoot');
      const it = await item('RVU', 100000);
      const rule = (await x.saveRule(mgr, null, { termId: '2569-2', itemId: it.id, unitId: units.dept2.id, per: 'term', amountSatang: 100000, idemKey: key() })).rule;
      await x.startRun(mgr, { termId: '2569-2', unitId: units.dept2.id });
      await x.billStep();
      await x.saveRule(mgr, rule.id, { version: rule.version, amountSatang: 150000 });
      const run = (await x.startRun(mgr, { termId: '2569-2', unitId: units.dept2.id })).run;
      await x.billStep();
      const both = await Promise.allSettled([key(), key()].map((k) => x.supplement(mgr, run.id, ids.far, { idemKey: k })));
      assert.equal(both.filter((y) => y.status === 'fulfilled').length, 1);
      assert.deepEqual(both.filter((y) => y.status === 'rejected').map((y) => y.reason.code), ['no_difference']);
      const big = await item('RVM', 1);
      const big2 = await item('RVN', 1);
      await x.saveRule(mgr, null, { termId: '2569-1', itemId: big.id, unitId: units.dept2.id, per: 'term', amountSatang: 99999999999, idemKey: key() });
      await x.saveRule(mgr, null, { termId: '2569-1', itemId: big2.id, unitId: units.dept2.id, per: 'term', amountSatang: 99999999999, idemKey: key() });
      const bad = (await x.startRun(mgr, { termId: '2569-1', unitId: units.dept2.id })).run;
      const after = (await x.startRun(mgr, { termId: '2569-2', unitId: units.dept2.id })).run;
      const step = await x.billStep();
      assert.equal(step.failed, true);
      assert.equal((await db.getFeeRun(bad.id)).status, 'failed');
      await x.billStep();
      assert.equal((await db.getFeeRun(after.id)).status, 'done');
    });

    await check('fees review: fee items are read only from the reader\'s own units and the units above them, never a sibling unit', async () => {
      const mgr = await user('feeRoot');
      const sib = (await x.saveItem(mgr, null, { code: 'RVSIB', name: { en: 'Sibling lab' }, kind: 'other', defaultSatang: 100, unitId: units.fac2.id, active: true, idemKey: key() })).item;
      const own = (await x.saveItem(mgr, null, { code: 'RVOWN', name: { en: 'Own lab' }, kind: 'other', defaultSatang: 100, unitId: units.fac.id, active: true, idemKey: key() })).item;
      const seen = (await x.listItems(await user('collector'), { get: (k) => (k === 'limit' ? '200' : '') })).items.map((i) => i.id);
      assert.equal(seen.includes(sib.id), false);
      assert.equal(seen.includes(own.id), true);
      const bill = (it) => x.manualInvoice(mgr, { studentId: ids.student2, lines: [{ itemId: it.id }], idemKey: key() });
      const rule = (it) => x.saveRule(mgr, null, { termId: '2569-2', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 100, idemKey: key() });
      await refused(bill(sib), 'invalid_fields', 400);
      await refused(rule(sib), 'invalid_fields', 400);
      const made = (await bill(own)).invoice;
      assert.ok((await rule(own)).rule.id);
      await refused(x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: made.id, reason: 'error', replacement: { lines: [{ itemId: sib.id, quantity: 1 }] }, idemKey: key() }), 'invalid_fields', 400);
      assert.ok((await db.listFeeItems({ q: 'REG', limit: 5 })).every((i) => seen.includes(i.id)));
      assert.ok((await x.listItems(mgr, { get: (k) => (k === 'limit' ? '200' : '') })).items.some((i) => i.id === sib.id));
    });

    await check('fees review: a repeated key with another body is refused for items, rules and plans, also across invoices', async () => {
      const mgr = await user('feeRoot');
      const k = key();
      const first = (await x.saveItem(mgr, null, { code: 'RVK1', name: { en: 'Key item' }, kind: 'other', defaultSatang: 100, unitId: units.fac.id, active: true, idemKey: k })).item;
      assert.equal((await x.saveItem(mgr, null, { code: 'rvk1', name: { en: 'Key item' }, kind: 'other', defaultSatang: 100, unitId: units.fac.id, active: true, idemKey: k })).item.id, first.id);
      await refused(x.saveItem(mgr, null, { code: 'RVK1', name: { en: 'Key item renamed' }, kind: 'other', defaultSatang: 100, unitId: units.fac.id, active: true, idemKey: k }), 'idempotency_mismatch', 409);
      const it = await item('RVK2', 100000);
      const kr = key();
      const rule = (await x.saveRule(mgr, null, { termId: '2569-1', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 100, admitYears: [2026, 2025], idemKey: kr })).rule;
      assert.equal((await x.saveRule(mgr, null, { termId: '2569-1', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 100, admitYears: [2025, 2026], idemKey: kr })).rule.id, rule.id);
      await refused(x.saveRule(mgr, null, { termId: '2569-1', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 100, active: false, idemKey: kr }), 'idempotency_mismatch', 409);
      await x.saveConfig(mgr, { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      const i1 = await invoice('student3', [{ itemId: it.id }]);
      const i2 = await invoice('student3', [{ itemId: it.id }]);
      const kp = key();
      const parts = [{ dueOn: x.addDays(today, 10), amountSatang: 50000 }, { dueOn: x.addDays(today, 20), amountSatang: 50000 }];
      await x.askPlan(await user('student3'), { invoiceId: i1.id, parts, reason: 'income', idemKey: kp });
      await refused(x.askPlan(await user('student3'), { invoiceId: i2.id, parts, reason: 'income', idemKey: kp }), 'idempotency_mismatch', 409);
    });

    await check('fees review: an edited ledger bucket breaks the chain, and a broken chain is reported before the pass ends', async () => {
      const L = require('../../server/lib/fees/ledger');
      const it = await item('RVL', 4000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 4000);
      await approve('confirmer', rec.caseId);
      const chain = await db.feeChain({ studentId: ids.student3, fromSeq: 1, limit: 5000 });
      assert.equal(L.verifyChain(chain).ok, true);
      const edited = chain.map((e) => (e.paymentId === rec.payment.id ? { ...e, bucket: 'charge' } : e));
      assert.equal(L.verifyChain(edited).ok, false);
    });

    await check('fees review: cancelling an invoice also closes its open installment request case', async () => {
      await x.saveConfig(await user('feeRoot'), { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } });
      const it = await item('RVX', 100000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const plan = await x.askPlan(await user('student3'), { invoiceId: inv.id, parts: [{ dueOn: x.addDays(today, 10), amountSatang: 50000 }, { dueOn: x.addDays(today, 20), amountSatang: 50000 }], reason: 'income', idemKey: key() });
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', idemKey: key() });
      await approve('confirmer', fix.caseId);
      assert.equal((await db.getFeePlan(plan.plan.id)).status, 'cancelled');
      assert.equal((await db.getCase(plan.plan.caseId)).status, 'cancelled');
    });

    await check('fees review: staff keys are per person, receipts link to the public address, items are added when fees is switched on later, and the slip form reuses its upload', async () => {
      const it = await item('RVY', 1000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const k = key();
      await x.recordPayment(await user('collector'), { invoiceId: inv.id, amountSatang: 100, channel: 'cash', paidOn: today, idemKey: k });
      const other = await x.recordPayment(await user('confirmer'), { invoiceId: inv.id, amountSatang: 200, channel: 'cash', paidOn: today, idemKey: k });
      assert.equal(other.payment.amountSatang, 200);
      const mi = key();
      await x.manualInvoice(await user('collector'), { studentId: ids.student3, lines: [{ itemId: it.id }], idemKey: mi });
      await x.manualInvoice(await user('confirmer'), { studentId: ids.student3, lines: [{ itemId: it.id, quantity: 2 }], idemKey: mi });
      const real = w.settings.get;
      w.settings.get = () => ({ ...real(), site: { publicUrl: 'https://docs.example.ac.th' } });
      try {
        assert.equal(x.publicOrigin(), 'https://docs.example.ac.th');
      } finally {
        w.settings.get = real;
      }
      const jobs = require('../../server/lib/fees/jobs').JOBS;
      assert.ok(jobs.find((j) => j[0] === 'fees.bill')[2].toString().includes('seed'));
      const page = require('node:fs').readFileSync(require('node:path').join(root, 'public', 'js', 'pages', 'fees-pay.js'), 'utf8');
      assert.match(page, /sent\.file !== chosen/);
    });

    await check('fees review: a bank file whose approval case cannot be opened leaves nothing behind, so the same file can be imported again', async () => {
      const it = await item('RVZ', 9000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rows = [{ line: 2, invoiceId: inv.id, studentId: ids.student3, unitId: units.dept.id, currency: 'THB', amountSatang: 9000, paidOn: today, reference: `RVZ${crypto.randomBytes(3).toString('hex')}` }];
      const sha = crypto.randomBytes(32).toString('hex');
      const real = x.startCase;
      x.startCase = async () => {
        throw new Error('engine down');
      };
      try {
        await assert.rejects(x.importBatch(await user('collector'), rows, sha), /engine down/);
      } finally {
        x.startCase = real;
      }
      assert.equal(await db.countFeePayments({ invoiceId: inv.id }), 0);
      assert.equal((await db.listFeeBatches({ limit: 5000 })).some((b) => b.fileSha256 === sha), false);
      const out = await x.importBatch(await user('collector'), rows, sha);
      assert.equal(out.payments.length, 1);
      assert.equal((await db.getCase(out.batch.caseId)).status, 'pending');
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { feesReviewChecks };
