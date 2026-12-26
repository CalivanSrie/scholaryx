'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/activities');
const R = require('../server/lib/activities/rules');
const AR = require('../server/lib/academics/rules');
const { QUICK_TRY } = require('../server/lib/site-mode');
const { sampleStudents } = require('./lib/demo-cast');

const SAMPLES = [
  { code: 'demo-open-day', name: { en: 'Open day volunteers', th: 'อาสาสมัครวันเปิดบ้าน' }, category: 'volunteer', in: 9, start: '08:30', end: '12:30', minutes: 240, place: 'หอประชุมใหญ่ (Main hall)', capacity: 30, waitlist: true, status: 'open', signed: 23, withLead: true },
  { code: 'demo-fun-run', name: { en: 'Campus fun run', th: 'วิ่งสร้างสุขภาพในมหาวิทยาลัย' }, category: 'sport', in: 16, start: '06:00', end: '08:00', minutes: 120, place: 'สนามกีฬากลาง (Sports field)', capacity: null, waitlist: false, status: 'open', signed: 37, weekends: true },
  { code: 'demo-draft', name: { en: 'Study skills workshop', th: 'อบรมทักษะการเรียน' }, category: 'academic', in: 25, start: '13:00', end: '16:00', minutes: 180, place: 'ห้อง 301 อาคารเรียนรวม (Room 301)', capacity: 40, waitlist: true, status: 'draft', signed: 0 },
  { code: 'demo-past', name: { en: 'Tree planting day', th: 'ปลูกต้นไม้' }, category: 'volunteer', in: -14, start: '09:00', end: '12:00', minutes: 180, place: 'สวนริมคลอง (Riverside park)', capacity: 30, waitlist: false, status: 'confirmed', signed: 25, came: 22, withLead: true },
  { code: 'demo-blood', name: { en: 'Blood donation drive', th: 'บริจาคโลหิตเพื่อสังคม' }, category: 'volunteer', in: 6, start: '09:00', end: '15:00', minutes: 120, place: 'โถงอาคารกิจการนักศึกษา (Student hall)', capacity: 60, waitlist: false, status: 'open', signed: 9 },
  { code: 'demo-careers', name: { en: 'Careers talk with alumni', th: 'ฟังรุ่นพี่เล่าเส้นทางอาชีพ' }, category: 'academic', in: 12, start: '13:00', end: '15:00', minutes: 120, place: 'หอประชุมชั้น 2 (Auditorium)', capacity: 120, waitlist: false, status: 'open', signed: 31 },
];

const weekend = (date) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo activities');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no student activities.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const today = R.dayOf(Date.now(), timezone);
  const students = await sampleStudents(db, 41, 5);
  const lead = await db.findUserByLogin(QUICK_TRY.student);
  const others = students.filter((u) => !lead || u.id !== lead.id);
  const terms = await db.listTerms();
  const holidays = (await Promise.all(terms.map((t) => db.listCalendarEvents({ termId: t.id })))).flat().filter((e) => e.kind === 'holiday');
  const closed = (date) => ['12-31', '01-01'].includes(date.slice(5)) || holidays.some((h) => h.startsOn <= date && date <= h.endsOn);
  const workday = (date, step, weekends) => {
    let day = date;
    while (closed(day) || (!weekends && weekend(day))) day = R.addDays(day, step);
    return day;
  };
  const roleIds = (await db.listRoles()).filter((r) => (r.permissions || []).some((p) => p === 'activities.checkin' || p === 'activities.manage')).map((r) => r.id);
  const staff = [];
  for (const roleId of roleIds) for (const u of await db.listUsers({ roleId, active: true, limit: 20 })) if (!staff.includes(u.id)) staff.push(u.id);
  let added = 0;
  for (const s of SAMPLES) {
    const found = (await db.listActivities({ unitIds: [top.id], q: s.name.en, limit: 5 })).find((a) => a.name.en === s.name.en);
    if (found) continue;
    const date = workday(R.addDays(today, s.in), s.in < 0 ? -1 : 1, s.weekends);
    const session = { id: 's1', date, start: s.start, end: s.end, minutes: s.minutes };
    console.log(`  ${dry ? 'would add' : 'added'} ${s.status} activity ${s.name.en} on ${date}`);
    added += 1;
    if (dry) continue;
    const now = new Date().toISOString();
    const activity = await db.saveActivity({
      id: `act_${crypto.randomUUID()}`, ref: R.newRef(), unitId: top.id, category: s.category, name: s.name, description: { en: '', th: '' }, campusId: null, place: s.place, link: null, sessions: [session],
      ...R.spanOf([session], timezone), audience: 'students', unitIds: [], capacity: s.capacity, waitlist: s.waitlist, signUp: 'required', signUpFrom: s.in > 0 ? today : R.addDays(date, -7), signUpTo: date,
      staffIds: staff.slice(0, 3), status: s.status === 'confirmed' ? 'open' : s.status, confirmedBy: null, confirmedAt: null, idemKey: null, idemHash: null, createdBy: 'demo', createdAt: now,
    }, { expectedVersion: 0 });
    const signed = [...(s.withLead && lead ? [lead] : []), ...others].slice(0, students.length > 5 ? s.signed : Math.min(2, s.signed));
    for (const u of signed) {
      await db.signUpActivity({ activityId: activity.id, userId: u.id, capacity: activity.capacity, waitlist: activity.waitlist, at: now });
    }
    if (s.status === 'confirmed') {
      const open = await db.getActivity(activity.id);
      await db.saveActivity({ ...open, status: 'confirmed', confirmedBy: 'demo', confirmedAt: now }, { expectedVersion: open.version });
    }
    const came = signed.slice(0, s.came || 0);
    if (came.length) {
      await db.addCheckins(came.map((u) => ({ activityId: activity.id, sessionId: 's1', userId: u.id, method: 'import', by: 'demo', at: now })));
      await db.saveActivityHours(came.map((u) => ({
        userId: u.id, activityId: activity.id, claimId: null, category: activity.category, termId: null, on: date, minutes: s.minutes, idemKey: `hrs|${activity.id}|${u.id}`, by: 'demo', at: now, reason: '',
      })));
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
