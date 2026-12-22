'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/access-log');

const KINDS = ['advisors.advisee', 'fees.student', 'absences.request', 'activities.hours'];
const HOUR = 3600e3;

const demoId = (studentId, i) => `da_demo_${crypto.createHash('sha256').update(`${studentId}|${i}`).digest('hex').slice(0, 32)}`;

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo access log');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no data access log.`);
  if (!(await db.listOrgUnits()).some((u) => !u.parentId)) throw new Error('No organisation: start the server once first.');
  const students = (await db.listUsers({ role: 'student', active: true, limit: 3 })).filter((u) => u.id);
  const viewers = (await db.listUsers({ role: 'staff', active: true, limit: 2 })).filter((u) => u.id);
  if (!students.length || !viewers.length) throw new Error('No students or staff accounts yet: add some first.');
  const now = Date.now();
  const rows = [];
  for (const s of students) {
    KINDS.forEach((what, i) => {
      const viewer = viewers[i % viewers.length];
      if (viewer.id === s.id) return;
      rows.push({ id: demoId(s.id, i), subjectId: s.id, viewerId: viewer.id, viewerKind: 'user', viewerRef: null, what, ref: s.id, unitId: s.orgUnitId || null, at: new Date(now - (i + 1) * 26 * HOUR).toISOString() });
    });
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
