'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/bookings');
const R = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');
const { sampleStudents } = require('./lib/demo-cast');

const ROOM_RULES = { days: [1, 2, 3, 4, 5], opensAt: '08:00', closesAt: '20:00', minMinutes: 30, maxMinutes: 240, maxDays: 7, leadDays: 60, noticeHours: 2 };
const KIT_RULES = { days: [1, 2, 3, 4, 5], opensAt: '08:00', closesAt: '18:00', minMinutes: 30, maxMinutes: 240, maxDays: 5, leadDays: 30, noticeHours: 0 };
const RESOURCES = [
  { kind: 'room', code: 'SEM-101', name: { en: 'Seminar room 101', th: 'ห้องสัมมนา 101' }, building: 'A', room: '101', capacity: 40, approval: false, rules: ROOM_RULES },
  { kind: 'room', code: 'MEET-205', name: { en: 'Meeting room 205', th: 'ห้องประชุม 205' }, building: 'A', room: '205', capacity: 12, approval: true, audience: 'staff', rules: ROOM_RULES },
  { kind: 'room', code: 'STUDY-03', name: { en: 'Group study room 3', th: 'ห้องศึกษากลุ่ม 3' }, building: 'Library', room: 'G03', capacity: 8, approval: false, rules: { ...ROOM_RULES, maxMinutes: 120, days: [1, 2, 3, 4, 5, 6] } },
  { kind: 'equipment', code: 'PROJ-01', name: { en: 'Portable projector 1', th: 'โปรเจกเตอร์พกพา 1' }, approval: true, rules: KIT_RULES },
  { kind: 'equipment', code: 'PROJ-02', name: { en: 'Portable projector 2', th: 'โปรเจกเตอร์พกพา 2' }, approval: true, rules: KIT_RULES },
  { kind: 'equipment', code: 'CAM-01', name: { en: 'Video camera', th: 'กล้องวิดีโอ' }, approval: true, rules: KIT_RULES },
];

const PURPOSES = [
  'ประชุมกลุ่มโครงงานฐานข้อมูล', 'ซ้อมนำเสนอโครงงาน', 'ติวก่อนสอบกลางภาค วิชา CS2101', 'ทำการบ้านกลุ่มวิชาวงจรไฟฟ้า', 'เตรียมแผนการตลาดส่งอาจารย์',
  'ประชุมชมรมหุ่นยนต์', 'อ่านหนังสือร่วมกันก่อนสอบ', 'คุยแบ่งงานรายงานกลุ่ม', 'ฝึกพรีเซนต์ภาษาอังกฤษ', 'ทบทวนบทเรียนแคลคูลัส',
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo bookings');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no room and equipment booking.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const roleIds = (await db.listRoles()).filter((r) => (r.permissions || []).includes('bookings.manage')).map((r) => r.id);
  const managers = [];
  for (const roleId of roleIds) {
    for (const u of await db.listUsers({ roleId, active: true, limit: 50 })) {
      if ((u.roles || []).some((a) => roleIds.includes(a.roleId) && a.scopeUnitId === top.id) && !managers.includes(u.id)) managers.push(u.id);
    }
  }
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const today = R.dayOf(Date.now(), timezone);
  let added = 0;
  const made = [];
  for (const r of RESOURCES) {
    const found = (await db.listBookingResources({ unitIds: [top.id], q: r.code, limit: 5 })).find((x) => x.code.toLowerCase() === r.code.toLowerCase());
    if (found) {
      made.push(found);
      continue;
    }
    const approval = r.approval && managers.length > 0;
    console.log(`  ${dry ? 'would add' : 'added'} ${r.kind} ${r.code}${approval ? ' (needs approval)' : ''}`);
    added += 1;
    if (dry) continue;
    made.push(await db.saveBookingResource({
      unitId: top.id, kind: r.kind, code: r.code, name: r.name, description: { en: '', th: '' }, campusId: null, building: r.building || '', room: r.room || '', timetableRoom: false,
      capacity: r.capacity || null, audience: r.audience || 'all', unitOnly: false, requiresApproval: approval, managerIds: approval ? managers.slice(0, 5) : [], rules: r.rules, active: true,
      editors: [], createdBy: 'demo',
    }, { expectedVersion: 0 }));
  }
  const students = await sampleStudents(db, 9, 3);
  const rooms = made.filter((r) => r.code === 'SEM-101' || (students.length > 3 && r.code === 'STUDY-03'));
  for (const [k, room] of rooms.entries()) {
    if (!students.length || await db.countBookings({ resourceId: room.id })) continue;
    const days = [];
    for (let date = R.addDays(today, 2 + k); days.length < 3; date = R.addDays(date, 1)) if (ROOM_RULES.days.includes(R.weekday(date))) days.push(date);
    for (const [i, u] of (k ? students.slice(0, 3) : students).entries()) {
      const day = days[Math.floor(i / 3)];
      const start = R.clock(9 * 60 + (i % 3) * 120);
      const end = R.clock(10 * 60 + (i % 3) * 120);
      console.log(`  ${dry ? 'would book' : 'booked'} ${room.code} ${day} ${start}-${end}`);
      added += 1;
      if (dry) continue;
      const now = new Date().toISOString();
      await db.createBooking({
        id: `bk_${crypto.randomUUID()}`, resourceId: room.id, unitId: room.unitId, userId: u.id, kind: 'room', date: day, start, end, startsAt: R.instantOf(day, start, timezone),
        endsAt: R.instantOf(day, end, timezone), purpose: PURPOSES[(k * 3 + i) % PURPOSES.length], attendees: 3 + ((i + k) % 5), status: 'approved', caseId: null, note: '', createdAt: now, decidedAt: now,
      }, R.roomSlots(day, start, end), { maxActive: 50, now });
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
