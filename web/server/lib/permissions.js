'use strict';

const PERMISSIONS = [
  { key: 'requests.own', feature: 'requests', group: 'requests', rootOnly: false, name: { en: 'Ask for documents and follow own requests', th: 'ขอเอกสารและติดตามคำร้องของตนเอง' } },
  { key: 'sign.requests', feature: 'signatures', group: 'requests', rootOnly: false, name: { en: 'Sign requests they are asked to sign', th: 'ลงนามคำร้องที่ถูกขอให้ลงนาม' } },
  { key: 'staff.requests', feature: 'requests', group: 'requests', rootOnly: false, name: { en: 'Handle students\' requests', th: 'ดำเนินการคำร้องของนักศึกษา' } },
  { key: 'staff.content', feature: ['announcements', 'documents', 'requests'], group: 'content', rootOnly: true, name: { en: 'Announcements and the document list', th: 'ประกาศและรายการเอกสาร' } },
  { key: 'site.edit', feature: 'website', group: 'content', rootOnly: true, name: { en: 'Edit the university pages', th: 'แก้ไขหน้าเว็บมหาวิทยาลัย' } },
  { key: 'faculty.site', feature: 'facultySites', group: 'content', rootOnly: false, name: { en: 'Edit faculty pages', th: 'แก้ไขหน้าเว็บคณะ' } },
  { key: 'admin.settings', feature: 'admin', group: 'admin', rootOnly: true, name: { en: 'Change system settings', th: 'เปลี่ยนการตั้งค่าระบบ' } },
  { key: 'admin.users', feature: 'admin', group: 'admin', rootOnly: true, name: { en: 'Manage accounts', th: 'จัดการบัญชีผู้ใช้' } },
  { key: 'admin.audit', feature: 'admin', group: 'admin', rootOnly: true, name: { en: 'Read the change history', th: 'ดูประวัติการเปลี่ยนแปลง' } },
  { key: 'admin.roles', feature: 'admin', group: 'admin', rootOnly: true, name: { en: 'Manage roles and grant admin rights', th: 'จัดการบทบาทและมอบสิทธิ์ผู้ดูแล' } },
  { key: 'admin.org', feature: 'admin', group: 'admin', rootOnly: true, name: { en: 'Manage the organisation structure', th: 'จัดการโครงสร้างองค์กร' } },
  { key: 'workflow.manage', feature: 'workflow', group: 'admin', rootOnly: false, name: { en: 'Oversee approvals and edit approval flows', th: 'กำกับงานอนุมัติและแก้ไขสายอนุมัติ' } },
  { key: 'translate.use', feature: 'translator', group: 'content', rootOnly: true, name: { en: 'Translate public content (with AI drafts when set up)', th: 'แปลเนื้อหาสาธารณะ (ร่างด้วย AI เมื่อตั้งค่าไว้)' } },
  { key: 'academics.manage', feature: 'academics', group: 'registry', rootOnly: false, name: { en: 'Manage terms, courses, curricula, sections and enrolments', th: 'จัดการภาคเรียน รายวิชา หลักสูตร กลุ่มเรียน และการลงทะเบียน' } },
  { key: 'academics.view', feature: 'academics', group: 'registry', rootOnly: false, name: { en: 'See terms, courses, curricula, sections and enrolments', th: 'ดูภาคเรียน รายวิชา หลักสูตร กลุ่มเรียน และการลงทะเบียน' } },
  { key: 'docgen.manage', feature: 'docgen', group: 'admin', rootOnly: true, name: { en: 'Edit document templates', th: 'แก้ไขแม่แบบเอกสาร' } },
  { key: 'docgen.issue', feature: 'docgen', group: 'requests', rootOnly: false, name: { en: 'Issue and revoke certificates for students in their units', th: 'ออกและเพิกถอนหนังสือรับรองของนักศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'records.view', feature: 'studentRecords', group: 'registry', rootOnly: false, name: { en: 'See student records of students in their units', th: 'ดูระเบียนประวัตินักศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'records.manage', feature: 'studentRecords', group: 'admin', rootOnly: false, name: { en: 'See contact and family data in student records and ask to change records', th: 'ดูข้อมูลติดต่อและครอบครัวในระเบียนประวัติ และขอแก้ไขระเบียน' } },
  { key: 'records.approve', feature: 'studentRecords', group: 'admin', rootOnly: false, name: { en: 'Approve changes to student records', th: 'อนุมัติการแก้ไขระเบียนประวัตินักศึกษา' } },
  { key: 'records.sensitive', feature: 'studentRecords', group: 'admin', rootOnly: false, name: { en: 'See and approve sensitive record data (religion, blood group, disability, incomes)', th: 'ดูและอนุมัติข้อมูลอ่อนไหวในระเบียน (ศาสนา หมู่โลหิต ความพิการ รายได้)' } },
  { key: 'records.income', feature: 'studentRecords', group: 'admin', rootOnly: false, name: { en: 'See family incomes in student records', th: 'ดูข้อมูลรายได้ครอบครัวในระเบียนประวัติ' } },
  { key: 'grades.enter', feature: 'grades', group: 'registry', rootOnly: false, name: { en: 'Enter scores and grades for the sections they teach', th: 'กรอกคะแนนและเกรดของกลุ่มเรียนที่ตนสอน' } },
  { key: 'grades.review', feature: 'grades', group: 'registry', rootOnly: false, protected: true, name: { en: 'Review grade sheets and grade changes in their units', th: 'ตรวจทานใบส่งเกรดและการแก้ไขเกรดในหน่วยงานที่ดูแล' } },
  { key: 'grades.approve', feature: 'grades', group: 'registry', rootOnly: false, protected: true, name: { en: 'Approve grade sheets, grade changes and grade imports in their units', th: 'อนุมัติใบส่งเกรด การแก้ไขเกรด และการนำเข้าเกรดในหน่วยงานที่ดูแล' } },
  { key: 'grades.view', feature: 'grades', group: 'registry', rootOnly: false, protected: true, name: { en: 'See published grades of students and sections in their units', th: 'ดูเกรดที่ประกาศแล้วของนักศึกษาและกลุ่มเรียนในหน่วยงานที่ดูแล' } },
  { key: 'grades.manage', feature: 'grades', group: 'registry', rootOnly: false, protected: true, name: { en: 'Grade settings, reminders, imports and the grade change history in their units', th: 'ตั้งค่าเกรด การเตือน การนำเข้า และประวัติการแก้ไขเกรดในหน่วยงานที่ดูแล' } },
  { key: 'registration.manage', feature: 'registration', group: 'registry', rootOnly: false, name: { en: 'Register students on their behalf, manage seats, waitlists, class codes and registration imports in their units', th: 'ลงทะเบียนแทนนักศึกษา จัดการที่นั่ง รายชื่อรอ รหัสชั้นเรียน และการนำเข้าการลงทะเบียนในหน่วยงานที่ดูแล' } },
  { key: 'registration.approve', feature: 'registration', group: 'registry', rootOnly: false, name: { en: 'Confirm course registrations in their units', th: 'ยืนยันการลงทะเบียนรายวิชาในหน่วยงานที่ดูแล' } },
  { key: 'exams.manage', feature: 'examTimetable', group: 'registry', rootOnly: false, name: { en: 'Build exam timetables, rooms and seats in their units', th: 'จัดตารางสอบ ห้องสอบ และที่นั่งสอบในหน่วยงานที่ดูแล' } },
  { key: 'exams.approve', feature: 'examTimetable', group: 'registry', rootOnly: false, name: { en: 'Publish exam timetables in their units', th: 'อนุมัติประกาศตารางสอบในหน่วยงานที่ดูแล' } },
  { key: 'assist.manage', feature: 'assistance', group: 'registry', rootOnly: false, protected: true, name: { en: 'See and decide special assistance requests in their units', th: 'ดูและพิจารณาคำขอความช่วยเหลือพิเศษในหน่วยงานที่ดูแล' } },
  { key: 'absences.manage', feature: 'absences', group: 'registry', rootOnly: false, name: { en: 'Handle leave, missed exam and term leave requests in their units', th: 'ดำเนินการคำขอลา ขาดสอบ และลาพักการศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'graduation.view', feature: 'graduation', group: 'registry', rootOnly: false, protected: true, name: { en: 'See graduation checks of students in their units', th: 'ดูผลการตรวจสอบจบของนักศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'graduation.manage', feature: 'graduation', group: 'registry', rootOnly: false, protected: true, name: { en: 'Graduation rules, graduation applications and honours in their units', th: 'เกณฑ์การสำเร็จการศึกษา คำขอสำเร็จการศึกษา และเกียรตินิยมในหน่วยงานที่ดูแล' } },
  { key: 'standing.manage', feature: 'academicStanding', group: 'registry', rootOnly: false, protected: true, name: { en: 'Academic standing settings, term runs and decisions in their units', th: 'ตั้งค่าสถานภาพทางวิชาการ การคำนวณรายภาค และการตัดสินในหน่วยงานที่ดูแล' } },
  { key: 'competency.manage', feature: 'competency', group: 'registry', rootOnly: false, name: { en: 'Competency test types and results entry in their units', th: 'ประเภทการสอบวัดสมรรถนะและการกรอกผลสอบในหน่วยงานที่ดูแล' } },
  { key: 'competency.approve', feature: 'competency', group: 'registry', rootOnly: false, protected: true, name: { en: 'Approve competency test results in their units', th: 'อนุมัติผลสอบวัดสมรรถนะในหน่วยงานที่ดูแล' } },
  { key: 'transfer.approve', feature: 'creditTransfer', group: 'registry', rootOnly: false, protected: true, name: { en: 'Approve credit transfers in their units', th: 'อนุมัติการเทียบโอนหน่วยกิตในหน่วยงานที่ดูแล' } },
  { key: 'thesis.manage', feature: 'thesis', group: 'registry', rootOnly: false, name: { en: 'Thesis committees, examinations and submissions in their units', th: 'กรรมการ การสอบ และการส่งวิทยานิพนธ์ในหน่วยงานที่ดูแล' } },
  { key: 'integrity.report', feature: 'integrity', group: 'registry', rootOnly: false, name: { en: 'Report academic integrity incidents in sections they teach or invigilate', th: 'รายงานการทุจริตทางวิชาการในกลุ่มเรียนที่ตนสอนหรือคุมสอบ' } },
  { key: 'integrity.manage', feature: 'integrity', group: 'registry', rootOnly: false, protected: true, name: { en: 'Investigate academic integrity cases in their units', th: 'สอบสวนกรณีความซื่อสัตย์ทางวิชาการในหน่วยงานที่ดูแล' } },
  { key: 'integrity.decide', feature: 'integrity', group: 'registry', rootOnly: false, protected: true, name: { en: 'Decide academic integrity cases in their units', th: 'ตัดสินกรณีความซื่อสัตย์ทางวิชาการในหน่วยงานที่ดูแล' } },
  { key: 'admissions.manage', feature: 'admissions', group: 'registry', rootOnly: false, name: { en: 'Admission rounds, programmes, seats, documents and committees in their units', th: 'รอบรับสมัคร หลักสูตร จำนวนรับ เอกสาร และคณะกรรมการในหน่วยงานที่ดูแล' } },
  { key: 'admissions.view', feature: 'admissions', group: 'registry', rootOnly: false, protected: true, name: { en: 'See applications and documents of rounds in their units', th: 'ดูใบสมัครและเอกสารของรอบในหน่วยงานที่ดูแล' } },
  { key: 'admissions.review', feature: 'admissions', group: 'registry', rootOnly: false, name: { en: 'Score applications as a committee member', th: 'ให้คะแนนใบสมัครในฐานะกรรมการ' } },
  { key: 'admissions.decide', feature: 'admissions', group: 'registry', rootOnly: false, protected: true, name: { en: 'Approve the result list of a round', th: 'อนุมัติรายชื่อผลการคัดเลือกของรอบ' } },
  { key: 'admissions.enrol', feature: 'admissions', group: 'registry', rootOnly: false, protected: true, name: { en: 'Turn confirmed applicants into student accounts and records', th: 'ขึ้นทะเบียนผู้ยืนยันสิทธิ์เป็นบัญชีและระเบียนนักศึกษา' } },
  { key: 'attendance.take', feature: 'attendance', group: 'registry', rootOnly: false, name: { en: 'Take and correct attendance in the sections they teach', th: 'เช็กชื่อและแก้ไขการเช็กชื่อในกลุ่มเรียนที่ตนสอน' } },
  { key: 'attendance.manage', feature: 'attendance', group: 'registry', rootOnly: false, name: { en: 'Attendance settings and absence reports in their units', th: 'ตั้งค่าการเช็กชื่อและรายงานการขาดเรียนในหน่วยงานที่ดูแล' } },
  { key: 'assignments.teach', feature: 'assignments', group: 'registry', rootOnly: false, name: { en: 'Give assignments, receive submissions and score them in the sections they teach', th: 'มอบหมายงาน รับงาน และให้คะแนนในกลุ่มเรียนที่ตนสอน' } },
  { key: 'evaluation.manage', feature: 'evaluation', group: 'registry', rootOnly: false, name: { en: 'Teaching evaluation forms and rounds in their units', th: 'แบบประเมินและรอบการประเมินการสอนในหน่วยงานที่ดูแล' } },
  { key: 'evaluation.view', feature: 'evaluation', group: 'registry', rootOnly: false, protected: true, name: { en: 'See released teaching evaluation results in their units', th: 'ดูผลการประเมินการสอนที่เปิดเผยแล้วในหน่วยงานที่ดูแล' } },
  { key: 'advisors.advise', feature: 'advisors', group: 'services', rootOnly: false, name: { en: 'Advise the students assigned to them: notes, appointments and warnings', th: 'ให้คำปรึกษานักศึกษาในความดูแล: บันทึกการพบ นัดหมาย และการแจ้งเตือน' } },
  { key: 'advisors.manage', feature: 'advisors', group: 'services', rootOnly: false, protected: true, name: { en: 'Advising overview, at-risk lists and advising settings in their units', th: 'ภาพรวมการให้คำปรึกษา รายชื่อกลุ่มเสี่ยง และการตั้งค่าในหน่วยงานที่ดูแล' } },
  { key: 'feedback.manage', feature: 'feedback', group: 'services', rootOnly: false, name: { en: 'Read, answer and close feedback sent to their units', th: 'อ่าน ตอบ และปิดข้อเสนอแนะที่ส่งถึงหน่วยงานที่ดูแล' } },
  { key: 'issues.handle', feature: 'issues', group: 'services', rootOnly: false, name: { en: 'Work on problem reports of their units', th: 'ดำเนินการเรื่องแจ้งปัญหาของหน่วยงานที่ดูแล' } },
  { key: 'issues.manage', feature: 'issues', group: 'services', rootOnly: false, name: { en: 'Problem report categories, assignment and reports in their units', th: 'หมวดเรื่องแจ้งปัญหา การมอบหมาย และรายงานในหน่วยงานที่ดูแล' } },
  { key: 'bookings.manage', feature: 'bookings', group: 'services', rootOnly: false, name: { en: 'Rooms and equipment of their units, their bookings, approval, check-out and return', th: 'ห้องและอุปกรณ์ของหน่วยงานที่ดูแล การจอง การอนุมัติ การยืมและการคืน' } },
  { key: 'fees.view', feature: 'fees', group: 'finance', rootOnly: false, protected: true, name: { en: 'See the fees, invoices, payments and receipts of students in their units', th: 'ดูค่าใช้จ่าย ใบแจ้งหนี้ การชำระ และใบเสร็จของนักศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'fees.collect', feature: 'fees', group: 'finance', rootOnly: false, protected: true, name: { en: 'Issue invoices, record payments and import bank files for students in their units', th: 'ออกใบแจ้งหนี้ บันทึกการชำระ และนำเข้าไฟล์ธนาคารของนักศึกษาในหน่วยงานที่ดูแล' } },
  { key: 'fees.confirm', feature: 'fees', group: 'finance', rootOnly: false, protected: true, name: { en: 'Confirm payments, reversals and installment plans entered by someone else', th: 'ยืนยันการชำระ การกลับรายการ และการผ่อนชำระที่ผู้อื่นบันทึก' } },
  { key: 'fees.manage', feature: 'fees', group: 'finance', rootOnly: false, protected: true, name: { en: 'Fee items, term rates, billing runs, numbering and fee settings', th: 'รายการค่าธรรมเนียม อัตรารายภาค การออกใบแจ้งหนี้ เลขเอกสาร และการตั้งค่า' } },
  { key: 'scholarships.manage', feature: 'scholarships', group: 'finance', rootOnly: false, name: { en: 'Scholarship calls, committees and results in their units', th: 'ประกาศทุน คณะกรรมการ และผลทุนในหน่วยงานที่ดูแล' } },
  { key: 'scholarships.review', feature: 'scholarships', group: 'finance', rootOnly: false, name: { en: 'Score and review scholarship applications as a committee member', th: 'ให้คะแนนและพิจารณาใบสมัครทุนในฐานะกรรมการ' } },
  { key: 'scholarships.award', feature: 'scholarships', group: 'finance', rootOnly: false, protected: true, name: { en: 'Approve scholarship awards and their amounts', th: 'อนุมัติผลทุนและจำนวนเงิน' } },
  { key: 'activities.manage', feature: 'activities', group: 'services', rootOnly: false, name: { en: 'Activities of their units, attendance, hours and claims', th: 'กิจกรรมของหน่วยงานที่ดูแล การเข้าร่วม ชั่วโมง และคำขอชั่วโมงจากภายนอก' } },
  { key: 'activities.checkin', feature: 'activities', group: 'services', rootOnly: false, name: { en: 'Check people in at activities they are named on', th: 'เช็กชื่อผู้เข้าร่วมกิจกรรมที่ได้รับมอบหมาย' } },
  { key: 'internships.manage', feature: 'internships', group: 'services', rootOnly: false, name: { en: 'Companies, placements, internship approval and supervisors in their units', th: 'สถานประกอบการ ตำแหน่งฝึก การอนุมัติฝึกงาน และอาจารย์นิเทศในหน่วยงานที่ดูแล' } },
  { key: 'internships.supervise', feature: 'internships', group: 'services', rootOnly: false, name: { en: 'Supervise interns: weekly logs and evaluation', th: 'นิเทศนักศึกษาฝึกงาน: บันทึกประจำสัปดาห์และการประเมิน' } },
  { key: 'announcements.post', feature: 'announcements', group: 'content', rootOnly: false, name: { en: 'Post announcements to groups in their units and see who read them', th: 'ประกาศถึงกลุ่มในหน่วยงานที่ดูแลและดูว่าใครอ่านแล้ว' } },
  { key: 'quality.view', feature: 'dataQuality', group: 'manage', rootOnly: false, name: { en: 'See data quality checks for their units', th: 'ดูผลตรวจคุณภาพข้อมูลของหน่วยงานที่ดูแล' } },
  { key: 'admin.health', feature: 'systemHealth', group: 'admin', rootOnly: true, name: { en: 'See system health: disk, database, mail queue, scheduled jobs and connections', th: 'ดูสุขภาพระบบ: ดิสก์ ฐานข้อมูล คิวอีเมล งานตามเวลา และการเชื่อมต่อ' } },
  { key: 'dashboard.view', feature: 'execDashboard', group: 'manage', rootOnly: false, name: { en: 'See the executive dashboard for their units', th: 'ดูแดชบอร์ดผู้บริหารของหน่วยงานที่ดูแล' } },
  { key: 'access.audit', feature: 'accessLog', group: 'manage', rootOnly: false, protected: true, name: { en: 'Read who opened the personal data of people in their units', th: 'ดูบันทึกว่าใครเปิดดูข้อมูลส่วนบุคคลของคนในหน่วยงานที่ดูแล' } },
  { key: 'privacy.manage', feature: ['privacy', 'retention'], group: 'manage', rootOnly: true, protected: true, name: { en: 'Privacy notice, consent purposes, privacy requests and retention periods', th: 'ประกาศความเป็นส่วนตัว วัตถุประสงค์ความยินยอม คำขอเรื่องข้อมูลส่วนบุคคล และระยะเวลาเก็บข้อมูล' } },
  { key: 'stats.export', feature: 'statsExport', group: 'manage', rootOnly: false, name: { en: 'Export statistics from templates for their units', th: 'ส่งออกรายงานสถิติตามแม่แบบของหน่วยงานที่ดูแล' } },
  { key: 'stats.manage', feature: 'statsExport', group: 'manage', rootOnly: true, name: { en: 'Statistics templates', th: 'แม่แบบรายงานสถิติ' } },
  { key: 'admin.integrations', feature: 'integrations', group: 'admin', rootOnly: true, protected: true, name: { en: 'API keys, webhooks and their logs', th: 'คีย์ API, webhook และบันทึกการใช้งาน' } },
  { key: 'admin.backups', feature: 'backups', group: 'admin', rootOnly: true, name: { en: 'Run, schedule and test backups', th: 'สั่งสำรอง ตั้งเวลา และทดสอบการกู้คืน' } },
  { key: 'system.mode', feature: 'admin', group: 'admin', rootOnly: true, adminRoleOnly: true, name: { en: 'Switch the site between demo and real data', th: 'สลับเว็บระหว่างข้อมูลทดลองและข้อมูลจริง' } },
];

const GROUPS = ['requests', 'content', 'admin', 'registry', 'finance', 'services', 'manage'];
const KEYS = new Set(PERMISSIONS.map((p) => p.key));
const byKey = new Map(PERMISSIONS.map((p) => [p.key, p]));
const isAdminPermission = (key) => key.startsWith('admin.');
const PROTECTED = new Set(PERMISSIONS.filter((p) => p.key.startsWith('records.') || p.protected === true).map((p) => p.key));
const RECORD_WRITES = new Set(['grades.enter', 'academics.manage', 'registration.manage', 'registration.approve', 'absences.manage', 'competency.manage', 'thesis.manage']);
const PRIVILEGED = new Set([...PERMISSIONS.filter((p) => p.group === 'admin').map((p) => p.key), ...PROTECTED, ...RECORD_WRITES]);
const STAFF_WORK = ['staff.requests', 'staff.content'];
const ADMIN_OVERSEES = new Set([...PROTECTED, ...RECORD_WRITES]);

const ADMIN_GRANTS = ['admin.health', 'quality.view', 'admin.backups'];

const ADMIN_PERMISSIONS = ['requests.own', 'admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org', 'workflow.manage', 'site.edit', 'faculty.site', 'translate.use', 'docgen.manage', 'system.mode'];

const BUILT_IN_ROLES = [
  { id: 'student', name: { en: 'Student', th: 'นักศึกษา' }, permissions: ['requests.own'], privileged: false },
  { id: 'teacher', name: { en: 'Teacher', th: 'อาจารย์' }, permissions: ['requests.own', 'sign.requests'], privileged: false },
  { id: 'department_head', name: { en: 'Head of department', th: 'หัวหน้าสาขา' }, permissions: ['requests.own', 'sign.requests', 'academics.view'], privileged: true },
  { id: 'dean', name: { en: 'Dean', th: 'คณบดี' }, permissions: ['requests.own', 'sign.requests', 'academics.view'], privileged: true },
  { id: 'registrar', name: { en: 'Registrar', th: 'งานทะเบียน' }, permissions: ['requests.own', 'staff.requests', 'staff.content', 'academics.manage', 'docgen.issue'], privileged: true },
  { id: 'finance', name: { en: 'Finance', th: 'การเงิน' }, permissions: ['requests.own', 'staff.requests'], privileged: true },
  { id: 'staff', name: { en: 'Staff', th: 'เจ้าหน้าที่' }, permissions: ['requests.own', 'staff.requests', 'staff.content', 'site.edit', 'faculty.site', 'docgen.issue'], privileged: true },
  { id: 'admin', name: { en: 'Admin', th: 'ผู้ดูแลระบบ' }, permissions: ADMIN_PERMISSIONS, privileged: true },
];
const BUILT_IN_IDS = new Set(BUILT_IN_ROLES.map((r) => r.id));
const LEGACY_ROLES = ['student', 'teacher', 'staff', 'admin'];
const PRIMARY_ORDER = ['admin', 'staff', 'registrar', 'finance', 'dean', 'department_head', 'teacher', 'student'];
const ROLE_ID = /^[a-z][a-z0-9_]{1,39}$/;

const TWO_FACTOR_ROLES = ['admin', 'staff', 'teacher'];
const twoFactorRolesOf = (appConfig = {}) => new Set(((appConfig.security || {}).twoFactor || {}).requiredRoles || TWO_FACTOR_ROLES);

function defaultRoles(appConfig = {}) {
  const required = twoFactorRolesOf(appConfig);
  const idle = ((appConfig.session || {}).idleMinutes) || {};
  return BUILT_IN_ROLES.map((r) => {
    const legacy = LEGACY_ROLES.includes(r.id);
    return {
      id: r.id,
      name: { ...r.name },
      permissions: [...r.permissions],
      builtIn: true,
      requireTwoFactor: legacy ? required.has(r.id) : r.privileged,
      idleMinutes: Number(idle[r.id]) > 0 ? Number(idle[r.id]) : legacy || !r.privileged ? 0 : 30,
    };
  });
}

function cleanPermissions(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter((k) => typeof k === 'string' && KEYS.has(k) && !byKey.get(k).adminRoleOnly))]
    .sort((a, b) => PERMISSIONS.findIndex((p) => p.key === a) - PERMISSIONS.findIndex((p) => p.key === b));
}

function primaryRole(roleIds) {
  const held = new Set(roleIds.map((id) => (BUILT_IN_IDS.has(id) ? id : 'staff')));
  if (!held.size) return 'student';
  for (const id of PRIMARY_ORDER) if (held.has(id)) return id;
  return 'staff';
}

module.exports = {
  PERMISSIONS, GROUPS, KEYS, byKey, isAdminPermission, PROTECTED, RECORD_WRITES, PRIVILEGED, STAFF_WORK, ADMIN_OVERSEES, BUILT_IN_ROLES, BUILT_IN_IDS, LEGACY_ROLES, ADMIN_GRANTS,
  PRIMARY_ORDER, ROLE_ID, twoFactorRolesOf, defaultRoles, cleanPermissions, primaryRole,
};
