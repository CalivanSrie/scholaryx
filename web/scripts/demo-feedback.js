'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/feedback');
const R = require('../server/lib/feedback/rules');
const AR = require('../server/lib/academics/rules');
const { sampleStudents } = require('./lib/demo-cast');

const SAMPLES = [
  { topic: 'teaching', unit: 'faculty', subject: 'อยากให้ลงสไลด์ก่อนเรียน', text: 'บางรายวิชาลงสไลด์หลังสอบ อยากให้อัปโหลดก่อนเรียนอย่างน้อยหนึ่งวัน', age: 3, flow: [] },
  { topic: 'facilities', unit: 'root', subject: 'ขอปลั๊กไฟเพิ่มในห้องสมุด', text: 'โซนอ่านหนังสือชั้น 2 มีปลั๊กน้อย หลายคนชาร์จโน้ตบุ๊กไม่ได้', age: 6, flow: ['review'] },
  { topic: 'services', unit: 'root', subject: 'ขอขยายเวลาห้องสมุดวันเสาร์', text: 'วันเสาร์ห้องสมุดปิดห้าโมงเย็น นักศึกษาที่ทำงานพิเศษช่วงบ่ายมาไม่ทัน อยากให้เปิดถึงสองทุ่มในสัปดาห์ก่อนสอบ', age: 9, flow: ['reply'] },
  { topic: 'it', unit: 'root', subject: 'Wi-Fi ให้เข้าสู่ระบบใหม่ทุกวัน', text: 'ต้องเข้าสู่ระบบ Wi-Fi ใหม่ทุกวัน อยากให้จำการเข้าสู่ระบบได้นานขึ้น', age: 20, flow: ['reply', 'close_done'] },
  { topic: 'website', unit: 'root', subject: 'เรื่อง Wi-Fi (ส่งซ้ำ)', text: 'ช่วยแก้เรื่องเข้าสู่ระบบ Wi-Fi ด้วย', age: 18, flow: ['close_duplicate'] },
  { topic: 'other', unit: 'campus', subject: 'ที่จอดรถจักรยานยนต์ไม่เพียงพอ', text: 'ช่วงเช้าที่จอดรถจักรยานยนต์หน้าอาคารเรียนเต็มเร็วมาก อยากให้เพิ่มที่จอด', age: 5, flow: ['move'] },
  { anonymous: true, code: 'DEM0-0000-0000-0001', topic: 'teaching', unit: 'faculty', subject: 'เกณฑ์ให้คะแนนบางวิชาไม่ชัดเจน', text: 'เกณฑ์คะแนนเปลี่ยนหลังสอบกลางภาคโดยไม่ได้อธิบาย อยากให้แจ้งเกณฑ์ตั้งแต่ต้นภาคเรียน', age: 4, flow: [] },
  { anonymous: true, code: 'DEM0-0000-0000-0002', topic: 'services', unit: 'root', subject: 'คิวเคาน์เตอร์ทะเบียนยาว', text: 'สัปดาห์แรกของภาคเรียนต้องรอเกินหนึ่งชั่วโมง อยากให้ยื่นคำร้องออนไลน์ได้ครบทุกเรื่อง', age: 11, flow: ['reply'] },
  { anonymous: true, code: 'DEM0-0000-0000-0003', topic: 'facilities', unit: 'root', subject: 'ห้องน้ำชั้น 3 ชำรุด', text: 'ห้องน้ำชั้น 3 อาคารเรียนรวมน้ำไม่ไหลมาหลายวันแล้ว ขอให้ช่วยดูแล', age: 15, flow: ['reply', 'close_done'] },
  { anonymous: true, code: 'DEM0-0000-0000-0004', topic: 'other', unit: 'root', subject: 'ขอตู้กดน้ำเพิ่มที่ชั้น 3', text: 'อาคารเรียนรวมชั้น 3 ไม่มีตู้กดน้ำ ต้องลงไปชั้นล่างระหว่างคาบ', age: 8, flow: [] },
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo feedback');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no feedback.`);
  const units = typeof db.listOrgUnits === 'function' ? await db.listOrgUnits() : [];
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const unitOf = (kind) => (kind === 'root' ? top : units.find((u) => u.kind === kind && u.active !== false) || top);
  const another = (id) => units.find((u) => u.id !== id && ['faculty', 'campus'].includes(u.kind) && u.active !== false) || top;
  const students = await sampleStudents(db, 4);
  const staff = (await db.listUsers({ role: 'staff', active: true, limit: 2 })).filter((u) => u.id);
  if (!students.length) throw new Error('No student accounts to send as. Run the sample data script first.');
  const by = staff.length ? staff[0].id : students[0].id;
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const now = Date.now();
  const dayAt = (age) => R.dayOf(now - age * R.DAY, timezone);
  const isoAt = (age) => new Date(now - age * R.DAY + 36e5).toISOString();
  let added = 0;
  for (const [i, s] of SAMPLES.entries()) {
    const sender = s.anonymous ? null : students[i % students.length];
    const hash = s.anonymous ? R.hashOf(R.normalizeCode(s.code)) : null;
    if (s.anonymous && await db.findFeedbackByFollow(hash)) continue;
    if (sender && (await db.listFeedback({ senderId: sender.id, q: s.subject, limit: 1 })).length) continue;
    const unit = unitOf(s.unit);
    const item = {
      unitId: unit.id, topic: s.topic, subject: s.subject, text: s.text, anonymous: s.anonymous === true, senderId: sender ? sender.id : null, followHash: hash,
      createdOn: dayAt(s.age), status: 'new', closedReason: null, replies: [], updatedAt: null, closedOn: null,
    };
    let age = s.age - 1;
    for (const flow of s.flow) {
      if (flow === 'review') item.status = 'in_review';
      else if (flow === 'reply') {
        item.status = 'answered';
        item.replies.push({ id: `fbr_${crypto.randomUUID()}`, text: 'ขอบคุณสำหรับข้อเสนอแนะ ส่งเรื่องให้หน่วยงานที่รับผิดชอบแล้ว จะแจ้งความคืบหน้าให้ทราบ', byId: by, on: dayAt(age), at: isoAt(age) });
      } else if (flow.startsWith('close_')) {
        item.status = 'closed';
        item.closedReason = flow.slice(6);
        item.closedOn = dayAt(age);
      } else if (flow === 'move') {
        item.unitId = another(unit.id).id;
        item.status = 'in_review';
      }
      item.updatedAt = isoAt(age);
      age -= 1;
    }
    console.log(`  ${dry ? 'would add' : 'added'} ${s.anonymous ? 'anonymous' : 'named'} ${s.topic} ${item.status}${s.anonymous ? ` (follow code ${s.code})` : ''}`);
    added += 1;
    if (dry) continue;
    const first = await db.addFeedback({
      ...item, id: `fb_${crypto.randomUUID()}`, unitId: unit.id, status: 'new', closedReason: null, closedOn: null, updatedAt: null, replies: [],
    });
    if (item.status !== 'new' || item.unitId !== unit.id) await db.saveFeedback({ ...first, ...item, id: first.id }, { expectedVersion: first.version });
  }
  console.log(added ? `${added} feedback item(s) ${dry ? 'would be' : 'were'} added as sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
