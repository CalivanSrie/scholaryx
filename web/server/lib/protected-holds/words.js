'use strict';

const REASONS = {
  password_reset: { th: 'ผู้ดูแลระบบรีเซ็ตรหัสผ่านของบัญชีนี้', en: 'An administrator reset the password of this account' },
  two_factor_reset: { th: 'ผู้ดูแลระบบรีเซ็ตการยืนยันตัวตนสองขั้นตอนของบัญชีนี้', en: 'An administrator reset two-step sign-in for this account' },
  passkeys_removed: { th: 'ผู้ดูแลระบบลบการเข้าสู่ระบบด้วยลายนิ้วมือหรือใบหน้าของบัญชีนี้', en: 'An administrator removed fingerprint or face sign-in from this account' },
  sso_unlinked: { th: 'บัญชีนี้ถูกยกเลิกการเชื่อมกับบัญชีมหาวิทยาลัย', en: 'The university account of this account was unlinked' },
  email_changed: { th: 'อีเมลของบัญชีนี้ถูกเปลี่ยนโดยผู้อื่น', en: 'Someone else changed the email address of this account' },
  invited_again: { th: 'ผู้ดูแลระบบส่งลิงก์ตั้งรหัสผ่านของบัญชีนี้อีกครั้ง', en: 'An administrator sent a new set-password link for this account' },
  reactivated: { th: 'ผู้ดูแลระบบเปิดใช้บัญชีนี้อีกครั้ง', en: 'An administrator turned this account back on' },
  sso_linked: { th: 'บัญชีนี้ถูกเชื่อมกับบัญชีมหาวิทยาลัยจากการเข้าสู่ระบบที่ไม่ได้มาจากบัญชีนี้เอง', en: 'This account was linked to a university sign-in that did not come from this account itself' },
  reset_link_used: { th: 'มีการตั้งรหัสผ่านใหม่ด้วยลิงก์ทางอีเมลระหว่างที่พักสิทธิ์', en: 'A new password was set with an email link while access was paused' },
  invite_used: { th: 'มีการตั้งรหัสผ่านด้วยลิงก์เชิญระหว่างที่พักสิทธิ์', en: 'A password was set with an invitation link while access was paused' },
  first_grant: { th: 'บัญชีนี้ได้รับสิทธิ์ข้อมูลที่ต้องคุ้มครองเป็นครั้งแรก', en: 'This account was given rights to protected data for the first time' },
  changed: { th: 'ข้อมูลการเข้าสู่ระบบของบัญชีนี้ถูกเปลี่ยนโดยผู้อื่น', en: 'Someone else changed how this account signs in' },
};

const SOURCES = {
  sso: { th: 'การเข้าสู่ระบบด้วยบัญชีมหาวิทยาลัย (SSO)', en: 'University account sign-in (SSO)' },
  directory: { th: 'การซิงก์รายชื่อจากระบบบัญชีของมหาวิทยาลัย', en: 'Directory sync' },
  mail: { th: 'การส่งอีเมลและที่อยู่เว็บไซต์ (ลิงก์ตั้งรหัสผ่าน)', en: 'Email sending and the site address (password links)' },
};

const SYSTEM = { th: 'ระบบ', en: 'The system' };

const ACCOUNT_SUBJECT = { th: 'พักสิทธิ์เข้าถึงข้อมูลที่ต้องคุ้มครองชั่วคราว', en: 'Access to protected data is paused for a while' };

const accountBody = (account) => ({
  th: [`ข้อมูลการเข้าสู่ระบบของบัญชี ${account} เพิ่งเปลี่ยน ระบบจึงพักการเข้าถึงระเบียนประวัตินักศึกษาและบางหน้าที่มีข้อมูลส่วนตัวของบัญชีนี้ไว้ 24 ชั่วโมงเพื่อความปลอดภัย คำร้อง เอกสาร และตารางเรียนยังใช้ได้ตามปกติ`],
  en: [`How account ${account} signs in has just changed, so its access to student records and to some pages with personal data is paused for 24 hours to keep the data safe. Requests, documents and timetables work as usual.`],
});

const accountAfter = (support) => ({
  th: [support ? `หากท่านไม่ได้ขอให้เปลี่ยน กรุณาติดต่อ ${support} โดยเร็ว` : 'หากท่านไม่ได้ขอให้เปลี่ยน กรุณาติดต่อสำนักงานคณะหรือผู้ดูแลระบบของมหาวิทยาลัยโดยเร็ว'],
  en: [support ? `If you did not ask for this, contact ${support} at once.` : 'If you did not ask for this, contact your faculty office or the university\'s system administrator at once.'],
});

const SOURCE_SUBJECT = { th: 'มีการเปลี่ยนแหล่งเข้าสู่ระบบ', en: 'A sign-in source was changed' };

const sourceBody = (what, pausing) => ({
  th: [pausing
    ? `มีการเปลี่ยนการตั้งค่า${what.th} ระบบจึงพักการเข้าถึงระเบียนประวัตินักศึกษาของทุกบัญชีที่เข้าสู่ระบบผ่านช่องทางนี้ได้ไว้ 24 ชั่วโมง รวมถึงบัญชีที่เชื่อมระหว่างนี้`
    : `มีการเปลี่ยนการตั้งค่า${what.th} ขณะนี้ยังไม่มีผู้ถือสิทธิ์ระเบียนประวัติหรือระเบียนประวัตินักศึกษา จึงไม่มีการพักสิทธิ์`],
  en: [pausing
    ? `The settings of ${what.en} were changed, so access to student records is paused for 24 hours for every account that can sign in this way, accounts linked meanwhile included.`
    : `The settings of ${what.en} were changed. Nobody holds student-record rights or has a student record yet, so nothing is paused.`],
});

const SOURCE_OFF_SUBJECT = { th: 'มีการปิดแหล่งเข้าสู่ระบบ', en: 'A sign-in source was turned off' };

const sourceOffBody = (what) => ({
  th: [`มีการปิด${what.th} บัญชีที่เคยเข้าสู่ระบบหรือรับลิงก์ผ่านช่องทางนี้จะใช้ช่องทางนี้ไม่ได้จนกว่าจะเปิดอีกครั้ง การเปิดอีกครั้งจะพักการเข้าถึงระเบียนประวัตินักศึกษาไว้ 24 ชั่วโมงตามปกติ`],
  en: [`${what.en} was turned off. Accounts that signed in or got links this way cannot use it until it is turned on again; turning it on again pauses access to student records for 24 hours as usual.`],
});

const SOURCE_OFF_AFTER = {
  th: ['หากไม่ได้คาดว่าจะมีการเปลี่ยนนี้ กรุณาตรวจสอบประวัติการเปลี่ยนแปลงในหน้าผู้ดูแลระบบ'],
  en: ['If you did not expect this change, check the change history in the back office.'],
};

const SOURCE_AFTER = {
  th: ['หากไม่ได้คาดว่าจะมีการเปลี่ยนนี้ กรุณาตรวจสอบประวัติการเปลี่ยนแปลงในหน้าผู้ดูแลระบบ การพักสิทธิ์ยกเลิกผ่านหน้าเว็บไม่ได้'],
  en: ['If you did not expect this change, check the change history in the back office. The pause cannot be lifted from the web.'],
};

module.exports = { REASONS, SOURCES, SYSTEM, ACCOUNT_SUBJECT, accountBody, accountAfter, SOURCE_SUBJECT, sourceBody, SOURCE_OFF_SUBJECT, sourceOffBody, SOURCE_OFF_AFTER, SOURCE_AFTER };
