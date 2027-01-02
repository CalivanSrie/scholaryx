'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feesWorld } = require('./fees');

const PLANS_ON = { installments: { enabled: true, maxParts: 3, minPartSatang: 1000, lastDueDays: 180 } };

async function feesRereviewChecks({ check, root }) {
  const w = await feesWorld(root);
  const { x, db, ids, user, units, item, invoice, pay, approve, today, key } = w;
  const money = require('../../server/lib/money');
  const freshStudent = async (name) => {
    const id = (await db.createUser({ studentId: `fr${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name, faculty: '', passwordHash: 'x',
      role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] })).id;
    await w.access.reload(db);
    return id;
  };
  const twoParts = (amount, a, b) => [{ dueOn: x.addDays(today, a), amountSatang: amount / 2 }, { dueOn: x.addDays(today, b), amountSatang: amount / 2 }];
  try {
    await check('fees re-review: a cancelled invoice with two lines of one item at different prices is reissued at those same prices', async () => {
      const it = await item('RR1', 500000);
      const inv = (await x.manualInvoice(await user('feeRoot'), { studentId: ids.student2, lines: [{ itemId: it.id, quantity: 1, unitSatang: 500000 }, { itemId: it.id, quantity: 3, unitSatang: 100000 }], idemKey: key() })).invoice;
      assert.equal(inv.totalSatang, 800000);
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', replacement: { lines: [{ itemId: it.id, quantity: 1 }, { itemId: it.id, quantity: 3 }] }, idemKey: key() });
      await approve('confirmer', fix.caseId);
      const fresh = await db.getFeeInvoice((await db.getFeeInvoice(inv.id)).replacedBy);
      assert.deepEqual(fresh.lines.map((l) => [l.quantity, l.unitSatang, l.amountSatang]), [[1, 500000, 500000], [3, 100000, 300000]]);
      assert.equal(fresh.totalSatang, 800000);
    });

    await check('fees re-review: the amount printed beside the PromptPay code on the invoice PDF is the next installment part, as in the code', async () => {
      await x.saveConfig(await user('feeRoot'), { ...PLANS_ON, promptPay: { enabled: true, kind: 'phone', id: '+66812345678', name: 'Example University' } });
      try {
        const s = await freshStudent('PromptPay Plan');
        const it = await item('RRQ', 1000000);
        const inv = await invoice(s, [{ itemId: it.id }]);
        const plan = await x.askPlan(await user(s), { invoiceId: inv.id, parts: twoParts(1000000, 10, 40), reason: 'income', idemKey: key() });
        await approve('confirmer', plan.plan.caseId);
        const me = await user(s);
        const own = await x.ownInvoice(me, inv.id);
        assert.equal(x.promptPayFor(own).amountSatang, 500000);
        const src = require('../../server/lib/docgen').SOURCES.get('fees.qr_amount');
        const shown = await src.resolve(me, { lang: 'en', db, access: w.access, settings: w.settings, fields: { invoice_id: inv.id }, viewer: me, preview: false });
        assert.equal(shown, money.format(500000, 'THB', 'en'));
      } finally {
        await x.saveConfig(await user('feeRoot'), { promptPay: { enabled: false, kind: 'phone', id: '', name: '' } });
      }
    });

    await check('fees re-review: a bank file whose approval case was made but could not be announced leaves no batch behind, so the same file can be imported again', async () => {
      const it = await item('RRB', 9100);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const rows = [{ line: 2, invoiceId: inv.id, studentId: ids.student3, unitId: units.dept.id, currency: 'THB', amountSatang: 9100, paidOn: today, reference: `RRB${crypto.randomBytes(3).toString('hex')}` }];
      const sha = crypto.randomBytes(32).toString('hex');
      const real = x.startCase;
      let made = null;
      x.startCase = async (args) => {
        await real(args);
        made = args.id;
        throw new Error('announce down');
      };
      try {
        await assert.rejects(x.importBatch(await user('collector'), rows, sha), /announce down/);
      } finally {
        x.startCase = real;
      }
      assert.ok(made);
      assert.notEqual((await db.getCase(made)).status, 'pending');
      assert.equal(await db.countFeePayments({ invoiceId: inv.id }), 0);
      assert.equal((await db.listFeeBatches({ limit: 5000 })).some((b) => b.fileSha256 === sha), false);
      const out = await x.importBatch(await user('collector'), rows, sha);
      assert.equal(out.payments.length, 1);
    });

    await check('fees re-review: a bank file preview takes at most as many rows as one batch can commit', async () => {
      const def = require('../../server/lib/imports').getType('fee-payments');
      assert.equal(def.maxRows, 2000);
    });

    await check('fees re-review: an installment part paid on time gets no overdue notice when a later part is overdue', async () => {
      await x.saveConfig(await user('feeRoot'), { ...PLANS_ON, hold: { registration: true, graceDays: 0 } });
      const s = await freshStudent('Notice Plan');
      const it = await item('RRN', 1000000);
      const inv = await invoice(s, [{ itemId: it.id }]);
      const parts = twoParts(1000000, 1, 10);
      const plan = await x.askPlan(await user(s), { invoiceId: inv.id, parts, reason: 'income', idemKey: key() });
      await approve('confirmer', plan.plan.caseId);
      const rec = await pay(inv.id, 500000);
      await approve('confirmer', rec.caseId);
      const since = Date.now() - 864e5;
      x.clock = () => Date.now() + 15 * 864e5;
      try {
        const late = (await x.noticesFor(await user(s), since)).filter((n) => n.kind === 'fee_overdue' && n.title.en.startsWith(inv.number));
        assert.deepEqual(late.map((n) => n.title.en), [`${inv.number}: overdue since ${parts[1].dueOn}`]);
      } finally {
        x.clock = () => Date.now();
      }
    });

    await check('fees re-review: a ledger entry whose bucket was removed breaks the chain', async () => {
      const L = require('../../server/lib/fees/ledger');
      const it = await item('RRL', 4100);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const chain = await db.feeChain({ studentId: ids.student3, fromSeq: 1, limit: 5000 });
      assert.equal(L.verifyChain(chain).ok, true);
      const edited = chain.map((e) => {
        if (e.invoiceId !== inv.id || e.kind !== 'charge') return e;
        const { bucket, ...rest } = e;
        return rest;
      });
      assert.equal(L.verifyChain(edited).ok, false);
    });

    await check('fees re-review: an installment request sent while its invoice is being cancelled has its case closed, also when the cancellation is run again', async () => {
      await x.saveConfig(await user('feeRoot'), PLANS_ON);
      const s = await freshStudent('Race Plan');
      const it = await item('RRX', 100000);
      const inv = await invoice(s, [{ itemId: it.id }]);
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', idemKey: key() });
      const real = db.cancelFeeInvoice;
      let late = null;
      db.cancelFeeInvoice = async (args) => {
        db.cancelFeeInvoice = real;
        late = await x.askPlan(await user(s), { invoiceId: inv.id, parts: twoParts(100000, 10, 20), reason: 'income', idemKey: key() });
        return real(args);
      };
      try {
        await approve('confirmer', fix.caseId);
      } finally {
        db.cancelFeeInvoice = real;
      }
      assert.ok(late);
      assert.equal((await db.getFeePlan(late.plan.id)).status, 'cancelled');
      assert.equal((await db.getCase(late.plan.caseId)).status, 'cancelled');
      const inv2 = await invoice(s, [{ itemId: it.id }]);
      const plan2 = await x.askPlan(await user(s), { invoiceId: inv2.id, parts: twoParts(100000, 10, 20), reason: 'income', idemKey: key() });
      const fix2 = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv2.id, reason: 'error', idemKey: key() });
      const realCancel = x.cancelCase;
      x.cancelCase = async () => {};
      try {
        await approve('confirmer', fix2.caseId);
      } finally {
        x.cancelCase = realCancel;
      }
      assert.equal((await db.getCase(plan2.plan.caseId)).status, 'pending');
      await x.reversalDecided(await db.getCase(fix2.caseId));
      assert.equal((await db.getCase(plan2.plan.caseId)).status, 'cancelled');
    });

    await check('fees re-review: a site address with a trailing slash still gives fee receipts the full public address', async () => {
      const real = w.settings.get;
      w.settings.get = () => ({ ...real(), site: { publicUrl: 'https://docs.example.ac.th/' } });
      try {
        assert.equal(x.publicOrigin(), 'https://docs.example.ac.th');
      } finally {
        w.settings.get = real;
      }
      w.settings.get = () => ({ ...real(), site: { publicUrl: 'https://docs.example.ac.th/path' } });
      try {
        assert.equal(x.publicOrigin(), '');
      } finally {
        w.settings.get = real;
      }
    });

    await check('fees re-review: correction and installment cases link to the invoice or receipt they are about, and the office page opens it', async () => {
      const defs = {};
      require('../../server/lib/approvals/fees').registerTypes({ registerType: (t, d) => { defs[t] = d; } }, () => ({}));
      const T = require('../../server/lib/fees').TYPES;
      assert.equal(defs[T.payment].href({ id: 'wf_a', payload: { number: 'IV2026-000001' } }), '/fees-office?case=wf_a');
      assert.equal(defs[T.batch].href({ id: 'wf_b', payload: {} }), '/fees-office?case=wf_b');
      assert.equal(defs[T.reversal].href({ id: 'wf_c', payload: { kind: 'cancel_invoice', number: 'IV2026-000001' } }), '/fees-office?invoice=IV2026-000001');
      assert.equal(defs[T.reversal].href({ id: 'wf_d', payload: { kind: 'reverse_payment', number: 'IV2026-000002' } }), '/fees-office?invoice=IV2026-000002');
      assert.equal(defs[T.reversal].href({ id: 'wf_e', payload: { kind: 'reissue_receipt', number: 'RC2026-000003' } }), '/fees-office?receipt=RC2026-000003');
      assert.equal(defs[T.installment].href({ id: 'wf_f', payload: { number: 'IV2026-000004' } }), '/fees-office?invoice=IV2026-000004');
      const page = require('node:fs').readFileSync(require('node:path').join(root, 'public', 'js', 'pages', 'fees-office.js'), 'utf8');
      assert.match(page, /get\('invoice'\)/);
      assert.match(page, /get\('receipt'\)/);
    });

    await check('fees re-review: a cancel-invoice approval whose replacement can no longer be built fails its effect so it is retried and reported, and the invoice stays issued', async () => {
      const it = await item('RRE', 3000);
      const other = await item('RRF', 3500);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const fix = await x.askCorrection(await user('collector'), { kind: 'cancel_invoice', targetId: inv.id, reason: 'error', replacement: { lines: [{ itemId: other.id }] }, idemKey: key() });
      await x.saveItem(await user('feeRoot'), other.id, { active: false, version: other.version });
      const c = await db.getCase(fix.caseId);
      await assert.rejects(x.reversalDecided({ ...c, status: 'approved' }), (e) => e.code === 'correction_changed');
      assert.equal((await db.getFeeInvoice(inv.id)).status, 'issued');
    });

    await check('fees re-review: a request head too large for the server is answered 431 even while the client is still sending it, instead of a reset connection', async () => {
      const http = require('node:http');
      const net = require('node:net');
      const { clientErrorHandler } = require('../../server/lib/http');
      assert.equal(typeof clientErrorHandler, 'function');
      const src = require('node:fs').readFileSync(require('node:path').join(root, 'server', 'index.js'), 'utf8');
      assert.match(src, /server\.on\('clientError', clientErrorHandler\(\)\)/);
      assert.match(src, /writeHead\(500, \{ \.\.\.BARE_HEADERS,/);
      const server = http.createServer((req, res) => res.end('ok'));
      server.on('clientError', clientErrorHandler());
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address();
        const send = (head) => new Promise((resolve) => {
          const s = net.connect(port, '127.0.0.1');
          let got = '';
          s.on('data', (d) => { got += d; });
          s.on('error', (e) => resolve(e.code));
          s.on('end', () => {
            s.end();
            for (const line of ['X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) assert.ok(got.includes(line), `${line} is missing`);
            resolve(got.split('\r\n')[0]);
          });
          s.write(head);
        });
        for (const size of [50000, 400000]) assert.equal(await send(`GET /api/fees/office/invoices?q=${'a'.repeat(size)} HTTP/1.1\r\nHost: x\r\n\r\n`), 'HTTP/1.1 431 Request Header Fields Too Large');
        assert.equal(await send('BREW / HTTP/1.1\r\nHost: x\r\n\r\n'), 'HTTP/1.1 400 Bad Request');
        const ok = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/x?a=1', agent: false }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
        assert.equal(ok, 200);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  } finally {
    w.cleanup();
  }
}

function pgClient() {
  const pg = require('pg');
  const { loadConfig } = require('../../server/lib/config');
  const opts = (loadConfig().database || {}).postgres || {};
  return new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
}

async function feesRereviewPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const L = require('../../server/lib/fees/ledger');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const tag = `fy${crypto.randomBytes(4).toString('hex')}`;
  const at = '2031-03-03T03:00:00.000Z';
  const number = (kind) => L.numberSpec(`${kind}${tag}-{seq:6}`, '2031-03-03');
  const issue = (studentId, amountSatang, n, dueOn = '2031-04-01') => db.issueFeeInvoice({ studentId, unitId: null, termId: null, kind: 'other', dueOn,
    lines: [{ itemId: `fi_${tag}`, code: 'RR', name: { en: 'Re-review', th: 'Re-review' }, quantity: 1, unitSatang: amountSatang, amountSatang }], currency: 'THB', totalSatang: amountSatang,
    sourceKey: `rr|${tag}|${studentId}|${n}`, idemHash: '', number: number('I'), issuedBy: 'fy', issuedAt: at });
  const planOf = (inv, status, idemKey) => ({ invoiceId: inv.id, studentId: inv.studentId, parts: [{ n: 1, dueOn: '2031-05-01', amountSatang: 50000 }, { n: 2, dueOn: '2031-06-01', amountSatang: 50000 }], reason: null,
    status, caseId: null, createdBy: 'fy', createdAt: at, decidedAt: status === 'approved' ? at : null, idemKey, idemHash: 'h' });
  const client = pgClient();
  await client.connect();
  try {
    await check('fees re-review (postgres): two installment requests sent at once with one key give the same plan, not plan_exists', async () => {
      const { invoice: inv } = await issue(`${tag}s1`, 100000, 1);
      const k = `pl|${tag}|same`;
      const both = await Promise.allSettled([db.saveFeePlan(planOf(inv, 'pending', k), { expectedVersion: 0 }), db.saveFeePlan(planOf(inv, 'pending', k), { expectedVersion: 0 })]);
      assert.deepEqual(both.filter((y) => y.status === 'rejected').map((y) => y.reason.field || y.reason.message), []);
      assert.equal(new Set(both.map((y) => y.value.id)).size, 1);
      await assert.rejects(db.saveFeePlan(planOf(inv, 'pending', `pl|${tag}|other`), { expectedVersion: 0 }), (e) => e.field === 'plan_exists');
    });

    await check('fees re-review (postgres): office counts and the student list follow an approved plan for overdue', async () => {
      const uid = `${tag}u1`;
      await client.query("INSERT INTO scx_users (id, student_id, email, name, password_hash, role) VALUES ($1, $2, $3, 'Re-review Plan', 'x', 'student')", [uid, `${tag}n1`, `${tag}@example.org`]);
      await client.query("INSERT INTO scx_user_roles (user_id, role_id, scope_unit_id) VALUES ($1, 'student', NULL)", [uid]);
      const { invoice: inv } = await issue(uid, 100000, 2, '2031-04-01');
      await db.saveFeePlan(planOf(inv, 'approved', `pl|${tag}|u1`), { expectedVersion: 0 });
      const counts = async (day) => db.feeCounts({ today: day });
      const listed = async (day) => (await db.feeStudents({ q: `${tag}n1`, day, limit: 5 })).find((s) => s.userId === uid);
      const before = await counts('2031-04-10');
      const after = await counts('2031-05-10');
      assert.equal(after.overdue - before.overdue >= 1, true);
      assert.equal((await listed('2031-04-10')).overdue, 0);
      assert.equal((await listed('2031-05-10')).overdue, 1);
      assert.equal(await db.countFeeStudents({ q: `${tag}n1`, overdueOn: '2031-05-10' }), 1);
      assert.equal(await db.countFeeStudents({ q: `${tag}n1`, overdueOn: '2031-04-10' }), 0);
    });
  } finally {
    await client.query('DELETE FROM scx_fee_plans WHERE student_id LIKE $1', [`${tag}%`]).catch(() => {});
    for (const t of ['scx_fee_entries', 'scx_fee_invoices']) await client.query(`DELETE FROM ${t} WHERE student_id LIKE $1`, [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_fee_counters WHERE prefix LIKE $1', [`%${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_user_roles WHERE user_id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { feesRereviewChecks, feesRereviewPostgresChecks };
