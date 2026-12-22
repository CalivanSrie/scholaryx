'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/quality');
const L = require('../server/lib/academics/legacy');
const AR = require('../server/lib/academics/rules');
const BR = require('../server/lib/bookings/rules');

const DB_CHECKS = ['students_no_advisor', 'students_advisor_unconfirmed', 'sections_no_teacher', 'terms_no_dates', 'terms_no_events', 'courses_no_english',
  'curricula_no_courses', 'accounts_no_unit', 'org_units_no_code', 'exam_slots_no_room', 'grades_missing', 'fee_items_unpriced'];
const SAMPLE_ORDER = ['curricula_no_courses', 'courses_no_english', 'sections_no_teacher', 'students_no_advisor'];

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo data quality items');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no data quality checks.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const today = BR.dayOf(Date.now(), AR.DEFAULT_SETTINGS.timezone);
  const terms = (await db.listTerms()).sort(L.compareTerms);
  const current = terms.length ? AR.currentTermOf(terms, { today }) : '';
  const at = terms.findIndex((t) => t.id === current);
  const termIds = at < 0 ? [] : [current, ...(terms[at + 1] ? [terms[at + 1].id] : [])];
  const filter = { rootId: top.id, unitIds: null, today, termIds, ignored: 'all' };
  const found = {};
  for (const key of DB_CHECKS) {
    found[key] = await db.qualityCount(key, filter);
    console.log(`  ${key}: ${found[key]}`);
  }
  const key = SAMPLE_ORDER.find((k) => found[k] > 0);
  if (!key) {
    console.log('Nothing to ignore as a sample.');
    process.exit(0);
  }
  const item = (await db.qualityList(key, { ...filter, limit: 1 })).items[0];
  if (await db.findQualityIgnore(key, item.ref)) {
    console.log('The sample ignored item was already there.');
    process.exit(0);
  }
  console.log(`  ${dry ? 'would ignore' : 'ignored'} one ${key} item until ${addDays(today, 30)} (reason: later)`);
  if (!dry) {
    await db.saveQualityIgnore({ id: `qi_${crypto.randomUUID()}`, check: key, ref: item.ref, reason: 'later', until: addDays(today, 30), unitId: item.unitId || top.id, by: 'demo', at: new Date().toISOString() }, { expectedVersion: 0 });
    if (db.name === 'json') console.log('Restart the server so it reads the new records; the daily scan fills the counts about 30 seconds after the start.');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
