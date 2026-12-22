'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/internships');
const { SEED } = require('../server/lib/internships/settings');
const R = require('../server/lib/internships/rules');
const BR = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');

const COMPANIES = [
  { name: { en: 'Example Software Co., Ltd.', th: 'บริษัท ตัวอย่างซอฟต์แวร์ จำกัด' }, registrationNo: 'DEMO-0105500000001', country: 'TH', address: { country: 'TH', region: 'Bangkok', city: 'Bangkok', postalCode: '10110', line1: '1 Example Road', line2: 'Floor 9' }, website: 'https://example.com', contact: { name: 'HR Team', email: 'hr@example.com', phone: '+6621234567' } },
  { name: { en: 'Example Logistics Ltd.', th: 'บริษัท ตัวอย่างโลจิสติกส์ จำกัด' }, registrationNo: 'DEMO-0105500000002', country: 'TH', address: { country: 'TH', region: 'Chon Buri', city: 'Si Racha', postalCode: '20230', line1: '22 Port Road', line2: '' }, website: 'https://example.org', contact: { name: 'Training Desk', email: 'training@example.org', phone: '+6638123456' } },
  { name: { en: 'Example Engineering Sdn. Bhd.', th: 'Example Engineering Sdn. Bhd.' }, registrationNo: 'DEMO-201901000001', country: 'MY', address: { country: 'MY', region: 'Selangor', city: 'Shah Alam', postalCode: '40000', line1: '3 Jalan Contoh', line2: '' }, website: 'https://example.net', contact: { name: 'People Office', email: 'people@example.net', phone: '+60355123456' } },
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo internships');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no internships.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const terms = await db.listTerms();
  if (!terms.length) throw new Error('No terms: add a term (or run demo-academics.js) first.');
  const today = BR.dayOf(Date.now(), AR.DEFAULT_SETTINGS.timezone);
  const term = terms.find((t) => t.startsOn && t.startsOn <= today && (!t.endsOn || t.endsOn >= today)) || terms[terms.length - 1];
  let added = 0;
  const made = [];
  for (const c of COMPANIES) {
    const found = (await db.listInternCompanies({ country: c.country, q: c.registrationNo, limit: 5 })).find((x) => x.registrationNo === c.registrationNo);
    if (found) {
      made.push(found);
      continue;
    }
    console.log(`  ${dry ? 'would add' : 'added'} company ${c.name.en}`);
    added += 1;
    if (!dry) made.push(await db.saveInternCompany({ ...c, status: 'active', proposedBy: null, createdBy: 'demo', updatedBy: 'demo' }, { expectedVersion: 0 }));
  }
  const open = [
    { title: { en: 'Software developer intern', th: 'นักศึกษาฝึกงานนักพัฒนาซอฟต์แวร์' }, kind: 'internship', seats: 4, from: 30, days: 90 },
    { title: { en: 'Supply chain co-op student', th: 'นักศึกษาสหกิจด้านห่วงโซ่อุปทาน' }, kind: 'coop', seats: 2, from: 45, days: 120 },
  ];
  if (made.length && !(await db.countInternPlacements({ unitIds: [top.id], termId: term.id }))) {
    for (const [k, p] of open.entries()) {
      console.log(`  ${dry ? 'would add' : 'added'} placement ${p.title.en}`);
      added += 1;
      if (dry) continue;
      await db.saveInternPlacement({
        companyId: made[k % made.length].id, unitId: top.id, termId: term.id, kind: p.kind, title: p.title, description: { en: 'Work with a real team for the whole term.', th: 'ทำงานร่วมกับทีมจริงตลอดภาคการศึกษา' },
        seats: p.seats, fromDate: R.addDays(today, p.from), toDate: R.addDays(today, p.from + p.days), applyFrom: R.addDays(today, -7), applyTo: R.addDays(today, 21), unitIds: [], status: 'open',
        createdBy: 'demo',
      }, { expectedVersion: 0 });
    }
  }
  const students = (await db.listUsers({ role: 'student', active: true, limit: 2 })).filter((u) => u.id);
  const sup = (await db.listRoles()).filter((r) => (r.permissions || []).includes('internships.supervise')).map((r) => r.id);
  let supervisor = null;
  for (const roleId of sup) {
    supervisor = supervisor || (await db.listUsers({ roleId, active: true, limit: 1 }))[0] || null;
  }
  const s = students[0];
  if (s && made.length && !(await db.countInternships({ studentId: s.id }))) {
    const fromDate = R.addDays(today, -56);
    const toDate = R.addDays(today, 28);
    console.log(`  ${dry ? 'would add' : 'added'} an approved internship with weekly logs for ${s.studentId}`);
    added += 1;
    if (!dry) {
      const i = await db.saveInternship({
        studentId: s.id, unitId: s.orgUnitId || top.id, placementId: null, companyId: made[0].id, termId: term.id, kind: 'internship', fromDate, toDate, role: 'Junior developer',
        status: 'approved', supervisorId: supervisor && supervisor.id !== s.id ? supervisor.id : null, supervisorAt: supervisor ? new Date().toISOString() : null,
        mentor: { name: 'Example Mentor', title: 'Team lead', email: 'mentor@example.com', phone: '+6621234568' }, criteria: SEED, decidedAt: new Date().toISOString(),
      }, { expectedVersion: 0 });
      for (const w of R.weeksOf(fromDate, toDate).filter((x) => x.from <= R.addDays(today, -7)).slice(0, 6)) {
        await db.saveInternLog({ internshipId: i.id, week: w.week, from: w.from, text: `Week ${w.week}: worked on the team's tasks and wrote notes.`, hours: 35, status: w.week < 4 ? 'reviewed' : 'submitted',
          submittedAt: new Date().toISOString(), reviewedBy: w.week < 4 && supervisor ? supervisor.id : null, reviewedAt: w.week < 4 ? new Date().toISOString() : null, comment: w.week < 4 ? 'Good progress.' : '' }, { expectedVersion: 0 });
      }
    }
  }
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
