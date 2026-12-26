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
const { QUICK_TRY } = require('../server/lib/site-mode');
const { sampleStudents } = require('./lib/demo-cast');

const ROLES = ['ผู้ช่วยนักพัฒนาเว็บ', 'ผู้ช่วยดูแลเครือข่าย', 'ผู้ช่วยฝ่ายการตลาด', 'ผู้ช่วยฝ่ายบัญชี', 'ผู้ช่วยทดสอบระบบ'];
const LOGS = [
  'ปฐมนิเทศ ติดตั้งเครื่องมือ และอ่านเอกสารของทีม',
  'เรียนรู้ขั้นตอนงานจากพี่เลี้ยง และช่วยเก็บความต้องการของผู้ใช้',
  'เริ่มทำงานชิ้นแรกที่ได้รับมอบ ส่งให้พี่เลี้ยงตรวจสองรอบ',
  'ช่วยทดสอบระบบรับสินค้า พบข้อผิดพลาด 4 จุดและบันทึกในใบงาน',
  'แก้ข้อผิดพลาดที่ตรวจพบ และเขียนคู่มือใช้งานสั้นๆ',
  'ประชุมทีมสรุปความคืบหน้า และนำเสนองานของตัวเองห้านาที',
  'ปรับงานตามข้อเสนอแนะ และเตรียมข้อมูลสำหรับรายงานฝึกงาน',
  'ส่งมอบงาน ตรวจความครบถ้วนกับพี่เลี้ยง และเขียนรายงานสรุป',
];
const COMMENTS = ['ทำงานละเอียด สัปดาห์หน้าลองเขียนกรณีทดสอบเอง', 'อธิบายงานได้ชัดดี ลองจดเวลาที่ใช้กับแต่ละงานด้วย', 'ถามเมื่อไม่แน่ใจเป็นเรื่องดี รักษาไว้'];
const MENTOR = { name: 'คุณสมหญิง ตัวอย่างงาน', title: 'หัวหน้าทีมพัฒนา', email: 'mentor@example.com', phone: '+6621234568' };
const MENTOR_NOTE = 'ตรงเวลา ทำงานเป็นทีมได้ดี เขียนรายงานการทดสอบได้ชัดเจน';
const scoresOf = (values) => ({ scores: Object.fromEntries(SEED.map((c, i) => [c.key, values[i]])), total: values.reduce((a, b) => a + b, 0), max: SEED.reduce((a, c) => a + c.max, 0) });

function daysWorked(week, fromDate, lastDate) {
  let days = 0;
  for (let k = 0; k < 7; k += 1) {
    const date = R.addDays(week.from, k);
    if (date >= fromDate && date <= lastDate && ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())) days += 1;
  }
  return days;
}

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
        companyId: made[k % made.length].id, unitId: top.id, termId: term.id, kind: p.kind, title: p.title, description: { en: 'Work with a real team for the whole term.', th: 'ทำงานร่วมกับทีมจริงตลอดภาคเรียน' },
        seats: p.seats, fromDate: R.addDays(today, p.from), toDate: R.addDays(today, p.from + p.days), applyFrom: R.addDays(today, -7), applyTo: R.addDays(today, 21), unitIds: [], status: 'open',
        createdBy: 'demo',
      }, { expectedVersion: 0 });
    }
  }
  const students = await sampleStudents(db, 7, 2);
  const sup = (await db.listRoles()).filter((r) => (r.permissions || []).includes('internships.supervise')).map((r) => r.id);
  const able = [];
  for (const roleId of sup) able.push(...await db.listUsers({ roleId, active: true, limit: 50 }));
  const lead = await db.findUserByLogin(QUICK_TRY.teacher);
  const supervisors = [...new Map([...able.filter((u) => lead && u.id === lead.id), ...able.sort((a, b) => String(a.studentId).localeCompare(String(b.studentId)))].map((u) => [u.id, u])).values()].slice(0, 2);
  const before = terms.filter((t) => t.startsOn && term.startsOn && t.startsOn < term.startsOn).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];
  const shapes = [
    { from: -56, to: 28 }, { from: -56, to: 28 }, { from: -56, to: 28 }, { from: -56, to: 28 }, { from: -56, to: 28 },
    { from: -70, to: 7, graded: 'mentor' },
    before ? { fromDate: before.startsOn, toDate: R.addDays(before.startsOn, 60), graded: 'done', termId: before.id } : null,
  ];
  for (const [k, s] of (students.length > 2 ? students : students.slice(0, 1)).entries()) {
    const shape = shapes[k];
    if (!shape || !made.length || await db.countInternships({ studentId: s.id })) continue;
    const fromDate = shape.fromDate || R.addDays(today, shape.from);
    const toDate = shape.toDate || R.addDays(today, shape.to);
    const supervisor = supervisors.length ? supervisors[k % supervisors.length] : null;
    console.log(`  ${dry ? 'would add' : 'added'} ${shape.graded === 'done' ? 'a finished' : 'an approved'} internship with weekly logs for ${s.studentId}`);
    added += 1;
    if (dry) continue;
    const at = new Date().toISOString();
    const done = shape.graded === 'done';
    const i = await db.saveInternship({
      studentId: s.id, unitId: s.orgUnitId || top.id, placementId: null, companyId: made[k % made.length].id, termId: shape.termId || term.id, kind: 'internship', fromDate, toDate, role: ROLES[k % ROLES.length],
      status: done ? 'done' : 'approved', supervisorId: supervisor && supervisor.id !== s.id ? supervisor.id : null, supervisorAt: supervisor ? at : null,
      mentor: MENTOR, criteria: SEED, decidedAt: at,
      mentorEval: shape.graded ? { ...scoresOf([5, 5, 4, 4, 5, 4]), name: MENTOR.name, comment: MENTOR_NOTE, at } : null,
      supervisorEval: done && supervisor ? { ...scoresOf([4, 5, 4, 4, 4, 5]), by: supervisor.id, at } : null,
      ...(done ? { result: 'pass', resultBy: supervisor ? supervisor.id : null, resultAt: at } : {}),
    }, { expectedVersion: 0 });
    const last = R.addDays(today, -1) < toDate ? R.addDays(today, -1) : toDate;
    const weeks = R.weeksOf(fromDate, toDate).filter((w) => daysWorked(w, fromDate, last) > 0 && (w.to <= last || last === toDate));
    for (const [n, w] of weeks.entries()) {
      const read = done || n < weeks.length - 2;
      await db.saveInternLog({ internshipId: i.id, week: w.week, from: w.from, text: LOGS[n % LOGS.length], hours: daysWorked(w, fromDate, last) * 7, status: read ? 'reviewed' : 'submitted',
        submittedAt: at, reviewedBy: read && supervisor ? supervisor.id : null, reviewedAt: read ? at : null, comment: read && n % 2 === 0 ? COMMENTS[(n / 2 + k) % COMMENTS.length] : '' }, { expectedVersion: 0 });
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
