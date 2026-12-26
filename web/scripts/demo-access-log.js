'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/access-log');
const { sampleStudents } = require('./lib/demo-cast');

const VIEWS = [
  { what: 'advisors.advisee', by: (s) => s.advisorId, at: '10:15' },
  { what: 'fees.student', by: 'staff-005', at: '13:40' },
  { what: 'absences.request', by: 'staff-001', at: '09:25' },
  { what: 'activities.hours', by: 'staff-006', at: '15:05' },
];
const DAY = 24 * 3600e3;
const OFFSET = 7 * 3600e3;

function workingDay(now, back) {
  let day = now + OFFSET;
  for (let left = back; left > 0;) {
    day -= DAY;
    if (![0, 6].includes(new Date(day).getUTCDay())) left -= 1;
  }
  return new Date(day).toISOString().slice(0, 10);
}

const demoId = (studentId, i) => `da_demo_${crypto.createHash('sha256').update(`${studentId}|${i}`).digest('hex').slice(0, 32)}`;

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo access log');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no data access log.`);
  if (!(await db.listOrgUnits()).some((u) => !u.parentId)) throw new Error('No organisation: start the server once first.');
  const students = await sampleStudents(db, 3);
  const spare = (await db.listUsers({ role: 'staff', active: true, limit: 1 }))[0];
  if (!students.length || !spare) throw new Error('No students or staff accounts yet: add some first.');
  const now = Date.now();
  const rows = [];
  for (const [n, s] of students.entries()) {
    for (const [i, view] of VIEWS.entries()) {
      const viewer = (typeof view.by === 'function' ? view.by(s) && await db.findUserById(view.by(s)) : await db.findUserByLogin(view.by)) || spare;
      if (viewer.id === s.id) continue;
      const at = new Date(`${workingDay(now, i + 1 + n)}T${view.at}:00+07:00`).toISOString();
      rows.push({ id: demoId(s.id, i), subjectId: s.id, viewerId: viewer.id, viewerKind: 'user', viewerRef: null, what: view.what, ref: s.id, unitId: s.orgUnitId || null, at });
    }
  }
  const have = new Set();
  for (const st of students) for (const r of await db.listDataAccess({ subjectId: st.id, limit: 5000 })) have.add(r.id);
  const fresh = rows.filter((r) => !have.has(r.id));
  for (const r of fresh) console.log(`  ${dry ? 'would add' : 'added'} ${r.what} for ${r.subjectId}`);
  if (!dry && fresh.length) await db.addDataAccess(fresh);
  console.log(fresh.length ? `${fresh.length} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && fresh.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
