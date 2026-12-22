'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feesWorld } = require('./fees');

const seqOf = (number) => Number(String(number).slice(-6));
const gapless = (numbers) => {
  const seqs = numbers.map(seqOf).sort((a, b) => a - b);
  return seqs.every((n, i) => i === 0 || n === seqs[i - 1] + 1);
};

async function feesRaceChecks({ check, root }) {
  const w = await feesWorld(root);
  const { x, db, item, invoice, pay, approve, today } = w;
  const codeOf = (r) => (r.status === 'rejected' ? r.reason.code : 'ok');
  try {
    await check('fees race: 50 concurrent payments on one invoice never pass the outstanding — the rest are over_outstanding', async () => {
      const it = await item('RACE1', 10000);
      const inv = await invoice('student', [{ itemId: it.id, quantity: 10 }]);
      const collector = await w.user('collector');
      const all = await Promise.allSettled(Array.from({ length: 50 }, () => x.recordPayment(collector, { invoiceId: inv.id, amountSatang: 10000, channel: 'cash', paidOn: today, idemKey: crypto.randomUUID() })));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 10);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['over_outstanding']);
      const after = await db.getFeeInvoice(inv.id);
      assert.equal(after.pendingSatang, 100000);
      assert.ok(after.outstandingSatang - after.pendingSatang >= 0);
    });

    await check('fees race: 100 concurrent confirmations give 100 unique gapless receipt numbers, one entry and one document each', async () => {
      const it = await item('RACE2', 5000);
      const made = [];
      for (let i = 0; i < 100; i += 1) {
        const inv = await invoice(i % 2 ? 'student2' : 'student3', [{ itemId: it.id }]);
        made.push(await pay(inv.id, 5000));
      }
      const before = new Set((await db.listFeeReceipts({ limit: 5000 })).map((r) => r.id));
      const all = await Promise.allSettled(made.map((m) => approve(m === made[0] ? 'confirmer2' : 'confirmer', m.caseId)));
      assert.deepEqual(all.filter((y) => y.status === 'rejected').map((y) => y.reason && y.reason.message), []);
      const fresh = (await db.listFeeReceipts({ limit: 5000 })).filter((r) => !before.has(r.id));
      assert.equal(fresh.length, 100);
      assert.equal(new Set(fresh.map((r) => r.number)).size, 100);
      assert.ok(gapless(fresh.map((r) => r.number)), 'receipt numbers have no gaps');
      for (const m of made.slice(0, 10)) {
        const entries = (await db.listFeeEntries({ invoiceId: m.payment.invoiceId })).filter((e) => e.kind === 'payment');
        assert.equal(entries.length, 1);
      }
      const docs = new Set(fresh.map((r) => r.documentId).filter(Boolean));
      assert.equal(docs.size, fresh.filter((r) => r.documentId).length);
    });

    await check('fees race: the same payment confirmed twice at once gives one receipt and one ledger entry', async () => {
      const it = await item('RACE3', 7000);
      const inv = await invoice('student', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 7000);
      const p = await db.getFeePayment(rec.payment.id);
      const confirmer = await w.user('confirmer');
      const both = await Promise.allSettled([x.confirmPayment(p, confirmer.id), x.confirmPayment(p, confirmer.id)]);
      assert.ok(both.some((y) => y.status === 'fulfilled'));
      assert.equal((await db.listFeeReceipts({ invoiceId: inv.id })).length, 1);
      assert.equal((await db.listFeeEntries({ invoiceId: inv.id })).filter((e) => e.kind === 'payment').length, 1);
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

async function feesRacePostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const L = require('../../server/lib/fees/ledger');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const at = '2031-03-03T03:00:00.000Z';
  const number = (kind) => L.numberSpec(`${kind}${tag}-{seq:6}`, '2031-03-03');
  const line = (amountSatang) => [{ itemId: `fi_${tag}`, code: 'RACE', name: { en: 'Race', th: 'Race' }, quantity: 1, unitSatang: amountSatang, amountSatang }];
  const issue = (studentId, amountSatang, n) => db.issueFeeInvoice({ studentId, unitId: null, termId: null, kind: 'other', dueOn: '2031-04-01', lines: line(amountSatang), currency: 'THB', totalSatang: amountSatang,
    sourceKey: `race|${tag}|${studentId}|${n}`, idemHash: '', number: number('I'), issuedBy: 'fx', issuedAt: at });
  const payment = (inv, amountSatang) => ({
    studentId: inv.studentId, unitId: null, invoiceId: inv.id, amountSatang, currency: 'THB', channel: 'cash', paidOn: '2031-03-03', reference: '', caseId: null,
    recordedBy: 'fx', recordedAt: at, idemKey: `st|${crypto.randomUUID()}`, idemHash: '',
  });
  const fieldOf = (r) => (r.status === 'rejected' ? r.reason.field || r.reason.code : 'ok');
  try {
    await check('fees race (postgres): 50 concurrent payments on one invoice never pass the outstanding; 100 concurrent confirmations give gapless unique receipt numbers', async () => {
      const { invoice: inv } = await issue(`${tag}s0`, 100000, 0);
      const all = await Promise.allSettled(Array.from({ length: 50 }, () => db.recordFeePayment(payment(inv, 10000))));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 10);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(fieldOf))], ['over_outstanding']);
      const pays = [];
      for (let i = 0; i < 100; i += 1) {
        const { invoice } = await issue(`${tag}s${1 + (i % 20)}`, 5000, i + 1);
        pays.push((await db.recordFeePayment(payment(invoice, 5000))).payment);
      }
      const done = await Promise.allSettled(pays.map((p) => db.confirmFeePayment({ id: p.id, expectedVersion: p.version, by: 'fxc', at, lang: 'th', number: number('R') })));
      assert.deepEqual(done.filter((y) => y.status === 'rejected').map((y) => y.reason.message), []);
      const numbers = done.map((y) => y.value.receipt.number);
      assert.equal(new Set(numbers).size, 100);
      assert.ok(gapless(numbers));
      assert.equal(Math.min(...numbers.map(seqOf)), 1);
      const again = await Promise.allSettled([pays[0], pays[0]].map((p) => db.confirmFeePayment({ id: p.id, expectedVersion: p.version, by: 'fxc', at, lang: 'th', number: number('R') })));
      assert.ok(again.every((y) => y.status === 'rejected' || y.value.existing));
      assert.equal((await db.listFeeReceipts({ invoiceId: pays[0].invoiceId })).length, 1);
    });

    await check('fees race (postgres): a bank file with two rows for one invoice up to its outstanding is accepted once, and its payments carry the batch case', async () => {
      const { invoice: inv } = await issue(`${tag}s90`, 1000000, 90);
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      const row = (amountSatang, reference) => ({ ...payment(inv, amountSatang), channel: 'bank_file', reference, idemKey: `bf|${tag}|${reference}` });
      const out = await db.addFeeBatch({ fileSha256: crypto.randomBytes(32).toString('hex'), unitId: null, caseId, by: 'fx', at }, [row(600000, `${tag}TX1`), row(400000, `${tag}TX2`)]);
      assert.equal(out.payments.length, 2);
      assert.ok(out.payments.every((p) => p.caseId === caseId));
      await assert.rejects(db.addFeeBatch({ fileSha256: crypto.randomBytes(32).toString('hex'), unitId: null, caseId: null, by: 'fx', at }, [row(1, `${tag}TX3`)]), (e) => e.field === 'over_outstanding');
    });

    await check('fees race (postgres): an invoice under an approved plan is overdue only when a plan part is past the cut-off day, in lists and student counts', async () => {
      const { invoice: inv } = await issue(`${tag}s91`, 100000, 91);
      const overdue = async (day) => (await db.listFeeInvoices({ studentId: inv.studentId, overdueOn: day, limit: 5 })).map((i) => i.id);
      assert.deepEqual(await overdue('2031-04-10'), [inv.id]);
      await db.saveFeePlan({ invoiceId: inv.id, studentId: inv.studentId, parts: [{ n: 1, dueOn: '2031-05-01', amountSatang: 50000 }, { n: 2, dueOn: '2031-06-01', amountSatang: 50000 }], reason: null,
        status: 'approved', caseId: null, createdBy: 'fx', createdAt: at, decidedAt: at, idemKey: `pl|${tag}`, idemHash: '' }, { expectedVersion: 0 });
      assert.deepEqual(await overdue('2031-04-10'), []);
      assert.deepEqual(await overdue('2031-05-10'), [inv.id]);
      assert.equal((await db.countFeeInvoices({ studentId: inv.studentId, overdueOn: '2031-05-10' })), 1);
    });
  } finally {
    await (async () => {
      const c = pgClient();
      await c.connect();
      await c.query('DELETE FROM scx_fee_plans WHERE student_id LIKE $1', [`${tag}%`]).catch(() => {});
      await c.end();
    })();
    const client = pgClient();
    await client.connect();
    await client.query('DELETE FROM scx_fee_batches WHERE id IN (SELECT batch_id FROM scx_fee_payments WHERE student_id LIKE $1)', [`${tag}%`]).catch(() => {});
    for (const t of ['scx_fee_receipts', 'scx_fee_entries', 'scx_fee_payments', 'scx_fee_invoices']) await client.query(`DELETE FROM ${t} WHERE student_id LIKE $1`, [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_fee_counters WHERE prefix LIKE $1', [`%${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

async function feesScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const client = pgClient();
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const students = Math.max(1000, Math.min(10000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000));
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
  let unitId = null;
  try {
    await check(`fees scale (postgres): ${students} students × 24 invoices and 4 entries each — feeStudents, listFeeInvoices, feeBalances, feeOverdue, feeCounts and a 2,000-student billing read are one query each`, async () => {
      const top = (await client.query('SELECT id FROM scx_org_units WHERE parent_id IS NULL LIMIT 1')).rows[0];
      if (top) {
        unitId = `ou_${tag}`;
        await client.query(`INSERT INTO scx_org_units (id, kind, parent_id, code, name) VALUES ($1, 'department', $2, $1, '{"en":"Fee scale"}')`, [unitId, top.id]);
      }
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, password_hash, role, org_unit_id)
        SELECT $1 || 'u' || lpad(n::text, 6, '0'), $1 || lpad(n::text, 6, '0'), $1 || n || '@example.org', 'Fee ' || n, 'x', 'student', $3 FROM generate_series(1, $2) n`, [tag, students, unitId]);
      await client.query(`INSERT INTO scx_user_roles (user_id, role_id, scope_unit_id) SELECT $1 || 'u' || lpad(n::text, 6, '0'), 'student', $3 FROM generate_series(1, $2) n`, [tag, students, unitId]);
      await client.query(`INSERT INTO scx_fee_invoices (id, number, student_id, unit_id, term_id, kind, status, currency, total_satang, due_on, lines, source_key, issued_by, issued_at)
        SELECT 'inv_' || $1 || '_' || n, 'IV' || $1 || '-' || n, $1 || 'u' || lpad((n % $2 + 1)::text, 6, '0'), $3, 't' || $1 || (n % 24), 'term', 'issued', 'THB', 100000,
          to_char(DATE '2030-01-01' + (n % 700), 'YYYY-MM-DD'), '[]', 'scale|' || $1 || '|' || n, 'fx', now() FROM generate_series(0, $2 * 24 - 1) n`, [tag, students, unitId]);
      await client.query(`INSERT INTO scx_fee_entries (id, student_id, seq, invoice_id, term_id, kind, bucket, amount_satang, currency, idem_key, by_user, at, prev_hash, hash)
        SELECT 'fe_' || $1 || '_' || n || '_' || k, $1 || 'u' || lpad((n % $2 + 1)::text, 6, '0'), (n / $2) * 4 + k + 1, 'inv_' || $1 || '_' || n, 't' || $1 || (n % 24),
          CASE WHEN k = 0 THEN 'charge' ELSE 'payment' END, CASE WHEN k = 0 THEN 'charge' ELSE 'payment' END, CASE WHEN k = 0 THEN 100000 ELSE -20000 END, 'THB',
          'scale|' || $1 || '|' || n || '|' || k, 'fx', now(), 'x', 'x'
        FROM generate_series(0, $2 * 24 - 1) n, generate_series(0, 3) k`, [tag, students]);
      await client.query('ANALYZE scx_fee_invoices; ANALYZE scx_fee_entries; ANALYZE scx_users');
      const units = unitId ? [unitId] : null;
      const one = `${tag}u000001`;
      const list = await counted(() => db.feeStudents({ unitIds: units || undefined, q: tag, limit: 50 }));
      assert.equal(list.n, 1);
      assert.equal(list.out.length, 50);
      assert.ok(list.out.every((s) => s.outstandingSatang === 24 * 40000));
      const inv = await counted(() => db.listFeeInvoices({ unitIds: units || undefined, termId: `t${tag}3`, outstanding: true, limit: 200 }));
      assert.equal(inv.n, 1);
      assert.equal(inv.out.length, 200);
      const bal = await counted(() => db.feeBalances({ studentId: one }));
      assert.equal(bal.n, 1);
      assert.equal(bal.out.invoices.length, 24);
      const over = await counted(() => db.feeOverdue({ studentId: one, today: '2035-01-01', graceDays: 0 }));
      assert.equal(over.n, 1);
      assert.equal(over.out.invoices, 24);
      const counts = await counted(() => db.feeCounts({ unitIds: units || undefined, today: '2035-01-01' }));
      assert.equal(counts.n, 1);
      if (units) assert.equal(counts.out.invoices, students * 24);
      const chunk = await counted(() => db.studentsForBilling({ unitIds: units || undefined, afterId: `${tag}u`, limit: 2000 }));
      assert.equal(chunk.n, 1);
      assert.equal(chunk.out.length, 2000);
      const ids = chunk.out.map((s) => s.id);
      const credits = await counted(() => db.termCredits({ termId: `t${tag}3`, userIds: ids.slice(0, 500) }));
      assert.equal(credits.n, 1);
      const had = await counted(() => db.listFeeInvoices({ termId: `t${tag}3`, kind: 'term', studentIds: ids, limit: 5000 }));
      assert.equal(had.n, 1);
    });
  } finally {
    await client.query('DELETE FROM scx_fee_entries WHERE student_id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_fee_invoices WHERE student_id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}%`]).catch(() => {});
    if (unitId) await client.query('DELETE FROM scx_org_units WHERE id = $1', [unitId]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { feesRaceChecks, feesRacePostgresChecks, feesScaleChecks };
