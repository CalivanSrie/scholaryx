'use strict';

const GROUPS = ['basics', 'registry', 'teaching', 'services', 'manage', 'website'];

const FEATURES = [
  {
    key: 'accounts', group: 'basics', core: true,
    name: { en: 'Accounts', th: 'บัญชีผู้ใช้' },
    description: { en: 'Accounts, roles, the organisation and profiles.', th: 'บัญชีผู้ใช้ บทบาท โครงสร้างองค์กร และโปรไฟล์' },
  },
  {
    key: 'signin', group: 'basics', core: true,
    name: { en: 'Sign-in', th: 'การเข้าสู่ระบบ' },
    description: { en: 'Signing in with a password, invitations and "forgot password".', th: 'เข้าสู่ระบบด้วยรหัสผ่าน คำเชิญ และลืมรหัสผ่าน' },
  },
  {
    key: 'admin', group: 'basics', core: true,
    name: { en: 'Back office', th: 'หลังบ้าน' },
    description: { en: 'Settings, network limits, secrets and the change history.', th: 'การตั้งค่า การจำกัดเครือข่าย ความลับ และประวัติการเปลี่ยนแปลง' },
  },
  {
    key: 'twoFactor', group: 'basics', core: true,
    name: { en: 'Two-step sign-in', th: 'ยืนยันตัวตนสองขั้น' },
    description: { en: 'Codes from an authenticator app.', th: 'รหัสจากแอปยืนยันตัวตน' },
  },
  {
    key: 'workflow', group: 'basics', core: true,
    name: { en: 'Approval steps', th: 'ขั้นตอนอนุมัติ' },
    description: { en: 'The shared approval steps other systems use.', th: 'ขั้นตอนอนุมัติกลางที่ระบบอื่นใช้ร่วมกัน' },
  },
  {
    key: 'imports', group: 'basics', core: true,
    name: { en: 'Import and export', th: 'นำเข้าและส่งออก' },
    description: { en: 'Spreadsheet import and export shared by other systems.', th: 'การนำเข้าและส่งออกไฟล์ตารางที่ระบบอื่นใช้ร่วมกัน' },
  },
  {
    key: 'passkey', group: 'basics',
    name: { en: 'Passkeys', th: 'พาสคีย์' },
    description: { en: 'Signing in with a fingerprint or face.', th: 'เข้าสู่ระบบด้วยลายนิ้วมือหรือใบหน้า' },
  },
  {
    key: 'sso', group: 'basics', defaultOn: false,
    name: { en: 'University account sign-in', th: 'เข้าสู่ระบบด้วยบัญชีมหาวิทยาลัย' },
    description: { en: 'Microsoft 365, Google Workspace or another OpenID Connect provider.', th: 'Microsoft 365, Google Workspace หรือผู้ให้บริการ OpenID Connect อื่น' },
  },
  {
    key: 'avatars', group: 'basics',
    name: { en: 'Profile pictures', th: 'รูปโปรไฟล์' },
    description: { en: 'People add their own picture.', th: 'ผู้ใช้ใส่รูปของตนเองได้' },
  },
  {
    key: 'notifications', group: 'basics',
    name: { en: 'Notifications', th: 'การแจ้งเตือน' },
    description: { en: 'The bell with what is new for each person.', th: 'กระดิ่งแจ้งเรื่องใหม่ของแต่ละคน' },
  },
  {
    key: 'app', group: 'basics',
    name: { en: 'Mobile app', th: 'แอปมือถือ' },
    description: { en: 'Using the system from the Scholaryx mobile app.', th: 'ใช้งานระบบผ่านแอปมือถือ Scholaryx' },
  },
  {
    key: 'timetable', group: 'teaching', requires: ['academics'],
    name: { en: 'Class timetable', th: 'ตารางเรียนและตารางสอน' },
    description: { en: 'Imported sections, enrolments and advisors; who teaches what.', th: 'กลุ่มเรียน การลงทะเบียน และอาจารย์ที่ปรึกษาที่นำเข้า' },
  },
  {
    key: 'requests', group: 'services',
    name: { en: 'Requests', th: 'คำร้องและเอกสาร' },
    description: { en: 'Students ask for documents and send forms; staff handle them.', th: 'นักศึกษาขอเอกสารและยื่นแบบฟอร์ม เจ้าหน้าที่ดำเนินการ' },
  },
  {
    key: 'signatures', group: 'services', requires: ['requests'],
    name: { en: 'Teacher signatures', th: 'การลงนามของอาจารย์' },
    description: { en: 'Asking teachers to sign requests.', th: 'ขอให้อาจารย์ลงนามในคำร้อง' },
  },
  {
    key: 'verify', group: 'services', requires: ['requests'],
    name: { en: 'Document check', th: 'ตรวจสอบเอกสาร' },
    description: { en: 'Anyone checks a document the university issued.', th: 'ทุกคนตรวจสอบเอกสารที่มหาวิทยาลัยออกให้ได้' },
  },
  {
    key: 'documents', group: 'services',
    name: { en: 'Download list', th: 'รายการเอกสารดาวน์โหลด' },
    description: { en: 'The list of documents and forms to download.', th: 'รายการเอกสารและแบบฟอร์มให้ดาวน์โหลด' },
  },
  {
    key: 'announcements', group: 'services',
    name: { en: 'Announcements', th: 'ประกาศ' },
    description: { en: 'Announcements to everyone or to chosen groups, with read status and acknowledgement.', th: 'ประกาศถึงทุกคนหรือกลุ่มที่เลือก พร้อมสถานะการอ่านและการรับทราบ' },
  },
  {
    key: 'website', group: 'website',
    name: { en: 'University website', th: 'เว็บไซต์มหาวิทยาลัย' },
    description: { en: 'The university pages, news and units.', th: 'หน้าเว็บมหาวิทยาลัย ข่าว และหน่วยงาน' },
  },
  {
    key: 'facultySites', group: 'website', requires: ['website'],
    name: { en: 'Faculty websites', th: 'เว็บไซต์คณะและหน่วยงาน' },
    description: { en: 'Each faculty and unit with pages of its own.', th: 'คณะและหน่วยงานมีหน้าเว็บของตนเอง' },
  },
  {
    key: 'messages', group: 'website', requires: ['website'],
    name: { en: 'Contact messages', th: 'กล่องข้อความติดต่อ' },
    description: { en: 'Contact, questions and answers, and feedback forms.', th: 'แบบฟอร์มติดต่อ ถาม-ตอบ และข้อเสนอแนะ' },
  },
  {
    key: 'landing', group: 'website',
    name: { en: 'Front page', th: 'หน้าแรก' },
    description: { en: 'The public front page at /.', th: 'หน้าแรกสาธารณะที่ /' },
  },
  {
    key: 'translator', group: 'website', defaultOn: false,
    name: { en: 'Translations', th: 'ตัวช่วยแปลภาษา' },
    description: { en: 'Lists public content missing a language; with an AI key, drafts English for an admin to check.', th: 'แสดงเนื้อหาสาธารณะที่ยังขาดภาษาใด และร่างคำแปลอังกฤษด้วย AI ให้แอดมินตรวจเมื่อตั้งคีย์ไว้' },
  },
  {
    key: 'academics', group: 'registry',
    name: { en: 'Academic records', th: 'ข้อมูลวิชาการ' },
    description: { en: 'Terms and the academic calendar, courses, curricula, sections and who is enrolled in them.', th: 'ภาคเรียนและปฏิทินการศึกษา รายวิชา หลักสูตร กลุ่มเรียน และรายชื่อนักศึกษาในกลุ่มเรียน' },
  },
  {
    key: 'studentRecords', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Student records', th: 'ระเบียนประวัตินักศึกษา' },
    description: { en: 'Each student\'s record and photo; changes wait for approval.', th: 'ระเบียนประวัติและรูปถ่ายของนักศึกษา การแก้ไขต้องรออนุมัติ' },
  },
  {
    key: 'docgen', group: 'basics', core: true,
    name: { en: 'Document templates', th: 'แม่แบบเอกสาร' },
    description: { en: 'Certificates and letters made from templates as PDF, with a code anyone can check.', th: 'หนังสือรับรองและจดหมายจากแม่แบบเป็น PDF พร้อมรหัสที่ทุกคนตรวจสอบได้' },
  },
  {
    key: 'signInStats', group: 'basics',
    name: { en: 'Sign-in history', th: 'ประวัติการเข้าสู่ระบบ' },
    description: { en: 'Each person sees when, how and from where their account was signed in to.', th: 'ผู้ใช้ดูได้ว่าบัญชีของตนถูกเข้าสู่ระบบเมื่อใด ด้วยวิธีใด และจากที่ไหน' },
  },
  {
    key: 'dirSync', group: 'basics', defaultOn: false,
    name: { en: 'Account directory sync', th: 'ดึงรายชื่อบัญชีจากระบบอีเมลมหาวิทยาลัย' },
    description: { en: 'Makes, updates and turns off accounts from chosen Microsoft 365 groups or Google Workspace groups and organisational units.', th: 'สร้าง ปรับปรุง และปิดบัญชีตามกลุ่มที่เลือกใน Microsoft 365 หรือกลุ่มและหน่วยองค์กรใน Google Workspace' },
  },
  {
    key: 'grades', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Grades', th: 'ระบบเกรด' },
    description: { en: 'Scores, grade sheets with approval, GPA and transcripts.', th: 'คะแนน ใบส่งเกรดพร้อมขั้นอนุมัติ เกรดเฉลี่ย และใบแสดงผลการเรียน' },
  },
  {
    key: 'registration', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Course registration', th: 'ลงทะเบียนรายวิชา' },
    description: { en: 'Students register, add, drop and withdraw courses with approval, seats, waitlists and class codes.', th: 'นักศึกษาลงทะเบียน เพิ่ม ลด และถอนรายวิชาผ่านขั้นอนุมัติ พร้อมที่นั่ง รายชื่อรอ และรหัสชั้นเรียน' },
  },
  {
    key: 'examTimetable', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Exam timetable', th: 'ตารางสอบ' },
    description: { en: 'Midterm, final and make-up exam slots with rooms, seats and conflict checks, published after a second person approves.', th: 'ตารางสอบกลางภาค ปลายภาค และสอบชดเชย พร้อมห้องสอบ ที่นั่ง และการตรวจตารางชน ประกาศเมื่อผู้อนุมัติอีกคนอนุมัติ' },
  },
  {
    key: 'assistance', group: 'services', requires: ['workflow', 'studentRecords'],
    name: { en: 'Special assistance', th: 'ความช่วยเหลือพิเศษ' },
    description: { en: 'Students ask for exam and class arrangements such as extra time or a separate room; only the people who need to know see them.', th: 'นักศึกษาขอการจัดสอบและการเรียนพิเศษ เช่น เวลาสอบเพิ่มหรือห้องสอบแยก เฉพาะผู้ที่จำเป็นต้องรู้เท่านั้นที่เห็น' },
  },
  {
    key: 'absences', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Leave and make-up exams', th: 'การลาและสอบชดเชย' },
    description: { en: 'Class leave acknowledged by the teachers, missed exams with make-up exams, and leave of absence for a term.', th: 'การลาเรียนที่อาจารย์รับทราบ การขาดสอบและสอบชดเชย และการลาพักการศึกษาทั้งภาคเรียน' },
  },
  {
    key: 'graduation', group: 'registry', requires: ['grades', 'workflow'],
    name: { en: 'Graduation check', th: 'ตรวจสอบจบ' },
    description: { en: 'Curriculum rules, the graduation check of each student and graduation applications with approval.', th: 'เกณฑ์ของหลักสูตร การตรวจสอบจบของนักศึกษาแต่ละคน และคำขอสำเร็จการศึกษาพร้อมขั้นอนุมัติ' },
  },
  {
    key: 'academicStanding', group: 'registry', requires: ['grades', 'workflow', 'graduation'],
    name: { en: 'Academic standing', th: 'สถานภาพทางวิชาการ' },
    description: { en: 'Probation, retirement and honours worked out each term and published after approval.', th: 'การรอพินิจ การพ้นสภาพ และเกียรตินิยม คำนวณทุกภาคและประกาศหลังอนุมัติ' },
  },
  {
    key: 'competency', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Competency tests', th: 'ผลสอบวัดสมรรถนะ' },
    description: { en: 'Test types, results entered or imported and published after approval, and result reports.', th: 'ประเภทการสอบ ผลสอบที่กรอกหรือนำเข้าและประกาศหลังอนุมัติ และใบรายงานผลสอบ' },
  },
  {
    key: 'classLists', group: 'registry', requires: ['studentRecords'],
    name: { en: 'Class lists', th: 'ทะเบียนรายชื่อ' },
    description: { en: 'Lists of students by campus, level, faculty, curriculum and year of admission, with spreadsheet and Word exports for staff.', th: 'รายชื่อนักศึกษาตามศูนย์ ระดับ คณะ หลักสูตร และปีที่เข้า พร้อมส่งออกเป็นไฟล์ตารางและไฟล์ Word สำหรับเจ้าหน้าที่' },
  },
  {
    key: 'creditTransfer', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Credit transfer', th: 'เทียบโอนหน่วยกิต' },
    description: { en: 'Students ask to transfer credits from courses taken elsewhere; accepted courses count in the graduation check after approval.', th: 'นักศึกษายื่นเทียบโอนหน่วยกิตจากรายวิชาที่เรียนจากที่อื่น รายวิชาที่รับเทียบนับในการตรวจสอบจบหลังอนุมัติ' },
  },
  {
    key: 'thesis', group: 'registry', requires: ['academics', 'workflow'],
    name: { en: 'Thesis and projects', th: 'วิทยานิพนธ์และโครงงาน' },
    description: { en: 'Topics, advisors and committees, examinations with their results, and the final file, each step with approval.', th: 'หัวข้อ อาจารย์ที่ปรึกษาและกรรมการ การสอบและผลสอบ และไฟล์ฉบับสมบูรณ์ ทุกขั้นมีการอนุมัติ' },
  },
  {
    key: 'integrity', group: 'registry', requires: ['academics', 'workflow', 'studentRecords'],
    name: { en: 'Academic integrity', th: 'ความซื่อสัตย์ทางวิชาการ' },
    description: { en: 'Reports of cheating and plagiarism, the statement of the student, investigation and decision, seen only by those who must know.', th: 'การรายงานการทุจริตและการลอกผลงาน คำชี้แจงของนักศึกษา การสอบสวนและการตัดสิน ให้เห็นเฉพาะผู้ที่จำเป็น' },
  },
  {
    key: 'attendance', group: 'teaching', requires: ['academics'],
    name: { en: 'Class attendance', th: 'เช็กชื่อเข้าเรียน' },
    description: { en: 'Students check in with a code that changes every 15 seconds; teachers correct marks and see who passes the absence limit.', th: 'นักศึกษาเช็กชื่อด้วยรหัสที่เปลี่ยนทุก 15 วินาที อาจารย์แก้ไขการเช็กชื่อได้และเห็นผู้ที่ขาดเรียนเกินเกณฑ์' },
  },
  {
    key: 'assignments', group: 'teaching', requires: ['academics'],
    name: { en: 'Assignments', th: 'งานที่มอบหมาย' },
    description: { en: 'Assignments with due dates, file submissions with safety checks, late work and scores that can go to the grade sheet.', th: 'งานที่มอบหมายพร้อมกำหนดส่ง การส่งไฟล์ที่ผ่านการตรวจความปลอดภัย การส่งช้า และคะแนนที่ส่งเข้าใบส่งเกรดได้' },
  },
  {
    key: 'evaluation', group: 'teaching', requires: ['academics', 'workflow'],
    name: { en: 'Teaching evaluation', th: 'ประเมินการสอน' },
    description: { en: "Anonymous teaching evaluation near the end of term; a course's grade is shown after its evaluation is done.", th: 'ประเมินการสอนแบบไม่ระบุตัวตนช่วงปลายภาค เกรดของรายวิชาจะแสดงเมื่อประเมินรายวิชานั้นแล้ว' },
  },
  {
    key: 'advisors', group: 'services', requires: ['academics', 'studentRecords'],
    name: { en: 'Advisors', th: 'อาจารย์ที่ปรึกษา' },
    description: { en: 'Advisors see their advisees, keep meeting notes, offer appointment times and get warnings about students at risk.', th: 'อาจารย์ที่ปรึกษาเห็นรายชื่อนักศึกษาในความดูแล บันทึกการพบ เปิดเวลานัดหมาย และได้รับการแจ้งเตือนนักศึกษากลุ่มเสี่ยง' },
  },
  {
    key: 'feedback', group: 'services',
    name: { en: 'Feedback', th: 'เสนอความคิดเห็น' },
    description: { en: 'Students and staff send suggestions, with or without their name; the office answers and closes them.', th: 'นักศึกษาและบุคลากรส่งข้อเสนอแนะ จะระบุชื่อหรือไม่ก็ได้ หน่วยงานตอบกลับและปิดเรื่อง' },
  },
  {
    key: 'issues', group: 'services',
    name: { en: 'Problem reports', th: 'แจ้งปัญหา' },
    description: { en: 'Report building and IT problems with photos; the responsible unit takes them on, tracks them and closes them.', th: 'แจ้งปัญหาอาคารและไอทีพร้อมรูปถ่าย หน่วยงานที่รับผิดชอบรับเรื่อง ติดตาม และปิดงาน' },
  },
  {
    key: 'bookings', group: 'services', requires: ['workflow'],
    name: { en: 'Room and equipment booking', th: 'จองห้องและอุปกรณ์' },
    description: { en: 'Book rooms and borrow equipment without double bookings, with approval by the person in charge when needed.', th: 'จองห้องและยืมอุปกรณ์โดยไม่จองซ้อน พร้อมการอนุมัติจากผู้รับผิดชอบเมื่อจำเป็น' },
  },
  {
    key: 'fees', group: 'services', requires: ['academics', 'workflow'],
    name: { en: 'Fees and receipts', th: 'ค่าธรรมเนียมและใบเสร็จ' },
    description: { en: 'Term invoices with PromptPay QR, payments recorded or imported by finance and confirmed by a second person, receipts with a check code, and the outstanding debt hold on registration.', th: 'ใบแจ้งหนี้รายภาคพร้อม QR พร้อมเพย์ การบันทึกหรือนำเข้าการชำระโดยการเงินและยืนยันโดยอีกคน ใบเสร็จที่มีรหัสตรวจ และการระงับลงทะเบียนเมื่อมีหนี้ค้าง' },
  },
  {
    key: 'scholarships', group: 'services', requires: ['academics', 'workflow'],
    name: { en: 'Scholarships', th: 'ทุนการศึกษา' },
    description: { en: 'Scholarship calls, applications with documents, review by the advisor, a committee and finance, and awards that can reduce term fees.', th: 'ประกาศทุน สมัครพร้อมเอกสาร พิจารณาโดยอาจารย์ที่ปรึกษา คณะกรรมการ และการเงิน และผลทุนที่หักค่าธรรมเนียมรายภาคได้' },
  },
  {
    key: 'activities', group: 'services', requires: ['academics'],
    name: { en: 'Activities', th: 'กิจกรรม' },
    description: { en: 'Activity listings, sign-up, check-in by scanning, activity hours and the activity transcript.', th: 'ประกาศกิจกรรม ลงชื่อ สแกนเข้าร่วม ชั่วโมงกิจกรรม และทรานสคริปต์กิจกรรม' },
  },
  {
    key: 'internships', group: 'services', requires: ['academics', 'workflow'],
    name: { en: 'Internships', th: 'ฝึกงานและสหกิจ' },
    description: { en: 'Companies and placements, applications with approval, weekly logs, and evaluation by the supervisor and the company mentor through a one-time link.', th: 'สถานประกอบการและตำแหน่งฝึก การสมัครพร้อมการอนุมัติ บันทึกประจำสัปดาห์ และการประเมินโดยอาจารย์นิเทศและพี่เลี้ยงผ่านลิงก์ใช้ครั้งเดียว' },
  },
  {
    key: 'calendarFeeds', group: 'manage', requires: ['academics'],
    name: { en: 'Calendar links', th: 'ลิงก์ปฏิทิน' },
    description: { en: 'Private links that put your classes, exams and dates into Google, Outlook or Apple calendars; you can stop a link at any time.', th: 'ลิงก์ส่วนตัวที่นำตารางเรียน ตารางสอบ และวันสำคัญไปแสดงในปฏิทิน Google, Outlook หรือ Apple และยกเลิกลิงก์ได้ทุกเมื่อ' },
  },
  {
    key: 'dataQuality', group: 'manage',
    name: { en: 'Data quality', th: 'ตรวจคุณภาพข้อมูล' },
    description: { en: 'Lists what is missing or inconsistent — students without an advisor, sections without a teacher, terms without dates, content without English — with a link to fix each one.', th: 'แสดงข้อมูลที่ขาดหรือไม่ตรงกัน เช่น นักศึกษาไม่มีอาจารย์ที่ปรึกษา กลุ่มเรียนไม่มีผู้สอน ภาคเรียนไม่มีวันที่ เนื้อหาไม่มีภาษาอังกฤษ พร้อมลิงก์ไปแก้' },
  },
  {
    key: 'systemHealth', group: 'manage',
    name: { en: 'System health', th: 'สุขภาพระบบ' },
    description: { en: 'Disk space, the database, the mail queue, scheduled jobs and connections at a glance, with warnings.', th: 'พื้นที่ดิสก์ ฐานข้อมูล คิวอีเมล งานตามเวลา และการเชื่อมต่อ ในหน้าเดียว พร้อมการเตือน' },
  },
  {
    key: 'execDashboard', group: 'manage', requires: ['academics'],
    name: { en: 'Executive dashboard', th: 'แดชบอร์ดผู้บริหาร' },
    description: { en: 'Student numbers, grade distribution, retention and pending work for each unit, as totals only.', th: 'จำนวนนักศึกษา การกระจายเกรด อัตราคงอยู่ และงานค้างของแต่ละหน่วยงาน เป็นตัวเลขรวมเท่านั้น' },
  },
  {
    key: 'accessLog', group: 'manage',
    name: { en: 'Personal data access log', th: 'บันทึกการเข้าดูข้อมูลส่วนบุคคล' },
    description: { en: 'Records who opened whose personal data and when; everyone can see who viewed their own data.', th: 'บันทึกว่าใครเปิดดูข้อมูลส่วนบุคคลของใคร เมื่อใด และทุกคนดูได้ว่าใครเปิดดูข้อมูลของตน' },
  },
  {
    key: 'privacy', group: 'manage', requires: ['workflow'],
    name: { en: 'Privacy notice and consent', th: 'ประกาศความเป็นส่วนตัวและความยินยอม' },
    description: { en: 'The privacy notice people acknowledge, optional consents they can give or withdraw, and privacy requests to the institution.', th: 'ประกาศความเป็นส่วนตัวที่ผู้ใช้รับทราบ ความยินยอมที่ให้หรือถอนได้ และคำขอเกี่ยวกับข้อมูลส่วนบุคคลถึงสถาบัน' },
  },
  {
    key: 'dataExport', group: 'manage',
    name: { en: 'Download my data', th: 'ดาวน์โหลดข้อมูลของฉัน' },
    description: { en: 'Everyone can download a copy of the data the system holds about them.', th: 'ทุกคนดาวน์โหลดสำเนาข้อมูลของตนที่ระบบเก็บไว้ได้' },
  },
  {
    key: 'retention', group: 'manage', requires: ['workflow'],
    name: { en: 'Data retention', th: 'ระยะเวลาเก็บข้อมูล' },
    description: { en: 'How long each kind of log and temporary data is kept, then deleted or made anonymous automatically, after a second person agrees.', th: 'กำหนดระยะเวลาเก็บบันทึกและข้อมูลชั่วคราวแต่ละชนิด แล้วลบหรือทำให้ไม่ระบุตัวตนโดยอัตโนมัติ เมื่ออีกคนเห็นชอบ' },
  },
  {
    key: 'statsExport', group: 'manage', requires: ['execDashboard'],
    name: { en: 'Statistics export', th: 'ส่งออกรายงานสถิติ' },
    description: { en: 'Totals for central agencies from templates you set up, as CSV or Excel.', th: 'ตัวเลขรวมสำหรับหน่วยงานกลางตามแม่แบบที่ตั้งไว้ เป็น CSV หรือ Excel' },
  },
  {
    key: 'integrations', group: 'manage', defaultOn: false,
    name: { en: 'Connections: API keys and webhooks', th: 'การเชื่อมต่อ: คีย์ API และ webhook' },
    description: { en: 'Other systems read chosen data with their own key and are told when things change.', th: 'ระบบอื่นอ่านข้อมูลที่เลือกด้วยคีย์ของตนเอง และได้รับแจ้งเมื่อมีการเปลี่ยนแปลง' },
  },
  {
    key: 'backups', group: 'manage',
    name: { en: 'Backups', th: 'สำรองข้อมูล' },
    description: { en: 'Back up the database on a schedule and test that a backup can be restored, in a separate place.', th: 'สำรองฐานข้อมูลตามเวลา และทดสอบว่ากู้คืนได้ในที่แยก' },
  },
  {
    key: 'admissions', group: 'registry', requires: ['academics', 'workflow', 'studentRecords'], defaultOn: false,
    name: { en: 'Admissions', th: 'รับสมัคร' },
    description: { en: 'Admission rounds, online applications from people outside the university, review by a committee, results, seat confirmation and enrolment as students.', th: 'รอบรับสมัคร การสมัครออนไลน์จากบุคคลภายนอก การพิจารณาโดยคณะกรรมการ ประกาศผล การยืนยันสิทธิ์ และการขึ้นทะเบียนเป็นนักศึกษา' },
  },
].map((f) => ({ core: false, defaultOn: true, requires: [], ...f }));

const byKey = new Map(FEATURES.map((f) => [f.key, f]));
const SWITCHABLE = FEATURES.filter((f) => !f.core).map((f) => f.key);
const isKnown = (spec) => spec === 'core' || byKey.has(spec);
const validSpec = (spec) => (Array.isArray(spec) ? spec.length > 0 && spec.every(isKnown) : isKnown(spec));

const at = (obj, keys) => keys.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
function put(obj, keys, value) {
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (!o[k] || typeof o[k] !== 'object' || Array.isArray(o[k])) o[k] = {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = value;
}

const OLD_SWITCHES = [
  { key: 'landing', path: ['landing', 'enabled'], read: (v) => v !== false },
  { key: 'website', path: ['sitePages', 'enabled'], read: (v) => v !== false },
  { key: 'passkey', path: ['auth', 'passkey', 'enabled'], read: (v) => v === true },
  { key: 'sso', path: ['auth', 'sso', 'enabled'], read: (v) => v === true },
];

function parseOff(text) {
  const out = new Set();
  const unknown = [];
  for (const raw of String(text || '').split(/[\s,]+/)) {
    const key = raw.trim();
    if (!key) continue;
    if (SWITCHABLE.includes(key)) out.add(key);
    else unknown.push(key.replace(/[^\w-]/g, '?').slice(0, 40));
  }
  return { off: out, unknown };
}

function dependentsOf(key) {
  const out = [];
  const walk = (k) => {
    for (const f of FEATURES) {
      if (f.requires.includes(k) && !out.includes(f.key)) {
        out.push(f.key);
        walk(f.key);
      }
    }
  };
  walk(key);
  return out;
}

class FeatureError extends Error {
  constructor(code, field) {
    super(code);
    this.code = code;
    this.field = field;
  }
}

function createFeatures({ settings = null, env = process.env } = {}) {
  const { off: forcedOff, unknown } = parseOff(env.SCX_FEATURES_OFF);
  const readiness = new Map();
  const source = () => (settings && typeof settings.get === 'function' ? settings.get() : {});

  function stored(key, from) {
    const v = at(from, ['features', key]);
    return typeof v === 'boolean' ? v : undefined;
  }
  function switchValue(key, from = source()) {
    const f = byKey.get(key);
    if (!f) return false;
    if (f.core) return true;
    const v = stored(key, from);
    return v === undefined ? f.defaultOn : v;
  }
  function onIn(key, from, seen = new Set()) {
    if (key === 'core') return true;
    const f = byKey.get(key);
    if (!f) return false;
    if (f.core) return true;
    if (forcedOff.has(key) || seen.has(key) || !switchValue(key, from)) return false;
    seen.add(key);
    return f.requires.every((k) => onIn(k, from, new Set(seen)));
  }
  const on = (spec) => (Array.isArray(spec) ? spec.some((k) => onIn(k, source())) : onIn(spec, source()));
  const isReady = (key) => {
    const fn = readiness.get(key);
    if (!fn) return true;
    try {
      return Boolean(fn());
    } catch {
      return false;
    }
  };
  const usable = (key) => on(key) && isReady(key);
  const list = () => FEATURES.filter((f) => usable(f.key)).map((f) => f.key);

  function view(merged) {
    for (const s of OLD_SWITCHES) put(merged, s.path, onIn(s.key, merged));
    return merged;
  }

  function migrate() {
    if (!settings || typeof settings.getOverrides !== 'function') return {};
    const merged = settings.get();
    const overrides = settings.getOverrides();
    const saved = overrides.features && typeof overrides.features === 'object' && !Array.isArray(overrides.features) ? overrides.features : {};
    const add = {};
    for (const s of OLD_SWITCHES) {
      if (typeof saved[s.key] === 'boolean' || stored(s.key, merged) !== undefined) continue;
      const before = s.read(at(merged, s.path));
      if (before !== byKey.get(s.key).defaultOn) add[s.key] = before;
    }
    if (Object.keys(add).length) settings.saveOverrides({ ...overrides, features: { ...saved, ...add } });
    return add;
  }

  function start() {
    const moved = migrate();
    if (settings && typeof settings.useView === 'function') settings.useView(view);
    if (unknown.length) console.warn(`[features] SCX_FEATURES_OFF: not a system that can be switched off: ${unknown.join(', ')}`);
    if (forcedOff.size) console.log(`[features] switched off by SCX_FEATURES_OFF: ${[...forcedOff].join(', ')}`);
    return moved;
  }

  function state() {
    const from = source();
    return FEATURES.map((f) => ({
      key: f.key,
      group: f.group,
      name: { ...f.name },
      description: { ...f.description },
      core: f.core,
      requires: [...f.requires],
      dependents: dependentsOf(f.key),
      defaultOn: f.defaultOn,
      switch: f.core ? true : !forcedOff.has(f.key) && switchValue(f.key, from),
      on: onIn(f.key, from),
      locked: forcedOff.has(f.key),
      needsSetup: onIn(f.key, from) && !isReady(f.key),
    }));
  }

  function plan(changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new FeatureError('invalid_fields', 'changes');
    const entries = Object.entries(changes);
    if (!entries.length || entries.length > FEATURES.length) throw new FeatureError('invalid_fields', 'changes');
    const from = source();
    const next = {};
    for (const [key, value] of entries) {
      if (!SWITCHABLE.includes(key) || typeof value !== 'boolean') throw new FeatureError('invalid_fields', key);
      if (value && forcedOff.has(key)) throw new FeatureError('feature_locked', key);
      next[key] = value;
    }
    const before = Object.fromEntries(SWITCHABLE.map((k) => [k, onIn(k, from)]));
    const saved = at(from, ['features']);
    const features = { ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}) };
    for (const [key, value] of Object.entries(next)) features[key] = value;
    const after = Object.fromEntries(SWITCHABLE.map((k) => [k, onIn(k, { ...from, features })]));
    const changed = SWITCHABLE.filter((k) => switchValue(k, from) !== switchValue(k, { features }) || before[k] !== after[k]);
    return {
      features,
      turnedOn: SWITCHABLE.filter((k) => !before[k] && after[k]),
      turnedOff: SWITCHABLE.filter((k) => before[k] && !after[k]),
      followed: SWITCHABLE.filter((k) => before[k] && !after[k] && !(k in next)),
      switched: Object.keys(next).filter((k) => switchValue(k, from) !== next[k]),
      changed,
    };
  }

  function save(changes) {
    const p = plan(changes);
    if (!settings || typeof settings.saveOverrides !== 'function') throw new FeatureError('not_available');
    settings.saveOverrides({ ...settings.getOverrides(), features: p.features });
    return p;
  }

  return {
    on,
    usable,
    list,
    registry: FEATURES,
    ready: (key, fn) => {
      if (byKey.has(key) && typeof fn === 'function') readiness.set(key, fn);
    },
    isReady,
    locked: (key) => forcedOff.has(key),
    state,
    plan,
    save,
    start,
    view,
    migrate,
  };
}

module.exports = { createFeatures, FEATURES, GROUPS, SWITCHABLE, byKey, validSpec, dependentsOf, parseOff, FeatureError, OLD_SWITCHES };
