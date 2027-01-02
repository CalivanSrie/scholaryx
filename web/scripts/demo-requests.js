// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, ROOT } = require('../server/lib/config');
const { createFileStore } = require('../server/lib/uploads');
const { messageEntry } = require('../server/api/requests');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { initVault } = require('../server/lib/vault');
const { initSigning, newSigner, answer } = require('../server/lib/signing');
const { sealContact } = require('../server/lib/request-contact');
const { QUICK_TRY } = require('../server/lib/site-mode');
const tt = require('../server/lib/timetable');
const { castStudents } = require('./lib/demo-cast');

const DAY = 864e5;
const STEPS = {
  submitted: [],
  processing: ['processing'],
  approved: ['processing', 'approved'],
  attention: ['processing', 'attention'],
  rejected: ['rejected'],
  cancelled: ['cancelled'],
};
const NOTES = {
  attention: ['กรุณาแนบสำเนาบัตรนักศึกษาเพิ่มอีกหนึ่งฉบับ', 'กรุณาแนบใบเสร็จค่าลงทะเบียนของภาคเรียนนี้', 'ยังไม่ได้กรอกภาคเรียนที่ต้องการลาพัก กรุณาแก้แล้วส่งอีกครั้ง', 'รูปถ่ายไม่ชัด กรุณาส่งใหม่อีกครั้ง'],
  rejected: ['ยื่นหลังกำหนด กรุณาติดต่อคณะเพื่อขอคำแนะนำ', 'เรื่องนี้พิจารณาไปแล้วในคำร้องฉบับก่อน'],
  approved: ['รับเอกสารได้ที่เคาน์เตอร์ 2 งานทะเบียน', 'เอกสารพร้อมให้รับแล้ว', ''],
  cancelled: ['ไม่ต้องใช้แล้ว', ''],
};
const REASONS = {
  'add-drop': 'ขอเพิ่ม-ลดรายวิชาตามแบบฟอร์มที่แนบ เนื่องจากเวลาเรียนชนกับวิชาเอก และได้ปรึกษาอาจารย์ที่ปรึกษาแล้ว',
  'leave-of-absence': 'ขอลาพักการศึกษาหนึ่งภาคเรียนเพื่อดูแลผู้ปกครองที่ป่วย รายละเอียดอยู่ในแบบฟอร์มที่แนบ',
  'late-registration': 'ลงทะเบียนไม่ทันเพราะเข้ารับการรักษาตัวในโรงพยาบาล แนบเอกสารประกอบมาด้วย',
  'fee-installment': 'ขอผ่อนชำระค่าบำรุงการศึกษาเป็นสองงวด เนื่องจากรายได้ของครอบครัวลดลงในช่วงนี้',
  'general-petition': 'ขอเลื่อนกำหนดส่งเอกสารหนึ่งสัปดาห์ เนื่องจากรอหนังสือรับรองจากหน่วยงานภายนอก',
  'graduation-request': 'ขอยื่นสำเร็จการศึกษาเมื่อสิ้นภาคเรียนนี้ เรียนครบตามหลักสูตรแล้ว',
  'name-change': 'ขอแก้ไขชื่อในทะเบียนให้ตรงกับบัตรประชาชน แนบสำเนาเอกสารการเปลี่ยนชื่อ',
  scholarship: 'ขอรับการพิจารณาทุน เนื่องจากค่าใช้จ่ายของครอบครัวเพิ่มขึ้นในปีนี้ รายละเอียดอยู่ในแบบฟอร์มที่แนบ',
};
const ATTACHED = path.join(__dirname, 'fixtures', 'demo-upload', 'sample.pdf');
const PLAN = [
  [0, 'add-drop', 'submitted', 1, 'waiting'],
  [0, 'leave-of-absence', 'approved', 40, 'signed'],
  [0, 'transcript-en', 'cancelled', 20],
  [1, 'transcript-th', 'submitted', 0], [1, 'add-drop', 'submitted', 2, 'waiting'],
  [2, 'student-status', 'processing', 3], [6, 'graduation-request', 'submitted', 1, 'waiting'],
  [3, 'transcript-en', 'approved', 15], [3, 'leave-of-absence', 'submitted', 2, 'waiting'],
  [4, 'student-status', 'attention', 5], [4, 'general-petition', 'submitted', 0],
  [5, 'late-registration', 'rejected', 25], [5, 'transcript-th', 'processing', 1],
  [6, 'add-drop', 'attention', 6, 'signed'], [6, 'student-status', 'approved', 30],
  [7, 'graduation-cert', 'submitted', 1], [7, 'leave-of-absence', 'processing', 4, 'signed'],
  [8, 'scholarship', 'submitted', 3, 'waiting'], [8, 'transcript-th', 'approved', 12],
  [9, 'fee-installment', 'processing', 2], [10, 'name-change', 'submitted', 1],
  [11, 'student-status', 'submitted', 0], [12, 'transcript-en', 'processing', 2],
  [13, 'add-drop', 'approved', 18, 'signed'], [14, 'general-petition', 'attention', 4],
  [15, 'student-status', 'approved', 9], [16, 'transcript-th', 'submitted', 0],
  [8, 'late-registration', 'submitted', 2, 'waiting'], [18, 'graduation-request', 'approved', 33, 'signed'],
  [19, 'fee-installment', 'rejected', 16], [20, 'student-status', 'processing', 1],
  [11, 'leave-of-absence', 'submitted', 3, 'waiting'], [22, 'transcript-en', 'approved', 22],
  [23, 'name-change', 'attention', 7], [24, 'add-drop', 'submitted', 1, 'waiting'],
  [25, 'student-status', 'submitted', 0], [26, 'transcript-th', 'processing', 2],
  [27, 'graduation-cert', 'approved', 27], [28, 'general-petition', 'cancelled', 11],
  [29, 'student-status', 'approved', 5],
];

async function onDay(active, daysAgo, fn) {
  if (!active || !daysAgo) return fn();
  const Real = Date;
  const shift = daysAgo * DAY;
  global.Date = class extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() - shift);
    }

    static now() {
      return Real.now() - shift;
    }
  };
  try {
    return await fn();
  } finally {
    global.Date = Real;
  }
}

async function courseOf(db, settings, student) {
  const teacher = await db.findUserByLogin(QUICK_TRY.teacher);
  const related = await tt.relationsOf(db, settings, student);
  const mine = teacher && related.sections.find((s) => s.teacherIds.includes(teacher.id));
  const held = mine ? tt.relationHolds(related, teacher.id, { relation: 'course', sectionId: mine.id }) : { ok: false };
  return held.ok ? { teacher, course: held.course } : null;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo requests');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  const { lead, made } = await castStudents(db);
  const staff = await db.findUserByLogin('staff-001');
  if (!made.length || !staff) {
    console.log('No sample students or registrar: no sample requests.');
    process.exit(0);
  }
  initVault(settings);
  initSigning(settings);
  const uploads = createFileStore(path.resolve(process.env.SCX_UPLOAD_DIR || path.join(config.root, 'data', 'uploads')));
  const students = [lead, ...made];
  let added = 0;
  const describe = async (request, user, signing) => {
    const text = REASONS[request.itemId];
    if (!text || (request.history || []).some((h) => h.type === 'message')) return request;
    const out = await db.updateRequest(request.id, { status: request.status, from: request.status, entry: messageEntry(request, user, 'student', text) });
    if (signing !== 'waiting') return out;
    const bytes = fs.readFileSync(ATTACHED);
    const storeId = await uploads.save(bytes, { owner: user.studentId, area: out.reference, ext: 'pdf' });
    await db.addFile({
      id: crypto.randomUUID(), requestId: out.id, ownerId: user.id, kind: 'student', name: 'เอกสารประกอบคำร้อง.pdf', mime: 'application/pdf', size: bytes.length, storeId,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'), createdAt: new Date().toISOString(),
    });
    return out;
  };
  for (const [n, [who, itemId, status, daysAgo, signing]] of PLAN.entries()) {
    const user = students[who];
    const item = user ? await db.getItem(itemId) : null;
    const earlier = item ? (await db.listRequests(user.id)).find((r) => r.itemId === itemId) : null;
    if (earlier && !dry && signing === 'waiting' && earlier.status === 'submitted') await describe(earlier, user, signing);
    if (earlier && !dry && signing === 'waiting' && earlier.status === 'submitted' && !(earlier.signers || []).length) {
      const asked = (item.signing || {}).course ? await courseOf(db, settings, user) : null;
      if (asked) await db.setRequestSigners(earlier.id, [{ ...newSigner(asked.teacher, user, 'student'), relation: 'course', course: asked.course }], [], earlier.status);
    }
    if (!item || earlier) continue;
    console.log(`  ${dry ? 'would add' : 'added'} ${status} request ${itemId} of ${user.studentId}`);
    added += 1;
    if (dry) continue;
    const backdate = db.name === 'json';
    const contact = sealContact({ phone: '+6620000000', email: user.email });
    let request = await onDay(backdate, daysAgo, () => db.createRequest({ userId: user.id, itemId, contact }));
    request = await onDay(backdate, daysAgo, () => describe(request, user, signing));
    const course = signing && (item.signing || {}).course ? await courseOf(db, settings, user) : null;
    const teacher = course ? course.teacher : signing && user.advisorId ? await db.findUserById(user.advisorId) : null;
    if (teacher) {
      await onDay(backdate, daysAgo, async () => {
        const asked = { ...newSigner(teacher, user, 'student'), relation: course ? 'course' : 'advisor', ...(course ? { course: course.course } : {}) };
        const signer = signing === 'signed' ? answer(request.id, asked, { decision: 'signed', note: '', files: [] }) : asked;
        await db.setRequestSigners(request.id, [signer], [], request.status);
      });
    }
    const path = STEPS[status];
    for (const [i, next] of path.entries()) {
      const age = daysAgo * (1 - (i + 1) / path.length);
      await onDay(backdate, age, async () => {
        const own = next === 'cancelled';
        const pool = i === path.length - 1 ? NOTES[next] : null;
        const note = pool ? pool[n % pool.length] : '';
        const by = own ? user : staff;
        request = await db.updateRequest(request.id, {
          status: next, from: request.status, note: next === 'attention' || next === 'rejected' ? note : '',
          entry: { status: next, at: new Date().toISOString(), by: by.id, byName: by.name, ...(note ? { note } : {}) },
        });
      });
    }
  }
  console.log(added ? `${added} request(s) ${dry ? 'would be' : 'were'} added as sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
