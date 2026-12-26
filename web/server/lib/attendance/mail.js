'use strict';

const LEVEL = {
  warn: { en: 'You are close to the absence limit of this course.', th: 'ท่านขาดเรียนใกล้ถึงเกณฑ์ของรายวิชานี้แล้ว' },
  limit: { en: 'You are over the absence limit of this course.', th: 'ท่านขาดเรียนเกินเกณฑ์ของรายวิชานี้แล้ว' },
};

function sendWarning(svc, student, section, row) {
  const code = section.courseCode;
  const n = section.section;
  svc.send(student, { en: `Attendance warning: ${code} section ${n}`, th: `แจ้งเตือนการเข้าเรียน: ${code} กลุ่ม ${n}` }, {
    heading: { en: `Attendance warning: ${code} section ${n} — ${row.absences} of ${row.planned} sessions`, th: `แจ้งเตือนการเข้าเรียน: ${code} กลุ่ม ${n} — ขาด ${row.absences} จาก ${row.planned} ครั้ง` },
    body: { en: [LEVEL[row.level].en, 'See your attendance in the system.'], th: [LEVEL[row.level].th, 'ดูการเข้าเรียนของท่านได้ในระบบ'] },
    rows: [{ en: 'Course', th: 'รายวิชา', value: `${code} ${n}` }, { en: 'Absences', th: 'ขาดเรียน', value: `${row.absences} / ${row.planned}` }],
    path: '/attendance', button: { en: 'Open attendance', th: 'เปิดหน้าการเข้าเรียน' },
  });
}

module.exports = { sendWarning, LEVEL };
