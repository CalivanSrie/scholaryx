'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/fees');
const L = require('../server/lib/fees/ledger');
const R = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');
const money = require('../server/lib/money');

const ITEMS = [
  { code: 'DEMO-TUITION', kind: 'tuition', defaultSatang: 1500000, name: { en: 'Tuition fee (sample)', th: 'ค่าบำรุงการศึกษา (ตัวอย่าง)' } },
  { code: 'DEMO-LAB', kind: 'other', defaultSatang: 150000, name: { en: 'Laboratory fee (sample)', th: 'ค่าบำรุงห้องปฏิบัติการ (ตัวอย่าง)' } },
  { code: 'DEMO-TR-TH', kind: 'document', defaultSatang: 5000, name: { en: 'Transcript in Thai (sample)', th: 'ใบรายงานผลการศึกษาภาษาไทย (ตัวอย่าง)' } },
];

const lineOf = (item, quantity = 1) => ({ itemId: item.id, code: item.code, name: item.name, quantity, unitSatang: item.defaultSatang, amountSatang: quantity * item.defaultSatang });

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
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
  const term = terms[0] || null;
  const students = (await db.listUsers({ role: 'student', active: true, limit: 3 })).filter((u) => u.id);
  const due = R.addDays(today, 30);
  for (const [i, u] of students.entries()) {
    const lines = [lineOf(items.get('DEMO-TUITION')), lineOf(items.get('DEMO-LAB'))];
    if (i === 0) lines.push(lineOf(items.get('DEMO-TR-TH'), 2));
    const sourceKey = `demo|${u.id}|${term ? term.id : 'none'}`;
    if (await db.getFeeInvoiceBySource(sourceKey)) continue;
    console.log(`  ${dry ? 'would issue' : 'issued'} a ${term ? 'term' : 'sample'} invoice for ${u.studentId || u.id}, due ${due}`);
    added += 1;
    if (dry) continue;
    await db.issueFeeInvoice({
      studentId: u.id, unitId: u.orgUnitId || null, termId: term ? term.id : null, kind: term ? 'term' : 'other', dueOn: due, lines, currency: 'THB', totalSatang: money.sum(lines.map((l) => l.amountSatang)),
      sourceKey, idemHash: '', number: L.numberSpec('IV{YYYY}-{seq:6}', today), issuedBy: 'demo', issuedAt: now,
    });
  }
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
