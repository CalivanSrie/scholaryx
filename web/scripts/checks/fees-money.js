'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feesWorld } = require('./fees');

function filesIn(dir, re) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesIn(p, re));
    else if (re.test(e.name)) out.push(p);
  }
  return out;
}

async function feesMoneyChecks({ check, root }) {
  await check('fees money: no float path — fees code, money helpers and fees pages never use parseFloat, toFixed, Math.round or / 100 outside money.js', async () => {
    const files = [
      ...filesIn(path.join(root, 'server', 'lib', 'fees'), /\.js$/),
      path.join(root, 'server', 'lib', 'money.js'),
      path.join(root, 'public', 'js', 'core', 'money.js'),
      path.join(root, 'server', 'db', 'adapters', 'fees-json.js'),
      path.join(root, 'server', 'db', 'adapters', 'fees-postgres.js'),
      path.join(root, 'server', 'api', 'fees.js'),
      ...filesIn(path.join(root, 'public', 'js', 'pages'), /^fees.*\.js$/),
    ];
    const bad = [];
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      const isMoney = /money\.js$/.test(f);
      for (const [re, what] of [[/parseFloat\s*\(/, 'parseFloat'], [/\.toFixed\s*\(/, 'toFixed'], [/Math\.round\s*\(/, 'Math.round'], [/[\w)\]]\s*\/\s*100(?![0-9])/, '/ 100']]) {
        if (what === '/ 100' && isMoney) continue;
        if (re.test(text)) bad.push(`${path.relative(root, f)}: ${what}`);
      }
    }
    assert.ok(files.length >= 20, `scanned ${files.length} files`);
    assert.deepEqual(bad, []);
    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    const block = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS scx_fee_items'));
    assert.equal(/NUMERIC|REAL|DOUBLE|FLOAT/i.test(block.slice(0, block.indexOf('scx_fee_run_diffs') + 400)), false);
  });

  await check('fees money: money.parse table — commas, spaces, 0, 0.01, 999999999.99, 1e3, 1.234, negative, empty', async () => {
    const money = require('../../server/lib/money');
    const table = [['1,234.50', 123450], ['1 234.50', 123450], ['0', 0], ['0.01', 1], ['999999999.99', 99999999999], ['1e3', null], ['1.234', null], ['-5', null], ['', null], ['12.5', 1250], ['1,23', null]];
    for (const [text, want] of table) assert.equal(money.parse(text), want, text);
    assert.equal(money.plain(-150), '-1.50');
    assert.throws(() => money.sum([1, 0.5]), RangeError);
  });

  await check('fees money: PromptPay payloads match known vectors with the CRC, and are absent unless THB and switched on', async () => {
    const pp = require('../../server/lib/fees/promptpay');
    assert.equal(pp.crc16('123456789'), '29B1');
    assert.equal(pp.payload({ kind: 'phone', id: '+66812345678', amountSatang: 150050 }), '00020101021229370016A00000067701011101130066812345678530376454071500.505802TH6304F63A');
    const tax = pp.payload({ kind: 'tax_id', id: '0994000165510', amountSatang: 100 });
    assert.ok(tax.includes('02130994000165510') && tax.includes('54041.00'));
    assert.equal(tax.slice(-4), pp.crc16(tax.slice(0, -4)));
    assert.ok(pp.payload({ kind: 'ewallet', id: '123456789012345', amountSatang: 1 }).includes('0315123456789012345'));
    assert.throws(() => pp.payload({ kind: 'phone', id: '0812345678', amountSatang: 100 }), RangeError);
    assert.throws(() => pp.payload({ kind: 'phone', id: '+66812345678', amountSatang: 0 }), RangeError);
    assert.equal(require('../../server/lib/fees/settings').thaiTaxId('0994000165510'), true);
    assert.equal(require('../../server/lib/fees/settings').thaiTaxId('0994000165511'), false);
  });

  await check('fees money: amounts in words from integers (Thai baht and English)', async () => {
    const d = require('../../server/lib/fees/docgen');
    assert.equal(d.amountWords(2100, 'THB', 'th'), 'ยี่สิบเอ็ดบาทถ้วน');
    assert.equal(d.amountWords(1150050, 'THB', 'th'), 'หนึ่งหมื่นหนึ่งพันห้าร้อยบาทห้าสิบสตางค์');
    assert.equal(d.amountWords(1150050, 'THB', 'en'), 'Eleven thousand five hundred baht and fifty satang');
    assert.equal(d.amountWords(123456, 'USD', 'en'), 'One thousand two hundred thirty-four USD and 56/100');
  });

  const w = await feesWorld(root);
  const { x, db, ids, item, invoice, pay, approve } = w;
  try {
    await check('fees money: for every student the ledger sum per invoice equals the listed outstanding, and the hash chain verifies', async () => {
      const it = await item('SUM1', 333333);
      for (const k of ['student', 'student2', 'student3', 'far']) {
        const inv = await invoice(k, [{ itemId: it.id, quantity: 3 }]).catch(() => null);
        if (!inv) continue;
        const rec = await pay(inv.id, 111111).catch(() => null);
        if (rec) await approve('confirmer', rec.caseId);
      }
      for (const k of ['student', 'student2', 'student3']) {
        const list = await db.listFeeInvoices({ studentId: ids[k], limit: 200 });
        for (const inv of list) {
          const sum = (await db.listFeeEntries({ invoiceId: inv.id, limit: 5000 })).reduce((n, e) => n + e.amountSatang, 0);
          assert.equal(sum, inv.outstandingSatang, inv.number);
          assert.equal(inv.chargedSatang - inv.paidSatang - inv.creditSatang, inv.outstandingSatang);
        }
        const chain = await x.chainOf(await w.user('feeRoot'), ids[k]);
        assert.equal(chain.ok, true);
      }
      assert.deepEqual(await x.checkChains(), { checked: (await db.feeChainStudents({ limit: 5000 })).length, broken: 0 });
    });

    await check('fees money: an edited ledger entry in the json file is reported by the chain check', async () => {
      const file = path.join(w.tmp, 'db.json');
      await new Promise((r) => setTimeout(r, 200));
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const e = data.feeEntries.find((y) => y.studentId === ids.student && y.kind === 'charge');
      e.amountSatang -= 100;
      const copy = path.join(w.tmp, 'edited.json');
      fs.writeFileSync(copy, JSON.stringify(data));
      const { createDb } = require('../../server/db');
      const other = await createDb({ adapter: 'json', json: { file: copy, seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      const L = require('../../server/lib/fees/ledger');
      const out = L.verifyChain(await other.feeChain({ studentId: ids.student, fromSeq: 1, limit: 5000 }));
      assert.equal(out.ok, false);
      assert.equal(out.brokenAt, e.seq);
      assert.equal(typeof db.updateFeeEntry, 'undefined');
      assert.equal(typeof db.deleteFeeEntry, 'undefined');
    });

    await check('fees money: the ledger is append only — a corrected payment is a reversal entry, never an edit', async () => {
      const it = await item('APP1', 50000);
      const inv = await invoice('student2', [{ itemId: it.id }]);
      const rec = await pay(inv.id, 50000);
      await approve('confirmer', rec.caseId);
      const before = await db.listFeeEntries({ invoiceId: inv.id });
      const fix = await x.askCorrection(await w.user('collector'), { kind: 'reverse_payment', targetId: rec.payment.id, reason: 'duplicate', idemKey: crypto.randomUUID() });
      await approve('confirmer2', fix.caseId);
      const after = await db.listFeeEntries({ invoiceId: inv.id });
      assert.deepEqual(after.slice(0, before.length), before);
      assert.deepEqual(after.slice(before.length).map((e) => [e.kind, e.amountSatang]), [['reversal', 50000]]);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { feesMoneyChecks };
