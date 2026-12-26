'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createFeatures } = require('../server/lib/features');
const { createAccess } = require('../server/lib/access');
const { initVault } = require('../server/lib/vault');
const { createEngine } = require('../server/lib/workflow');
const approvals = require('../server/lib/approvals');
const docgen = require('../server/lib/docgen');
const { createFileStore } = require('../server/lib/uploads');
const { mayRead } = require('../server/lib/fees/docgen');
const { lockedMode } = require('../server/lib/site-mode');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/fees');
const L = require('../server/lib/fees/ledger');
const R = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');
const money = require('../server/lib/money');
const { QUICK_TRY } = require('../server/lib/site-mode');
const { facultyOf, sampleStudents } = require('./lib/demo-cast');

const ITEMS = [
  { code: 'TUI-01', kind: 'tuition', defaultSatang: 1900000, name: { en: 'Tuition fee', th: 'ค่าบำรุงการศึกษา' } },
  { code: 'LAB-02', kind: 'other', defaultSatang: 150000, name: { en: 'Laboratory fee', th: 'ค่าบำรุงห้องปฏิบัติการ' } },
  { code: 'DOC-TH', kind: 'document', defaultSatang: 5000, name: { en: 'Transcript in Thai', th: 'ใบแสดงผลการเรียนภาษาไทย' } },
];

const TERM_FEE = { eng: 1900000, it: 1800000, business: 1750000, sci: 1600000 };
const WITH_LAB = new Set(['eng', 'it', 'sci']);
const OVERDUE = new Set([4, 12, 20, 28]);
const INSTALMENTS = new Set([2, 10]);
const SLIPS = new Set([7, 15, 23]);
const PARTIAL = [500000, 925000, 1600000, 1200000];
const SLIP_PICTURE = path.join(__dirname, 'fixtures', 'demo-upload', 'sample.webp');

const lineOf = (item, quantity = 1, unitSatang = item.defaultSatang) => ({ itemId: item.id, code: item.code, name: item.name, quantity, unitSatang, amountSatang: quantity * unitSatang });

const paidOf = (i) => {
  if (i === 0) return 1000000;
  if (OVERDUE.has(i) || INSTALMENTS.has(i) || SLIPS.has(i) || i % 8 === 2) return 0;
  return [3, 4, 6].includes(i % 8) ? PARTIAL[Math.floor(i / 2) % PARTIAL.length] : 'all';
};

async function feeService(db, config, envState) {
  const settings = createSettings({ appConfig: config.app, envState });
  if (lockedMode() === 'demo') settings.siteMode = 'demo';
  initVault(settings);
  const features = createFeatures({ settings });
  const access = createAccess(config.app, { features });
  await access.reload(db);
  const uploads = createFileStore(path.resolve(process.env.SCX_UPLOAD_DIR || path.join(config.root, 'data', 'uploads')));
  const ctx = { db, settings, access, features, mail: null, uploads };
  ctx.workflow = createEngine({ db, access, settings, features: () => features });
  ctx.docgen = docgen.bind(docgen.createDocgen({ db, access, settings, branding: config.branding || {}, features }));
  return { ctx, access, fees: approvals.attach(ctx).fees };
}

async function arrangements(db, config, envState, students, today) {
  const { ctx, fees } = await feeService(db, config, envState);
  if (!fees.on()) return 0;
  const deciders = (await Promise.all([QUICK_TRY.approver, QUICK_TRY.staff, 'staff-005'].map((login) => db.findUserByLogin(login)))).filter(Boolean);
  const openInvoice = async (u) => (await db.listFeeInvoices({ studentId: u.id, status: 'issued', limit: 50 })).find((x) => String(x.sourceKey || '').startsWith(`demo|${u.id}|`) && x.outstandingSatang > 0);
  let added = 0;
  for (const [i, u] of students.entries()) {
    const planned = INSTALMENTS.has(i) && fees.config().installments.enabled;
    if (!planned && !(SLIPS.has(i) && fees.slipsOn())) continue;
    const invoice = await openInvoice(u);
    if (!invoice) continue;
    if (planned) {
      if ((await db.listFeePlans({ invoiceId: invoice.id, limit: 1 })).length) continue;
      const first = Math.ceil(invoice.outstandingSatang / 2);
      const { plan } = await fees.askPlan(u, {
        invoiceId: invoice.id, reason: 'family', idemKey: `demo-plan-${u.studentId}`,
        parts: [{ dueOn: invoice.dueOn, amountSatang: first }, { dueOn: R.addDays(invoice.dueOn, 45), amountSatang: invoice.outstandingSatang - first }],
      });
      for (const person of deciders) {
        const open = await db.getCase(plan.caseId);
        if (open.status !== 'pending') break;
        await ctx.workflow.decide(open.id, person, { action: 'approve', version: open.version }, { proven: true }).catch((err) => {
          if (![403, 404].includes(err.status)) throw err;
        });
      }
    } else {
      if ((await db.listFeePayments({ studentId: u.id, channel: 'slip', limit: 1 })).length) continue;
      const { file } = await fees.uploadSlip(u, fs.readFileSync(SLIP_PICTURE));
      await fees.sendSlip(u, { invoiceId: invoice.id, amountSatang: fees.slipAmount(invoice), paidOn: today, fileId: file.id, idemKey: `demo-slip-${u.studentId}` });
    }
    console.log(`  added ${planned ? 'an instalment plan' : 'a payment slip'} of ${u.studentId}`);
    added += 1;
  }
  return added;
}

async function receiptDocuments(db, config, envState, students) {
  const waiting = [];
  for (const u of students) {
    for (const p of await db.listFeePayments({ studentId: u.id, status: 'confirmed', limit: 200 })) {
      const r = p.receiptId && String(p.idemKey || '').startsWith('demo|pay|') ? await db.getFeeReceipt(p.receiptId) : null;
      if (r && r.status === 'valid' && !r.documentId) waiting.push([r, p.decidedBy || 'demo']);
    }
  }
  if (!waiting.length) return 0;
  const { access, fees } = await feeService(db, config, envState);
  if (!fees.on()) return 0;
  for (const [receipt, by] of waiting) {
    const reads = mayRead(access, await db.findUserById(by), await db.findUserById(receipt.studentId));
    await fees.receiptDocument(receipt, reads ? by : receipt.studentId);
  }
  console.log(`  made the PDF of ${waiting.length} receipt(s)`);
  return waiting.length;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo fees');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no fees.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const today = R.dayOf(Date.now(), timezone);
  const now = new Date().toISOString();
  let added = 0;
  const items = new Map();
  for (const x of ITEMS) {
    const found = (await db.listFeeItems({ q: x.code, limit: 20 })).find((y) => y.code === x.code);
    if (found) {
      items.set(x.code, found);
      continue;
    }
    console.log(`  ${dry ? 'would add' : 'added'} fee item ${x.code} ${money.plain(x.defaultSatang)}`);
    added += 1;
    if (dry) {
      items.set(x.code, { id: `fi_${crypto.randomUUID()}`, ...x });
      continue;
    }
    items.set(x.code, await db.saveFeeItem({ id: `fi_${crypto.randomUUID()}`, unitId: top.id, ...x, active: true, createdBy: 'demo', createdAt: now, updatedBy: 'demo', updatedAt: now }, { expectedVersion: 0 }));
  }
  const terms = (await db.listTerms()).sort((a, b) => String(b.startsOn || '').localeCompare(String(a.startsOn || '')));
  const term = terms.find((t) => t.status === 'teaching') || terms[0] || null;
  const earlier = term ? terms.find((t) => t.startsOn && term.startsOn && t.startsOn < term.startsOn) : null;
  const students = await sampleStudents(db, 60, 3);
  const cashier = (await db.findUserByLogin('staff-001')) || { id: 'demo' };
  const confirmer = (await db.findUserByLogin('staff-005')) || cashier;
  const due = R.addDays(today, 30);
  const before = new Date(Date.now() - 86400000).toISOString();
  const bill = async (u, forTerm, lines, dueOn, paid, issuedAt = now) => {
    const sourceKey = `demo|${u.id}|${forTerm ? forTerm.id : 'none'}`;
    if (await db.getFeeInvoiceBySource(sourceKey)) return;
    console.log(`  ${dry ? 'would issue' : 'issued'} a ${forTerm ? 'term' : 'sample'} invoice for ${u.studentId || u.id}, due ${dueOn}`);
    added += 1;
    if (dry) return;
    const total = money.sum(lines.map((l) => l.amountSatang));
    const { invoice } = await db.issueFeeInvoice({
      studentId: u.id, unitId: u.orgUnitId || null, termId: forTerm ? forTerm.id : null, kind: forTerm ? 'term' : 'other', dueOn, lines, currency: 'THB', totalSatang: total,
      sourceKey, idemHash: '', number: L.numberSpec('IV{YYYY}-{seq:6}', today), issuedBy: 'demo', issuedAt,
    });
    if (!paid || !invoice) return;
    const { payment } = await db.recordFeePayment({
      studentId: u.id, unitId: u.orgUnitId || null, invoiceId: invoice.id, amountSatang: paid === 'all' ? total : paid, currency: 'THB', channel: 'cash', paidOn: today, reference: '', slipFileId: null,
      recordedBy: cashier.id, recordedAt: now, idemKey: `demo|pay|${sourceKey}`, idemHash: '',
    });
    await db.confirmFeePayment({ id: payment.id, expectedVersion: payment.version, by: confirmer.id, at: now, lang: 'th', number: L.numberSpec('RC{YYYY}-{seq:6}', today) });
  };
  const many = students.length > 3;
  for (const [i, u] of students.entries()) {
    const faculty = facultyOf(u);
    const lines = [lineOf(items.get('TUI-01'), 1, TERM_FEE[faculty] || TERM_FEE.eng)];
    if (WITH_LAB.has(faculty)) lines.push(lineOf(items.get('LAB-02')));
    if (i === 0) lines.push(lineOf(items.get('DOC-TH'), 2));
    const later = OVERDUE.has(i) || INSTALMENTS.has(i) || SLIPS.has(i);
    await bill(u, term, lines, many && OVERDUE.has(i) ? R.addDays(today, -9) : due, many ? paidOf(i) : 0, later && many ? before : now);
    if (i === 0 && earlier && many) await bill(u, earlier, [lineOf(items.get('TUI-01'))], R.addDays(today, -90), 'all');
  }
  if (!dry && many) added += await arrangements(db, config, envState, students, today);
  if (!dry) added += await receiptDocuments(db, config, envState, students);
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
