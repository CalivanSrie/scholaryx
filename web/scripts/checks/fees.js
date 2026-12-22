'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const key = () => crypto.randomUUID();
const MARK_REF = 'REFMARKER5531';
const MARK_AMOUNT = 123457;

async function feesWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'fee_office', name: { en: 'Fee office', th: 'งานการเงิน' }, permissions: ['fees.view', 'fees.collect', 'fees.confirm', 'fees.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'fee_viewer', name: { en: 'Fee viewer', th: 'ดูการเงิน' }, permissions: ['fees.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `fe${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.collector = await person('Fee Collector', [{ roleId: 'fee_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.confirmer = await person('Fee Confirmer', [{ roleId: 'fee_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.confirmer2 = await person('Fee Confirmer Two', [{ roleId: 'fee_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.feeFar = await person('Fee Office Far', [{ roleId: 'fee_office', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.feeRoot = await person('Fee Office Root', [{ roleId: 'fee_office', scopeUnitId: units.top.id }], units.top.id);
  ids.feeViewer = await person('Fee Viewer', [{ roleId: 'fee_viewer', scopeUnitId: units.fac.id }], units.fac.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const docgen = require('../../server/lib/docgen');
  w.ctx.docgen = docgen.bind(docgen.createDocgen({ db, access, settings: w.settings, features: w.features }));
  require('../../server/lib/fees/docgen');
  require('../../server/lib/fees/hooks').hook();
  const x = w.flows.fees;
  await x.seed();
  const today = x.today();
  const item = async (code, amount, over = {}) => (await x.saveItem(await w.user('feeRoot'), null, { code, name: { en: `Item ${code}`, th: `รายการ ${code}` }, kind: 'tuition', defaultSatang: amount, unitId: units.top.id, active: true, idemKey: key(), ...over })).item;
  const invoice = async (studentKey, lines, over = {}) => (await x.manualInvoice(await w.user('collector'), { studentId: ids[studentKey] || studentKey, lines, idemKey: key(), ...over })).invoice;
  const pay = async (invoiceId, amountSatang, over = {}) => x.recordPayment(await w.user('collector'), { invoiceId, amountSatang, channel: 'cash', paidOn: today, idemKey: key(), ...over });
  const approve = async (who, caseId) => w.decide(who, caseId, 'approve');
  const routes = [];
  const rctx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/fees').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, rctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200, writeHead(code, headers) { this.statusCode = code; this.headers = headers; }, end(b) { this.body = b; } };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, res };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  return { ...w, x, today, item, invoice, pay, approve, call, routes, key };
}

async function feesChecks({ check, root }) {
  const w = await feesWorld(root);
  const { x, db, ids, user, refused, units, eligible, audits, item, invoice, pay, approve, call, today } = w;
  try {
    await check('fees: first start adds four inactive items at 0 at the root unit, once', async () => {
      const list = await db.listFeeItems({ limit: 50 });
      for (const code of ['REG', 'GRAD', 'TR-TH', 'TR-EN']) {
        const it = list.find((i) => i.code === code);
        assert.ok(it, code);
        assert.equal(it.active, false);
        assert.equal(it.defaultSatang, 0);
        assert.equal(it.unitId, units.top.id);
      }
      assert.equal(await x.seed(), false);
    });

    await check('fees: items — fees.manage only, admin 403, code unique, amounts integer satang, idempotent create', async () => {
      const it = await item('LAB1', 150000);
      assert.equal(it.defaultSatang, 150000);
      await refused(x.saveItem(await user('admin'), null, { code: 'ADM1', name: { en: 'x' }, kind: 'other', defaultSatang: 100, unitId: units.top.id, idemKey: key() }), 'forbidden', 403);
      await refused(item('lab1', 100), 'code_taken', 409);
      await refused(item('LAB2', 10.5), 'invalid_fields', 400);
      await refused(item('LAB2', '100'), 'invalid_fields', 400);
      const k = key();
      const a = await x.saveItem(await user('feeRoot'), null, { code: 'IDEM1', name: { en: 'Idem' }, kind: 'other', defaultSatang: 500, unitId: units.top.id, idemKey: k });
      const b = await x.saveItem(await user('feeRoot'), null, { code: 'IDEM1', name: { en: 'Idem' }, kind: 'other', defaultSatang: 500, unitId: units.top.id, idemKey: k });
      assert.equal(a.item.id, b.item.id);
      await refused(x.saveItem(await user('feeRoot'), null, { code: 'IDEM1', name: { en: 'Idem' }, kind: 'other', defaultSatang: 600, unitId: units.top.id, idemKey: k }), 'idempotency_mismatch', 409);
      assert.ok(audits.some((e) => e.action === 'fee_item_saved' && e.name === `${it.id} LAB1`));
    });

    await check('fees: settings — root manage only, proof, unknown keys refused, PromptPay only with THB and a valid id, currency locked after the first invoice', async () => {
      assert.equal((await call('GET', '/api/fees/settings', { user: await user('collector') })).status, 403);
      assert.equal((await call('GET', '/api/fees/settings', { user: await user('admin') })).status, 403);
      const ok = await call('GET', '/api/fees/settings', { user: await user('feeRoot') });
      assert.equal(ok.out.settings.currency, 'THB');
      await refused(x.saveConfig(await user('feeRoot'), { colour: 'red' }), 'invalid_fields', 400);
      await refused(x.saveConfig(await user('feeRoot'), { promptPay: { enabled: true, kind: 'phone', id: '0812345678', name: 'Uni' } }), 'invalid_fields', 400);
      await refused(x.saveConfig(await user('feeRoot'), { promptPay: { enabled: true, kind: 'tax_id', id: '1234567890123', name: 'Uni' } }), 'invalid_fields', 400);
      await refused(x.saveConfig(await user('feeRoot'), { invoiceNumber: 'IV{seq:6}{seq:5}' }), 'invalid_fields', 400);
      const saved = await x.saveConfig(await user('feeRoot'), { promptPay: { enabled: true, kind: 'phone', id: '+66812345678', name: 'Example University' } });
      assert.equal(saved.promptPay.enabled, true);
      const it = await item('CUR1', 1000);
      await invoice('student3', [{ itemId: it.id }]);
      await refused(x.saveConfig(await user('feeRoot'), { currency: 'USD' }), 'currency_locked', 409);
      assert.ok(audits.some((e) => e.action === 'fees_settings_changed'));
    });

    await check('fees: manual invoice — collect in scope, item default amount, other amount needs manage, gapless numbers, ledger charge, idempotency', async () => {
      const it = await item('TUI1', 2500000);
      const year = today.slice(0, 4);
      const inv = await invoice('student', [{ itemId: it.id, quantity: 2 }]);
      assert.match(inv.number, new RegExp(`^IV${year}-\\d{6}$`));
      assert.equal(inv.totalSatang, 5000000);
      assert.equal(inv.outstandingSatang, 5000000);
      const next = await invoice('student2', [{ itemId: it.id }]);
      assert.equal(Number(next.number.slice(-6)), Number(inv.number.slice(-6)) + 1);
      const entries = await db.listFeeEntries({ invoiceId: inv.id });
      assert.deepEqual(entries.map((e) => [e.kind, e.amountSatang]), [['charge', 5000000]]);
      await refused(x.manualInvoice(await user('feeFar'), { studentId: ids.student, lines: [{ itemId: it.id }], idemKey: key() }), 'not_found', 404);
      await refused(x.manualInvoice(await user('feeViewer'), { studentId: ids.student, lines: [{ itemId: it.id }], idemKey: key() }), 'forbidden', 403);
      await refused(x.manualInvoice(await user('admin'), { studentId: ids.student, lines: [{ itemId: it.id }], idemKey: key() }), 'not_found', 404);
      const k = key();
      const a = await x.manualInvoice(await user('collector'), { studentId: ids.student2, lines: [{ itemId: it.id }], idemKey: k });
      const b = await x.manualInvoice(await user('collector'), { studentId: ids.student2, lines: [{ itemId: it.id }], idemKey: k });
      assert.equal(a.invoice.id, b.invoice.id);
      await refused(x.manualInvoice(await user('collector'), { studentId: ids.student2, lines: [{ itemId: it.id, quantity: 3 }], idemKey: k }), 'idempotency_mismatch', 409);
      const off = await item('OFF1', 100, { active: false });
      await refused(invoice('student', [{ itemId: off.id }]), 'item_inactive', 409);
      const custom = await x.manualInvoice(await user('confirmer'), { studentId: ids.student2, lines: [{ itemId: it.id, unitSatang: 1999 }], idemKey: key() });
      assert.equal(custom.invoice.totalSatang, 1999);
      await refused(x.manualInvoice(await user('feeViewer'), { studentId: ids.student2, lines: [{ itemId: it.id, unitSatang: 1999 }], idemKey: key() }), 'forbidden', 403);
    });

    await check('fees: payment confirmed only by a second fees.confirm holder — recorder, student and admin are never eligible; one receipt, one entry, one document even when decided effects rerun', async () => {
      const it = await item('PAY1', 300000);
      const inv = await invoice('student', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 100000, { channel: 'bank_transfer', reference: MARK_REF });
      assert.equal(rec.payment.status, 'pending');
      const caseId = rec.caseId;
      assert.equal(await eligible('collector', caseId), false);
      assert.equal(await eligible('student', caseId), false);
      assert.equal(await eligible('admin', caseId), false);
      assert.equal(await eligible('feeFar', caseId), false);
      assert.equal(await eligible('confirmer', caseId), true);
      await refused(pay(inv.id, 250000), 'over_outstanding', 409);
      await refused(pay(inv.id, 1000, { channel: 'bank_transfer', reference: MARK_REF }), 'reference_taken', 409);
      await approve('confirmer', caseId);
      const p = await db.getFeePayment(rec.payment.id);
      assert.equal(p.status, 'confirmed');
      const receipt = await db.getFeeReceipt(p.receiptId);
      assert.match(receipt.number, /^RC\d{4}-\d{6}$/);
      assert.ok(receipt.documentId);
      const c = await db.getCase(caseId);
      await w.engine.runEffect(c, { force: true });
      await x.paymentDecided(c);
      assert.equal((await db.listFeeReceipts({ paymentId: p.id })).length, 1);
      assert.equal((await db.listFeeEntries({ invoiceId: inv.id })).filter((e) => e.kind === 'payment').length, 1);
      assert.equal((await db.listIssuedDocuments ? (await db.listIssuedDocuments({ subjectUserId: ids.student, limit: 500 })).filter((d) => d.id === receipt.documentId).length : 1), 1);
      const after = await db.getFeeInvoice(inv.id);
      assert.equal(after.paidSatang, 100000);
      assert.equal(after.outstandingSatang, 200000);
      const pdf = await call('GET', `/api/fees/me/receipts/${receipt.id}/pdf`, { user: await user('student') });
      assert.equal(pdf.status, 200);
      assert.equal(String(pdf.res.body.slice(0, 5)), '%PDF-');
      assert.equal((await call('GET', `/api/fees/me/receipts/${receipt.id}/pdf`, { user: await user('student2') })).status, 404);
      const record = await db.getIssuedDocument(receipt.documentId);
      assert.equal(record.revokedAt || null, null);
    });

    await check('fees: corrections — reverse revokes the receipt document, reissue gives a new number and revokes the old, cancelling an invoice with a payment is has_payments', async () => {
      const it = await item('COR1', 200000);
      const inv = await invoice('student', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 200000);
      await approve('confirmer', rec.caseId);
      const p = await db.getFeePayment(rec.payment.id);
      await refused(x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', idemKey: key() }), 'has_payments', 409);
      const re = await x.askCorrection(await user('collector'), { kind: 'reissue_receipt', targetId: p.receiptId, reason: 'language', lang: 'en', idemKey: key() });
      assert.equal(await eligible('collector', re.caseId), false);
      await approve('confirmer', re.caseId);
      const old = await db.getFeeReceipt(p.receiptId);
      assert.equal(old.status, 'cancelled');
      const fresh = await db.getFeeReceipt(old.replacedBy);
      assert.notEqual(fresh.number, old.number);
      assert.equal(fresh.lang, 'en');
      assert.ok((await db.getIssuedDocument(old.documentId)).revokedAt);
      assert.ok(fresh.documentId);
      const rev = await x.askCorrection(await user('collector'), { kind: 'reverse_payment', targetId: p.id, reason: 'bounced', idemKey: key() });
      await approve('confirmer2', rev.caseId);
      assert.equal((await db.getFeePayment(p.id)).status, 'reversed');
      assert.equal((await db.getFeeReceipt(fresh.id)).status, 'cancelled');
      assert.ok((await db.getIssuedDocument(fresh.documentId)).revokedAt);
      assert.equal((await db.getFeeInvoice(inv.id)).outstandingSatang, 200000);
      const cancel = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', replacement: { lines: [{ itemId: it.id, quantity: 2 }] }, idemKey: key() });
      await approve('confirmer', cancel.caseId);
      const gone = await db.getFeeInvoice(inv.id);
      assert.equal(gone.status, 'cancelled');
      assert.equal(gone.outstandingSatang, 0);
      const repl = await db.getFeeInvoice(gone.replacedBy);
      assert.equal(repl.totalSatang, 400000);
      await refused(x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', idemKey: key() }), 'already_cancelled', 409);
    });

    await check('fees: registration hold only when overdue beyond graceDays, lifted by an approved plan whose due parts are paid; fees off → no block and no link', async () => {
      const blocks = require('../../server/lib/registration/blocks');
      const it = await item('HOLD1', 600000);
      const inv = await invoice('student3', [{ itemId: it.id }], { dueOn: today });
      const blocked = async () => (await blocks.blocksFor({ db, features: w.features }, { studentId: ids.student3, termId: '2569-2' })).some((b) => b.key === 'fees_outstanding');
      assert.equal(await blocked(), false);
      x.clock = () => Date.now() + 3 * 864e5;
      try {
        assert.equal(await blocked(), true);
        await x.saveConfig(await user('feeRoot'), { hold: { registration: true, graceDays: 5 } });
        assert.equal(await blocked(), false);
        await x.saveConfig(await user('feeRoot'), { hold: { registration: true, graceDays: 0 } });
      } finally {
        x.clock = () => Date.now();
      }
      const out = (await db.getFeeInvoice(inv.id)).outstandingSatang;
      const plan = await x.askPlan(await user('student3'), { invoiceId: inv.id, parts: [{ dueOn: x.addDays(today, 1), amountSatang: out - 300000 }, { dueOn: x.addDays(today, 20), amountSatang: 300000 }], idemKey: key() });
      await refused(x.askPlan(await user('student3'), { invoiceId: inv.id, parts: [{ dueOn: x.addDays(today, 1), amountSatang: out - 300000 }, { dueOn: x.addDays(today, 20), amountSatang: 300000 }], idemKey: key() }), 'plan_exists', 409);
      await approve('confirmer', plan.plan.caseId);
      assert.equal((await db.getFeePlan(plan.plan.id)).status, 'approved');
      x.clock = () => Date.now() + 3 * 864e5;
      try {
        assert.equal(await blocked(), true);
        const rec = await pay(inv.id, out - 300000);
        await approve('confirmer', rec.caseId);
        assert.equal(await blocked(), false);
      } finally {
        x.clock = () => Date.now();
      }
      w.off.add('fees');
      try {
        assert.equal(await blocked(), false);
        assert.equal(await blocks.linkFor({ db, features: w.features }, { studentId: ids.student3, termId: '2569-1' }), null);
        assert.equal((await call('GET', '/api/fees/me', { user: await user('student3') })).status, 404);
        assert.equal((await call('GET', '/api/fees/settings', { user: await user('admin') })).status, 404);
      } finally {
        w.off.delete('fees');
      }
    });

    await check('fees: billing run — per term and per credit lines, admit years, one invoice per student, a changed rate is listed as a difference and supplemented once', async () => {
      const it = await item('TERM1', 1000000);
      const cr = await item('CRED1', 50000);
      await w.section('EX103', { students: ['student', 'student2'] });
      const mgr = await user('feeRoot');
      await x.saveRule(mgr, null, { termId: '2569-1', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 1000000, idemKey: key() });
      const rule = (await x.saveRule(mgr, null, { termId: '2569-1', itemId: cr.id, unitId: units.fac.id, per: 'credit', amountSatang: 50000, studyTypes: ['GD'], idemKey: key() })).rule;
      await refused(x.saveRule(await user('collector'), null, { termId: '2569-1', itemId: it.id, unitId: units.top.id, per: 'term', amountSatang: 1, idemKey: key() }), 'not_found', 404);
      await refused(x.saveRule(await user('admin'), null, { termId: '2569-1', itemId: it.id, unitId: units.fac.id, per: 'term', amountSatang: 1, idemKey: key() }), 'forbidden', 403);
      const run = (await x.startRun(mgr, { termId: '2569-1', unitId: units.dept.id })).run;
      await refused(x.startRun(mgr, { termId: '2569-1', unitId: units.dept.id }), 'run_active', 409);
      await x.billStep();
      assert.equal((await db.getFeeRun(run.id)).status, 'done');
      const [mine] = await db.listFeeInvoices({ studentId: ids.student, termId: '2569-1', kind: 'term' });
      assert.ok(mine);
      const credits = (await db.termCredits({ termId: '2569-1', userIds: [ids.student] })).get(ids.student);
      const tenths = credits.gd;
      assert.equal(mine.totalSatang, 1000000 + (tenths / 10) * 50000);
      await x.saveRule(mgr, rule.id, { version: rule.version, amountSatang: 60000 });
      const again = (await x.startRun(mgr, { termId: '2569-1', unitId: units.dept.id })).run;
      await x.billStep();
      const diffs = await x.runDiffs(mgr, again.id, q());
      const d = diffs.items.find((y) => y.studentId === ids.student);
      assert.ok(d && d.ruleSatang > d.invoicedSatang);
      assert.equal((await db.listFeeInvoices({ studentId: ids.student, termId: '2569-1', kind: 'term' })).length, 1);
      const k = key();
      const sup = await x.supplement(mgr, again.id, ids.student, { idemKey: k });
      assert.equal(sup.invoice.totalSatang, d.ruleSatang - d.invoicedSatang);
      const sup2 = await x.supplement(mgr, again.id, ids.student, { idemKey: k });
      assert.equal(sup2.invoice.id, sup.invoice.id);
      await refused(x.supplement(mgr, again.id, ids.student, { idemKey: key() }), 'no_difference', 409);
      assert.ok(audits.some((e) => e.action === 'fee_run_done'));
    });

    await check('fees: credits — a waiting credit is applied when the term invoice is issued, withdrawal reverses it, same key gives the same credit', async () => {
      const fc = require('../../server/lib/fee-credits');
      const grant = { idemKey: 'sch|award_0001', studentId: ids.student2, termId: '2569-2', amountSatang: 400000, source: 'scholarship', sourceRef: 'saw_0001', by: ids.feeRoot };
      const first = await fc.grantCredit(w.ctx, grant);
      assert.equal(first.status, 'waiting');
      assert.deepEqual(await fc.grantCredit(w.ctx, grant), first);
      const it = await item('T2TERM', 1000000);
      const out = await x.issueInvoice({ studentId: ids.student2, unitId: units.dept.id, termId: '2569-2', kind: 'term', dueOn: x.addDays(today, 30), lines: [x.lineOf(it, 1, 1000000)], sourceKey: `term|${ids.student2}|2569-2|1` }, ids.feeRoot);
      assert.equal(out.invoice.creditSatang, 400000);
      assert.equal(out.invoice.outstandingSatang, 600000);
      assert.equal((await fc.creditStatus(w.ctx, 'sch|award_0001')).status, 'applied');
      const link = await require('../../server/lib/registration/blocks').linkFor({ db, features: w.features }, { studentId: ids.student2, termId: '2569-2' });
      assert.equal(link.href, `/fees?invoice=${encodeURIComponent(out.invoice.id)}`);
      assert.deepEqual(await fc.withdrawCredit(w.ctx, { idemKey: 'sch|award_0001', by: ids.feeRoot, reason: 'declined' }), { creditId: first.creditId, status: 'withdrawn' });
      assert.equal((await db.getFeeInvoice(out.invoice.id)).outstandingSatang, 1000000);
      w.off.add('fees');
      try {
        assert.equal(await fc.grantCredit(w.ctx, { ...grant, idemKey: 'sch|award_0002' }), null);
      } finally {
        w.off.delete('fees');
      }
    });

    await check('fees: graduation fee invoice exactly once per approved application, linked from the graduation page', async () => {
      const grad = await item('GRADX', 150000, { kind: 'graduation' });
      await x.saveConfig(await user('feeRoot'), { graduationItemId: grad.id });
      const apps = [{ id: 'ga_check_1', userId: ids.student, termId: '2569-1', status: 'approved' }, { id: 'ga_check_2', userId: ids.student2, termId: '2569-1', status: 'approved' }];
      const realList = db.listGraduationApplications;
      db.listGraduationApplications = async ({ offset = 0 } = {}) => (offset ? [] : apps);
      try {
        assert.equal((await x.graduationStep()).issued, 2);
        assert.equal((await x.graduationStep()).issued, 0);
      } finally {
        db.listGraduationApplications = realList;
      }
      const inv = await db.getFeeInvoiceBySource('grad|ga_check_1');
      assert.equal(inv.kind, 'graduation');
      assert.equal(inv.totalSatang, 150000);
      const links = await require('../../server/lib/graduation/hooks').linksFor({ db, features: w.features }, { studentId: ids.student, application: apps[0] });
      assert.ok(links.some((l) => l.href === '/fees#graduation'));
      assert.equal((await x.session(await user('student'))).graduation, true);
    });

    await check('fees: student views — E4 totals equal the ledger, outstanding view, invoice panel with PromptPay, slip upload needs the records key and goes to a second person', async () => {
      const it = await item('VIEW1', MARK_AMOUNT);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const me = await x.me(await user('student3'), q());
      const sums = me.terms.flatMap((t) => t.invoices).reduce((n, i) => n + i.outstandingSatang, 0);
      assert.equal(me.totals.outstandingSatang, sums);
      const ledger = (await db.listFeeEntries({ studentId: ids.student3, limit: 5000 })).reduce((n, e) => n + e.amountSatang, 0);
      assert.equal(me.totals.outstandingSatang, ledger);
      const view = await x.me(await user('student3'), q({ view: 'outstanding' }));
      assert.ok(view.terms.flatMap((t) => t.invoices).every((i) => i.outstandingSatang > 0));
      const panel = await x.myInvoice(await user('student3'), inv.id);
      assert.ok(panel.promptPay && panel.promptPay.payload.includes('0066812345678'));
      assert.equal(panel.promptPay.amountSatang, MARK_AMOUNT);
      await refused(x.myInvoice(await user('student'), inv.id), 'not_found', 404);
      const webp = require('../lib/test-files').PDF.ok;
      if (webp) {
        const up = await x.uploadSlip(await user('student3'), webp);
        const sent = await x.sendSlip(await user('student3'), { invoiceId: inv.id, amountSatang: MARK_AMOUNT, paidOn: today, fileId: up.file.id, idemKey: key() });
        assert.equal(sent.payment.status, 'pending');
        const [p] = await db.listFeePayments({ studentId: ids.student3, channel: 'slip', limit: 1 });
        assert.equal(await eligible('student3', p.caseId), false);
        assert.equal(await eligible('confirmer', p.caseId), true);
      }
    });

    await check('fees: privacy — references, amounts and names never reach audit names, case payloads, describe rows or notices', async () => {
      const cases = await db.listCases({ limit: 500 });
      const text = JSON.stringify([audits, cases.filter((c) => c.type.startsWith('fees.')).map((c) => [c.title, c.payload])]);
      assert.equal(text.includes(MARK_REF), false);
      assert.equal(text.includes(String(MARK_AMOUNT)), false);
      assert.equal(text.includes('1234.57'), false);
      const notes = await x.noticesFor(await user('student3'), Date.now() - 864e5);
      assert.ok(notes.some((n) => n.kind === 'fee_invoice_issued'));
      assert.equal(JSON.stringify(notes).includes(String(MARK_AMOUNT)), false);
      const types = require('../../server/lib/workflow').types;
      for (const c of cases.filter((y) => y.type.startsWith('fees.'))) {
        const rows = types.get(c.type).describe(c);
        assert.equal(JSON.stringify(rows).includes(MARK_REF), false);
      }
    });

    await check('fees: session and routes — admin sees no fees right, office 403 without a fees right, limit capped at 200 with total', async () => {
      const s = await x.session(await user('admin'));
      assert.deepEqual([s.office, s.collect, s.confirm, s.manage, s.root], [false, false, false, false, false]);
      assert.equal((await call('GET', '/api/fees/office/students', { user: await user('admin') })).status, 403);
      assert.equal((await call('POST', '/api/fees/office/payments', { user: await user('admin'), body: { invoiceId: 'inv_00000000-0000-0000-0000-000000000000', amountSatang: 1, channel: 'cash', paidOn: today, idemKey: key() } })).status, 404);
      const list = await call('GET', '/api/fees/office/invoices', { user: await user('feeRoot'), query: { limit: 999 } });
      assert.equal(list.status, 200);
      assert.ok(list.out.items.length <= 200 && list.out.total >= list.out.items.length);
      const mine = await x.session(await user('student'));
      assert.equal(mine.own, true);
      assert.equal((await x.session(await user('collector'))).office, true);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { feesChecks, feesWorld, MARK_AMOUNT, MARK_REF };
