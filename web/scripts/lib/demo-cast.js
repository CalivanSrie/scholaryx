// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { QUICK_TRY } = require('../../server/lib/site-mode');

const FACULTIES = {
  eng: { th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering', advisors: ['teacher-001', 'teacher-003', 'teacher-001', 'teacher-004', 'teacher-005'] },
  it: { th: 'คณะเทคโนโลยีสารสนเทศ', en: 'Faculty of Information Technology', advisors: ['teacher-006', 'teacher-007', 'teacher-008'] },
  business: { th: 'คณะบริหารธุรกิจ', en: 'Faculty of Business Administration', advisors: ['teacher-002', 'teacher-009', 'teacher-010'] },
  sci: { th: 'คณะวิทยาศาสตร์', en: 'Faculty of Science', advisors: ['teacher-011'] },
};

const STUDENT_NAMES = {
  eng: ['กานต์ พากเพียร kan.p Phakphian', 'ชลธิชา แสงทอง chonthicha.s Saengthong', 'ณัฐพล ตั้งใจเรียน natthaphon.t Tangchairian', 'ธนวัฒน์ มั่นคง thanawat.m Mankhong', 'ปวีณา สุขสันต์ paweena.s Suksan', 'พีรพัฒน์ ก้าวไกล peeraphat.k Kaoklai', 'มณีรัตน์ ใฝ่รู้ maneerat.f Fairu', 'รัชชานนท์ ชัยชนะ ratchanon.c Chaichana', 'วรัญญา งามพร้อม waranya.n Ngamphrom', 'ศุภชัย รุ่งเรือง supachai.r Rungrueang', 'สิริกร บุญมา sirikorn.b Boonma', 'อนุชา ดีเลิศ anucha.d Dilert', 'อริสา เพียรดี arisa.p Phiandi', 'เอกภพ สว่างใจ ekkaphop.s Sawangchai'],
  it: ['กัญญารัตน์ ทองดี kanyarat.t Thongdi', 'จักรกฤษณ์ ฉลาดคิด jakkrit.c Chalatkhit', 'ชนินทร์ ว่องไว chanin.w Wongwai', 'ฐิติมา ใจเย็น thitima.j Chaiyen', 'ธีรเดช เก่งกล้า teeradet.k Kengkla', 'นภัสสร แจ่มใส napatsorn.j Chaemsai', 'ปิยพงษ์ ยิ้มแย้ม piyapong.y Yimyaem', 'พรพิมล รักษ์ดี pornpimon.r Rakdi', 'ภูมิพัฒน์ สร้างสรรค์ phumiphat.s Sangsan', 'วิภาวี ละเอียด wipawee.l La-iat', 'สรวิชญ์ คิดใหม่ sorawit.k Khitmai', 'อภิญญา ร่าเริง apinya.r Raroeng'],
  business: ['กิตติศักดิ์ ค้าขายดี kittisak.k Khakhaidi', 'จิราพร มีวินัย jiraporn.m Miwinai', 'ณิชกานต์ ออมทรัพย์ nitchakan.o Omsap', 'ทศพล บริการดี thotsaphon.b Borikandi', 'เบญจมาศ นับถ้วน benjamat.n Napthuan', 'ปรเมศวร์ วางแผน poramet.w Wangphaen', 'ลลิตา พูดเพราะ lalita.p Phutphro', 'วีรยุทธ ขยันยิ่ง weerayut.k Khayanying'],
  sci: ['กมลชนก ช่างสังเกต kamonchanok.c Changsangket', 'ชยพล ทดลองดี chayaphon.t Thotlongdi', 'ดวงกมล ใคร่ครวญ duangkamon.k Khraikhruan', 'ธัญวรัตน์ รอบคอบ thanwarat.r Ropkhop', 'นนทวัฒน์ ค้นคว้า nonthawat.k Khonkhwa', 'ปาริชาต เขียวขจี parichat.k Khiaokhachi'],
};

const TEACHER_NAMES = [
  ['teacher-004', 'ดร.กมล วงศ์สกุล', 'kamon.w', 'eng', 'ภาควิชาวิศวกรรมคอมพิวเตอร์'],
  ['teacher-005', 'อ.ชุติมา แสงจันทร์', 'chutima.s', 'eng', 'ภาควิชาวิศวกรรมไฟฟ้า'],
  ['teacher-006', 'ผศ.ดร.ธนา รัตนกุล', 'thana.r', 'it', 'สาขาวิชาเทคโนโลยีสารสนเทศ'],
  ['teacher-007', 'อ.นิภา พรหมมา', 'nipha.k', 'it', 'สาขาวิชาวิทยาการข้อมูล'],
  ['teacher-008', 'ดร.ปกรณ์ ชัยวัฒน์', 'pakorn.k', 'it', 'สาขาวิชาความมั่นคงปลอดภัยไซเบอร์'],
  ['teacher-009', 'ผศ.มาลี สุวรรณรัตน์', 'malee.k', 'business', 'ภาควิชาการตลาด'],
  ['teacher-010', 'อ.วิทยา ศรีสมบูรณ์', 'witthaya.k', 'business', 'ภาควิชาการเงิน'],
  ['teacher-011', 'ดร.สุนีย์ บุญเลิศ', 'sunee.w', 'sci', 'ภาควิชาคณิตศาสตร์'],
];

const DEPARTMENTS = [
  ['eng', 'eng-cpe', 'ภาควิชาวิศวกรรมคอมพิวเตอร์', 'Department of Computer Engineering'],
  ['eng', 'eng-ee', 'ภาควิชาวิศวกรรมไฟฟ้า', 'Department of Electrical Engineering'],
  ['it', 'it-it', 'สาขาวิชาเทคโนโลยีสารสนเทศ', 'Information Technology Programme'],
  ['it', 'it-ds', 'สาขาวิชาวิทยาการข้อมูล', 'Data Science Programme'],
  ['it', 'it-cyber', 'สาขาวิชาความมั่นคงปลอดภัยไซเบอร์', 'Cybersecurity Programme'],
  ['business', 'bus-mkt', 'ภาควิชาการตลาด', 'Department of Marketing'],
  ['business', 'bus-fin', 'ภาควิชาการเงิน', 'Department of Finance'],
  ['business', 'bus-acc', 'ภาควิชาการบัญชี', 'Department of Accounting'],
  ['sci', 'sci-math', 'ภาควิชาคณิตศาสตร์', 'Department of Mathematics'],
];

const TEACHERS = TEACHER_NAMES.map(([studentId, name, local, faculty, department]) => ({ studentId, name, email: `${local}@example.edu`, faculty, department }));

const STAFF = [
  { studentId: 'staff-003', name: 'นภา เรืองสุข', email: 'napha.r@example.edu', faculty: { th: 'สำนักทะเบียนและประมวลผล', en: 'Office of the Registrar' }, staffFaculties: null },
  { studentId: 'staff-004', name: 'ประวิทย์ สุขสวัสดิ์', email: 'prawit.c@example.edu', faculty: { th: FACULTIES.business.th, en: FACULTIES.business.en }, staffFaculties: [FACULTIES.business.th] },
  { studentId: 'staff-005', name: 'วราภรณ์ อินทรชัย', email: 'waraporn.o@example.edu', faculty: { th: 'สำนักงานอธิการบดี', en: 'Office of the President' }, staffFaculties: null },
  { studentId: 'staff-006', name: 'ธิดา แก้วประเสริฐ', email: 'thida.s@example.edu', faculty: { th: 'กองพัฒนานักศึกษา', en: 'Division of Student Development' }, staffFaculties: null },
  { studentId: 'staff-007', name: 'ณรงค์ วิริยะกุล', email: 'narong.h@example.edu', faculty: { th: 'สำนักวิทยบริการและเทคโนโลยีสารสนเทศ', en: 'Office of Academic Resources and Information Technology' }, staffFaculties: null },
];

const APPROVERS = [
  { studentId: QUICK_TRY.approver, name: 'รศ.ดร.คุณากร เที่ยงวินิจ', email: 'kunakorn.t@example.edu', faculty: 'สำนักงานอธิการบดี', facultyEn: 'Office of the President' },
  { studentId: 'approver-002', name: 'รศ.ดร.วีระชัย ทองประกาย', email: 'weerachai.t@example.edu', faculty: FACULTIES.eng.th, facultyEn: FACULTIES.eng.en },
  { studentId: 'approver-003', name: 'ดร.ศิริพร กาญจนวงศ์', email: 'siriporn.d@example.edu', faculty: FACULTIES.it.th, facultyEn: FACULTIES.it.en },
  { studentId: 'approver-004', name: 'อุษา พิทักษ์ธรรม', email: 'usa.t@example.edu', faculty: 'สำนักทะเบียนและประมวลผล', facultyEn: 'Office of the Registrar' },
  { studentId: 'approver-005', name: 'สมบัติ จันทร์เพ็ญ', email: 'sombat.b@example.edu', faculty: 'สำนักงานอธิการบดี', facultyEn: 'Office of the President' },
];

const PANEL_ROLE = {
  id: 'integrity_panel', name: { en: 'Academic integrity panel', th: 'กรรมการสอบวินัยทางวิชาการ' }, permissions: ['integrity.manage', 'integrity.decide'],
  requireTwoFactor: true, idleMinutes: 30, builtIn: false,
};
const CARE_ROLE = {
  id: 'special_care', name: { en: 'Special assistance officer', th: 'ผู้ดูแลความช่วยเหลือพิเศษ' }, permissions: ['assist.manage', 'records.sensitive'],
  requireTwoFactor: true, idleMinutes: 30, builtIn: false,
};
const EXTRA_ROLES = {
  [QUICK_TRY.approver]: ['registrar', 'finance', 'dean', 'department_head', PANEL_ROLE.id, CARE_ROLE.id],
  [QUICK_TRY.staff]: ['registrar', 'finance', PANEL_ROLE.id, CARE_ROLE.id],
  [QUICK_TRY.teacher]: [PANEL_ROLE.id],
  'staff-003': ['registrar'],
  'staff-005': ['finance'],
  'staff-006': [CARE_ROLE.id],
  'approver-002': ['dean'],
  'approver-003': ['department_head'],
  'approver-004': ['registrar'],
  'approver-005': ['finance'],
};

const STUDENTS = Object.entries(STUDENT_NAMES).flatMap(([faculty, list]) => list.map((entry, i) => ({ entry, faculty, i })))
  .map(({ entry, faculty, i }, n) => {
    const [first, last, local, family] = entry.split(' ');
    const given = local.split('.')[0];
    return {
      studentId: `${66 + (n % 4)}01${String(n + 1).padStart(4, '0')}`,
      name: `${first} ${last}`,
      nameEn: `${given[0].toUpperCase()}${given.slice(1)} ${family}`,
      email: `${local}@example.edu`,
      faculty,
      advisor: FACULTIES[faculty].advisors[i % FACULTIES[faculty].advisors.length],
    };
  });

const COMPLETED = { ready: '66010009', waiting: '66010025', done: ['66010033', '66010037'] };
const FINISHED = new Set([COMPLETED.ready, COMPLETED.waiting, ...COMPLETED.done]);
const PAST_CLASS_FREE = STUDENTS.slice(0, 7).map((s) => s.studentId);
const WEAK = ['67010006', '67010038'];
const NOT_YET = { '66010001': ['CS3102'] };
const yearOfEntry = (studentId) => 2500 + Number(String(studentId).slice(0, 2));
const facultyOf = (user) => (STUDENTS.find((s) => s.studentId === user.studentId) || {}).faculty
  || Object.keys(FACULTIES).find((key) => FACULTIES[key].th === user.faculty) || 'eng';

async function castStudents(db) {
  const lead = await db.findUserByLogin(QUICK_TRY.student);
  const made = [];
  for (const s of STUDENTS) {
    const user = await db.findUserByLogin(s.studentId);
    if (user && user.active !== false && user.email === s.email) made.push(user);
  }
  return { lead: lead && lead.active !== false ? lead : null, made };
}

async function sampleStudents(db, limit, fallback = limit) {
  const { lead, made } = await castStudents(db);
  if (!made.length) return (await db.listUsers({ role: 'student', active: true, limit: fallback })).filter((u) => u.id);
  return [...(lead ? [lead] : []), ...made].slice(0, limit);
}

module.exports = { FACULTIES, DEPARTMENTS, STUDENTS, TEACHERS, STAFF, APPROVERS, PANEL_ROLE, CARE_ROLE, EXTRA_ROLES, COMPLETED, FINISHED, PAST_CLASS_FREE, WEAK, NOT_YET, yearOfEntry, facultyOf, castStudents, sampleStudents };
