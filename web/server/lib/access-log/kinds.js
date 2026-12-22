'use strict';

const WHAT = /^[a-z][a-z0-9_.]{2,39}$/;

const pick = (...ids) => ids.filter((id) => typeof id === 'string' && id);
const own = (answer, key) => (answer && answer[key] ? answer[key] : {});

const KINDS = new Map();

function defineKind({ what, feature, name, subjects = null }) {
  if (typeof what !== 'string' || !WHAT.test(what)) throw new Error(`access log: bad kind "${what}"`);
  if (KINDS.has(what)) throw new Error(`access log: kind "${what}" is already set`);
  if (typeof feature !== 'string' || !feature) throw new Error(`access log: kind "${what}" needs a feature`);
  if (!name || typeof name.en !== 'string' || typeof name.th !== 'string' || !name.en || !name.th) throw new Error(`access log: kind "${what}" needs an English and a Thai name`);
  if (subjects !== null && typeof subjects !== 'function') throw new Error(`access log: kind "${what}" subjects must be a function`);
  const kind = Object.freeze({ what, feature, name: Object.freeze({ en: name.en, th: name.th }), subjects });
  KINDS.set(what, kind);
  return kind;
}

defineKind({ what: 'fees.student', feature: 'fees', name: { en: 'Fees and payments', th: 'ค่าธรรมเนียมและการชำระเงิน' }, subjects: ({ answer }) => pick(own(answer, 'student').id) });
defineKind({ what: 'advisors.advisee', feature: 'advisors', name: { en: 'Advising record', th: 'ข้อมูลการให้คำปรึกษา' }, subjects: ({ answer }) => pick(own(answer, 'student').userId || own(answer, 'student').id) });
defineKind({
  what: 'scholarships.application', feature: 'scholarships', name: { en: 'Scholarship application', th: 'ใบสมัครทุนการศึกษา' },
  subjects: ({ answer }) => pick(own(own(answer, 'application'), 'student').userId),
});
defineKind({
  what: 'internships.office', feature: 'internships', name: { en: 'Internship record, opened by the internship office', th: 'ข้อมูลการฝึกงาน เปิดดูโดยงานฝึกงาน' },
  subjects: ({ answer }) => pick(own(own(answer, 'internship'), 'student').userId),
});
defineKind({
  what: 'internships.supervising', feature: 'internships', name: { en: 'Internship record, opened by the supervisor', th: 'ข้อมูลการฝึกงาน เปิดดูโดยอาจารย์นิเทศ' },
  subjects: ({ answer }) => pick(own(own(answer, 'internship'), 'student').userId),
});
defineKind({ what: 'assistance.request', feature: 'assistance', name: { en: 'Special assistance request', th: 'คำขอรับความช่วยเหลือพิเศษ' }, subjects: ({ answer }) => pick(own(answer, 'student').id) });
defineKind({ what: 'integrity.case', feature: 'integrity', name: { en: 'Academic integrity case', th: 'กรณีความซื่อสัตย์ทางวิชาการ' }, subjects: ({ answer }) => pick(own(own(answer, 'integrity'), 'student').id) });
defineKind({ what: 'absences.request', feature: 'absences', name: { en: 'Leave or make-up exam request', th: 'คำขอลาหรือสอบชดเชย' }, subjects: ({ answer }) => pick(own(answer, 'student').id) });
defineKind({ what: 'transfer.request', feature: 'creditTransfer', name: { en: 'Credit transfer request', th: 'คำขอเทียบโอนหน่วยกิต' }, subjects: ({ answer }) => pick(own(answer, 'student').id) });
defineKind({ what: 'thesis.project', feature: 'thesis', name: { en: 'Thesis or project', th: 'วิทยานิพนธ์หรือโครงงาน' }, subjects: ({ answer }) => pick(own(own(answer, 'thesis'), 'student').id) });
defineKind({ what: 'activities.hours', feature: 'activities', name: { en: 'Activity hours', th: 'ชั่วโมงกิจกรรม' }, subjects: ({ answer }) => pick(own(answer, 'student').id) });
defineKind({
  what: 'feedback.sender', feature: 'feedback', name: { en: 'Feedback you sent with your name', th: 'ข้อเสนอแนะที่ส่งโดยระบุชื่อ' },
  subjects: async ({ db, answer, ref }) => {
    if (!own(answer, 'item').sender || typeof db.getFeedback !== 'function') return [];
    const item = await db.getFeedback(ref);
    return item && !item.anonymous ? pick(item.senderId) : [];
  },
});
defineKind({
  what: 'issues.reporter', feature: 'issues', name: { en: 'Problem report', th: 'รายงานปัญหา' },
  subjects: async ({ db, answer, ref }) => {
    const viewer = own(answer, 'viewer');
    if (!(viewer.handler || viewer.manager) || typeof db.getIssue !== 'function') return [];
    const issue = await db.getIssue(ref);
    return issue ? pick(issue.reporterId) : [];
  },
});

const SHOWN = new Map([
  ['grades.grades', { feature: 'grades', name: { en: 'Grades', th: 'ผลการเรียน' } }],
  ['grades.transcript', { feature: 'grades', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' } }],
  ['grades.graduation', { feature: 'grades', name: { en: 'Graduation check', th: 'การตรวจสอบสำเร็จการศึกษา' } }],
  ['grades.standing', { feature: 'grades', name: { en: 'Academic standing', th: 'สถานภาพทางวิชาการ' } }],
  ['grades.transfer', { feature: 'grades', name: { en: 'Grades for a credit transfer', th: 'ผลการเรียนเพื่อการเทียบโอน' } }],
  ['grades.advising', { feature: 'grades', name: { en: 'Grades for advising', th: 'ผลการเรียนเพื่อการให้คำปรึกษา' } }],
  ['grades.scholarship', { feature: 'grades', name: { en: 'GPAX for a scholarship', th: 'เกรดเฉลี่ยสะสมเพื่อทุนการศึกษา' } }],
  ['records.record', { feature: 'studentRecords', name: { en: 'Student record', th: 'ระเบียนประวัตินักศึกษา' } }],
  ['records.photo', { feature: 'studentRecords', name: { en: 'Record photo', th: 'รูปถ่ายในระเบียน' } }],
  ['records.evidence', { feature: 'studentRecords', name: { en: 'Record evidence file', th: 'ไฟล์หลักฐานในระเบียน' } }],
  ['records.class_list', { feature: 'studentRecords', name: { en: 'Class list', th: 'รายชื่อนักศึกษาในกลุ่มเรียน' } }],
]);

const OTHER = Object.freeze({ en: 'Personal data', th: 'ข้อมูลส่วนบุคคล' });

const kindOf = (what) => KINDS.get(what) || null;
const kinds = () => [...KINDS.values()];
const labelOf = (what) => {
  const k = KINDS.get(what) || SHOWN.get(what);
  return k ? { en: k.name.en, th: k.name.th } : { ...OTHER };
};
const shownKinds = () => [...[...KINDS.values()].map((k) => ({ what: k.what, feature: k.feature, name: k.name })), ...[...SHOWN.entries()].map(([what, k]) => ({ what, ...k }))];

module.exports = { defineKind, kindOf, kinds, labelOf, shownKinds, WHAT };
