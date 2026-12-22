'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/feedback');
const R = require('../server/lib/feedback/rules');
const AR = require('../server/lib/academics/rules');

const SAMPLES = [
  { topic: 'teaching', unit: 'faculty', subject: 'Slides are posted too late', text: 'Several courses post the lecture slides after the exam week. Please ask teachers to post them before the class.', age: 3, flow: [] },
  { topic: 'facilities', unit: 'root', subject: 'More power sockets in the library', text: 'The reading area on the second floor has very few sockets, so many students cannot charge their laptops.', age: 6, flow: ['review'] },
  { topic: 'services', unit: 'root', subject: 'ขอให้เปิดห้องสมุดวันเสาร์', text: 'ช่วงสอบกลางภาคนักศึกษาอยากอ่านหนังสือที่ห้องสมุดวันเสาร์ ขอให้พิจารณาเปิดบริการเพิ่ม', age: 9, flow: ['reply'] },
  { topic: 'it', unit: 'root', subject: 'Wi-Fi sign in is needed every day', text: 'The campus Wi-Fi asks us to sign in again every day. A longer session would help.', age: 20, flow: ['reply', 'close_done'] },
  { topic: 'website', unit: 'root', subject: 'Duplicate of the Wi-Fi request', text: 'Please fix the Wi-Fi sign in.', age: 18, flow: ['close_duplicate'] },
  { topic: 'other', unit: 'campus', subject: 'ที่จอดรถจักรยานยนต์ไม่เพียงพอ', text: 'ช่วงเช้าที่จอดรถจักรยานยนต์หน้าอาคารเรียนเต็มเร็วมาก อยากให้เพิ่มที่จอด', age: 5, flow: ['move'] },
  { anonymous: true, code: 'DEM0-0000-0000-0001', topic: 'teaching', unit: 'faculty', subject: 'Unclear grading in one course', text: 'The grading rules were changed after the midterm and nobody explained why. Please ask the department to publish the rules at the start of term.', age: 4, flow: [] },
  { anonymous: true, code: 'DEM0-0000-0000-0002', topic: 'services', unit: 'root', subject: 'Long queue at the registrar counter', text: 'The queue at the registrar counter takes more than an hour in the first week. An online request would be better.', age: 11, flow: ['reply'] },
  { anonymous: true, code: 'DEM0-0000-0000-0003', topic: 'facilities', unit: 'root', subject: 'ห้องน้ำชั้น 3 ชำรุด', text: 'ห้องน้ำชั้น 3 อาคารเรียนรวมน้ำไม่ไหลมาหลายวันแล้ว ขอให้ช่วยดูแล', age: 15, flow: ['reply', 'close_done'] },
  { anonymous: true, code: 'DEM0-0000-0000-0004', topic: 'other', unit: 'root', subject: 'Test message with no question', text: 'This is a test message that does not need an answer.', age: 8, flow: ['close_spam'] },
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
  const students = (await db.listUsers({ role: 'student', active: true, limit: 4 })).filter((u) => u.id);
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
        item.replies.push({ id: `fbr_${crypto.randomUUID()}`, text: 'Thank you. We have passed this on to the people in charge and will update you.', byId: by, on: dayAt(age), at: isoAt(age) });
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
