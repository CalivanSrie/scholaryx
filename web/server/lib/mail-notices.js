'use strict';

/**
 * Email notices (only when email is set up, server/lib/mailer.js). Thai and English in one message, short,
 * with a link to the page to look at. Links use the site address set in the back office (Admin → site
 * address / SCX_PUBLIC_URL), never the address a visitor sent, so nobody can make the mail point elsewhere.
 * No document contents, files or passwords are ever put in an email. The one text sent as written is an answer
 * staff write to a visitor of the contact pages, to the address that visitor gave.
 * Mail a signed-in person's action causes counts against that person's own hourly allowance (mailer.js), a larger one
 * for staff and admins. Notices about the account's own safety (a passkey added, a lock) never do: whoever holds the
 * session could otherwise use the allowance up first and act without the owner hearing of it.
 */

const { renderMail, inLang } = require('./mail-layout');
const languages = require('./languages');
const { createRateLimiter } = require('./rate-limit');
const { createAccess } = require('./access');
const P = require('./permissions');

const STATUS = {
  processing: ['กำลังดำเนินการ', 'In progress', 'info'],
  approved: ['อนุมัติแล้ว', 'Approved', 'good'],
  attention: ['ต้องแก้ไข', 'Needs changes', 'warn'],
  rejected: ['ไม่อนุมัติ', 'Not approved', 'warn'],
};

const MESSAGE_KIND = {
  contact: ['ติดต่อสอบถาม', 'Enquiries'],
  qa: ['ถาม-ตอบ', 'Q&A'],
  feedback: ['แนะนำ ติชม ร้องเรียน', 'Feedback'],
};
const FEEDBACK_TYPE = { suggestion: ['แนะนำ', 'Suggestion'], praise: ['ติชม', 'Praise'], complaint: ['ร้องเรียน', 'Complaint'] };

// Accounts that work in the back office: their own, larger email allowance (SCX_MAIL_MAX_PER_STAFF).
const STAFF_WORK = ['staff.requests', 'admin.users'];
// Notices that an account was locked, all accounts together, in an hour: someone locking many accounts at once
// cannot use up the hourly email of everyone else. Each lock is in the change history anyway.
const LOCK_NOTICES_PER_HOUR = 20;

const text = (t) => (t && (t.th || t.en)) || '';
const textEn = (t) => (t && (t.en || t.th)) || '';

const NOTICE_FEATURES = {
  statusChanged: 'requests', messageToStudent: 'requests', askedToSign: 'signatures', newMessage: 'messages', messageAnswer: 'messages', passkeyAdded: 'passkey',
};

function createMailNotices(options) {
  const notices = createNotices(options);
  const { features } = options;
  if (!features || typeof features.on !== 'function') return notices;
  for (const [name, feature] of Object.entries(NOTICE_FEATURES)) {
    const send = notices[name];
    notices[name] = (...args) => (features.on(feature) ? send(...args) : undefined);
  }
  return notices;
}

function createNotices({ mailer, settings, branding, access = createAccess() }) {
  const base = () => String((settings.get().site || {}).publicUrl || process.env.SCX_PUBLIC_URL || '').replace(/\/+$/, '');
  const app = (branding && branding.appName) || 'Scholaryx';
  const link = (p) => (base() ? `${base()}${p}` : '');
  const topicPair = (category) => {
    const list = ((settings.get().sitePages || {}).contact || {}).categories;
    const known = Array.isArray(list) ? list.find((c) => c && (c.th === category || c.en === category)) : null;
    return known ? [known.th || known.en, known.en || known.th] : [category, category];
  };
  const action = (path, th, en) => (link(path) ? { url: link(path), th, en } : null);

  // An email limit reached (once an hour each) goes into the change history, so the admin sees mail being held back.
  if (mailer && typeof mailer.onLimit === 'function' && settings && typeof settings.audit === 'function') {
    mailer.onLimit((e) => settings.audit({
      action: 'mail_limit_reached',
      name: e.limit === 'sender' ? `one ${e.staff ? 'staff member' : 'person'}: ${e.max} an hour` : `${e.pool === 'account' ? 'forgot password' : e.pool === 'security' ? 'security notices' : 'all emails'}: ${e.max} an hour`,
      ...(e.actor ? { by: e.actor, byName: e.actorName || '' } : {}),
    }));
  }

  /**
   * @param {object} letter  what renderMail takes (server/lib/mail-layout.js), less the branding
   * @param {object} [opts]  mailer.send's: { actor, actorName, staff } for mail a signed-in person caused, { pool: 'account' }
   */
  const send = (to, subject, letter, opts) => {
    if (!mailer || !mailer.enabled || !to) return;
    const lang = languages.isEnabled(letter.lang, settings) ? letter.lang : languages.defaultLang(settings);
    const { text: plain, html } = renderMail({ branding, siteUrl: base(), ...letter, lang });
    mailer.send({ to, subject: `[${app}] ${inLang(subject, lang)}`, text: plain, html }, opts);
  };
  const langOf = (person) => languages.forUser(person, settings);
  const by = (actor) => (actor && actor.id ? { actor: actor.id, actorName: actor.name || '', ...(STAFF_WORK.some((p) => access.can(actor, p)) ? { staff: true } : {}) } : {});
  const lockNotices = createRateLimiter({ max: LOCK_NOTICES_PER_HOUR, windowMinutes: 60 });
  const important = (person) => access.isWorkingAdmin(person) || [...P.PROTECTED].some((k) => access.scopesHeld(person, k).length > 0);
  const nameOf = (person) => (person && person.name ? { th: person.name, en: person.name } : null);
  const requestRows = (r) => [
    { th: 'คำร้อง', en: 'Request', value: { th: text(r.item && r.item.title) || r.reference, en: textEn(r.item && r.item.title) || r.reference } },
    { th: 'เลขที่คำร้อง', en: 'Reference', value: r.reference },
  ];

  return {
    enabled: () => Boolean(mailer && mailer.enabled),
    waiting: () => (mailer && typeof mailer.waiting === 'function' ? mailer.waiting() : 0),
    held: () => (mailer && typeof mailer.held === 'function' ? mailer.held() : 0),
    passwordResetReady: () => Boolean(mailer && mailer.enabled && base()),

    /** Staff (`actor`, counted against their own email allowance) changed the status of a student's request. */
    statusChanged(r, status, note, actor) {
      const words = STATUS[status];
      if (!words || !r.student) return;
      send(r.student.email, { th: `${r.reference}: ${words[0]}`, en: `${r.reference}: ${words[1]}` }, {
        lang: langOf(r.student),
        heading: { th: 'แจ้งผลการดำเนินการคำร้อง', en: 'An update on your request' },
        greeting: nameOf(r.student),
        body: {
          th: ['คำร้องของท่านได้รับการดำเนินการแล้ว โดยมีสถานะล่าสุดตามรายละเอียดด้านล่าง'],
          en: [`Your request ${textEn(r.item && r.item.title)} (${r.reference}) is now: ${words[1]}.`],
        },
        rows: [
          ...requestRows(r),
          { th: 'สถานะ', en: 'Status', value: { th: words[0], en: words[1] }, tone: words[2] },
          ...(note ? [{ th: 'หมายเหตุจากเจ้าหน้าที่', en: 'Note from staff', value: note }] : []),
        ],
        action: action('/status', 'ติดตามสถานะ', 'Track status'),
      }, by(actor));
    },

    letter(person, subject, { path, button, pool, priority, ...letter } = {}, actor = null) {
      if (!person || !person.email) return;
      const first = pool === 'security' && (priority === true || important(person));
      send(person.email, subject, { lang: langOf(person), greeting: nameOf(person), ...letter, action: path && button ? action(path, button.th, button.en) : null }, pool === 'security' ? { pool, ...(first ? { priority: true } : {}) } : by(actor));
    },

    /** Staff (`actor`) wrote to the student. The message itself is not copied into the email (it may be personal). */
    messageToStudent(r, actor) {
      if (!r.student) return;
      const fromName = (actor && actor.name) || '';
      send(r.student.email, { th: `${r.reference}: ข้อความใหม่จากเจ้าหน้าที่`, en: `${r.reference}: New message from staff` }, {
        lang: langOf(r.student),
        heading: { th: 'มีข้อความใหม่เกี่ยวกับคำร้องของท่าน', en: 'A new message about your request' },
        greeting: nameOf(r.student),
        body: {
          th: [`มีข้อความใหม่จาก${fromName || 'เจ้าหน้าที่'} เกี่ยวกับคำร้อง ${text(r.item && r.item.title)} (${r.reference}) กรุณาเข้าสู่ระบบเพื่ออ่านและตอบกลับ`],
          en: [`New message from ${fromName || 'staff'} about ${textEn(r.item && r.item.title)} (${r.reference}). Please sign in to read and reply.`],
        },
        rows: requestRows(r),
        action: action('/status', 'อ่านและตอบกลับ', 'Read and reply'),
      }, by(actor));
    },

    /** A teacher was asked to sign; `actor` is who asked (counted against their own email allowance). */
    askedToSign(teacher, r, actor) {
      if (!teacher) return;
      const who = (r.student && r.student.name) || '';
      send(teacher.email, { th: 'เอกสารรอลงนาม', en: 'A document to sign' }, {
        lang: langOf(teacher),
        heading: { th: 'มีเอกสารรอการลงนาม', en: 'A document is waiting for your signature' },
        greeting: nameOf(teacher),
        body: {
          th: [`${who} ขอให้ท่านพิจารณาและลงนามในคำร้อง ${text(r.item && r.item.title)} (${r.reference})`],
          en: [`${who} asked you to review and sign ${textEn(r.item && r.item.title)} (${r.reference}).`],
        },
        rows: [...requestRows(r), ...(who ? [{ th: 'ผู้ยื่นคำร้อง', en: 'Requested by', value: who }] : [])],
        action: action('/sign', 'ตรวจสอบและลงนาม', 'Review and sign'),
      }, by(actor));
    },

    /**
     * A visitor wrote from /contact, /qa or /feedback: a short notice to the university's contact address.
     * What they wrote is not copied into the email (it may be personal); it is read in the back office.
     */
    newMessage(to, m) {
      const words = MESSAGE_KIND[m.kind];
      if (!words) return;
      const topic = m.kind === 'feedback' ? FEEDBACK_TYPE[m.category] : m.category ? topicPair(m.category) : null;
      send(to, { th: `ข้อความใหม่: ${words[0]}`, en: `New message: ${words[1]}` }, {
        heading: { th: 'มีข้อความใหม่จากเว็บไซต์', en: 'A new message from the website' },
        body: {
          th: [`มีข้อความใหม่จากหน้า${words[0]}${topic ? ` (${topic[0]})` : ''}`],
          en: [`A new message arrived from the ${words[1]} page${topic ? ` (${topic[1]})` : ''}.`],
        },
        rows: [
          { th: 'ช่องทาง', en: 'Page', value: { th: words[0], en: words[1] } },
          ...(topic ? [{ th: 'หมวด', en: 'Topic', value: { th: topic[0], en: topic[1] } }] : []),
        ],
        action: action('/site#inbox', 'อ่านและตอบกลับ', 'Read and reply'),
        after: link('/site') ? null : { th: ['อ่านได้ที่หน้าจัดการเว็บไซต์ (/site)'], en: ['Read it in site management (/site).'] },
      });
    },

    /** Staff (`actor`) answered a message that left an e-mail address: the answer, under a fixed subject and greeting. */
    messageAnswer(m, answer, actor) {
      if (!m.email || !answer) return;
      const page = MESSAGE_KIND[m.kind] || MESSAGE_KIND.contact;
      send(m.email, { th: 'ตอบกลับข้อความของท่าน', en: 'Our reply to your message' }, {
        heading: { th: 'ตอบกลับข้อความของท่าน', en: 'Our reply to your message' },
        greeting: { th: 'ผู้ติดต่อ', en: 'visitor' },
        body: {
          th: [`ขอขอบคุณที่ส่งข้อความมาทางหน้า${page[0]} ขอตอบกลับดังนี้`],
          en: [`This is our reply to the message you sent from the ${page[1]} page.`],
        },
        quote: answer,
        after: {
          th: ['หากท่านไม่ได้ส่งข้อความถึงเรา ไม่ต้องดำเนินการใด ๆ'],
          en: ['If you did not send us a message, no action is needed.'],
        },
      }, by(actor));
    },

    /** "Forgot password": a one-time link, valid for `minutes`. Its own email allowance, which other mail cannot use up. */
    passwordReset(user, token, minutes) {
      const url = link(`/reset?token=${encodeURIComponent(token)}`);
      if (!url) return;
      send(user.email, { th: 'ตั้งรหัสผ่านใหม่', en: 'Reset your password' }, {
        lang: langOf(user),
        heading: { th: 'ตั้งรหัสผ่านใหม่', en: 'Reset your password' },
        greeting: nameOf(user),
        body: {
          th: [`มีคำขอตั้งรหัสผ่านใหม่สำหรับบัญชี ${user.studentId} กรุณากดปุ่มด้านล่างภายใน ${minutes} นาที (ลิงก์ใช้ได้ครั้งเดียว)`],
          en: [`A password reset was requested for account ${user.studentId}. Use the button within ${minutes} minutes (single use).`],
        },
        rows: [
          { th: 'บัญชี', en: 'Account', value: user.studentId },
          { th: 'ลิงก์ใช้ได้', en: 'Link valid for', value: { th: `${minutes} นาที`, en: `${minutes} minutes` } },
        ],
        action: { url, th: 'ตั้งรหัสผ่านใหม่', en: 'Set a new password' },
        after: {
          th: ['หากท่านไม่ได้ส่งคำขอนี้ ไม่ต้องดำเนินการใด ๆ รหัสผ่านเดิมยังใช้ได้'],
          en: ['If you did not request this, no action is needed. Your password stays the same.'],
        },
      }, { pool: 'account' });
    },

    invitation(user, token, days, actor) {
      const url = link(`/invite?token=${encodeURIComponent(token)}`);
      if (!url || !user) return;
      send(user.email, { th: `เชิญเข้าใช้งาน ${app}`, en: `Your ${app} account is ready` }, {
        lang: langOf(user),
        heading: { th: `เชิญเข้าใช้งาน ${app}`, en: `Your ${app} account is ready` },
        greeting: nameOf(user),
        body: {
          th: [`ผู้ดูแลระบบได้สร้างบัญชี ${user.studentId} ให้ท่านแล้ว กรุณากดปุ่มด้านล่างเพื่อตั้งรหัสผ่านภายใน ${days} วัน (ลิงก์ใช้ได้ครั้งเดียว) แล้วจึงเข้าสู่ระบบด้วยรหัสนักศึกษาหรืออีเมลนี้`],
          en: [`An administrator has made account ${user.studentId} for you. Use the button within ${days} days to set your password (single use), then sign in with your student number or this email address.`],
        },
        rows: [
          { th: 'บัญชี', en: 'Account', value: user.studentId },
          { th: 'อีเมล', en: 'Email', value: user.email },
          { th: 'ลิงก์ใช้ได้', en: 'Link valid for', value: { th: `${days} วัน`, en: `${days} days` } },
        ],
        action: { url, th: 'ตั้งรหัสผ่าน', en: 'Set your password' },
        after: {
          th: ['หากท่านไม่ได้คาดว่าจะได้รับอีเมลนี้ ไม่ต้องดำเนินการใด ๆ ลิงก์จะหมดอายุเอง'],
          en: ['If you did not expect this email, no action is needed. The link expires by itself.'],
        },
      }, by(actor));
    },

    /** Two-step sign-in was turned on, so the owner learns of it when someone else did it. */
    twoFactorOn(user) {
      if (!user) return;
      send(user.email, { th: 'เปิดใช้การยืนยันสองขั้นตอน', en: 'Two-step sign-in turned on' }, {
        lang: langOf(user),
        heading: { th: 'เปิดใช้การยืนยันสองขั้นตอน', en: 'Two-step sign-in was turned on' },
        greeting: nameOf(user),
        body: {
          th: [`บัญชี ${user.studentId} ได้เปิดใช้การยืนยันสองขั้นตอนด้วยแอปยืนยันตัวตน`],
          en: [`Two-step sign-in with an authenticator app was turned on for account ${user.studentId}.`],
        },
        rows: [{ th: 'บัญชี', en: 'Account', value: user.studentId }],
        action: action('/profile', 'ตรวจสอบบัญชี', 'Review account'),
        after: {
          th: ['หากท่านไม่ได้ดำเนินการนี้ กรุณาเปลี่ยนรหัสผ่านและแจ้งผู้ดูแลระบบโดยเร็ว'],
          en: ['If this was not you, change your password and tell an administrator at once.'],
        },
      });
    },

    /** Fingerprint/face sign-in (a passkey) was turned on for the account, so the owner learns of one they did not add. */
    passkeyAdded(user, passkey) {
      if (!user || !passkey) return;
      send(user.email, { th: 'เปิดใช้การเข้าสู่ระบบด้วยลายนิ้วมือหรือใบหน้า', en: 'Fingerprint or face sign-in turned on' }, {
        lang: langOf(user),
        heading: { th: 'เปิดใช้การเข้าสู่ระบบด้วยลายนิ้วมือหรือใบหน้า', en: 'Fingerprint or face sign-in was turned on' },
        greeting: nameOf(user),
        body: {
          th: [`บัญชี ${user.studentId} ได้เปิดใช้การเข้าสู่ระบบด้วยลายนิ้วมือหรือใบหน้าบนอุปกรณ์ใหม่ ตามรายละเอียดด้านล่าง`],
          en: [`Fingerprint or face sign-in was turned on for account ${user.studentId} on a new device.`],
        },
        rows: [
          { th: 'บัญชี', en: 'Account', value: user.studentId },
          { th: 'อุปกรณ์', en: 'Device', value: passkey.label || 'Passkey' },
        ],
        action: action('/profile', 'ตรวจสอบอุปกรณ์', 'Review devices'),
        after: {
          th: ['หากท่านไม่ได้ดำเนินการนี้ กรุณาลบอุปกรณ์นั้นในหน้าบัญชีของฉัน เปลี่ยนรหัสผ่าน และแจ้งผู้ดูแลระบบโดยเร็ว'],
          en: ['If this was not you, remove that device in My account, change your password and tell an administrator at once.'],
        },
      });
    },

    /**
     * Many wrong passwords for the account from many places: signing in with the password from a new place waits
     * `minutes` (server/api/auth.js). Sent for the first wait in a row only, never for a name that is not an account.
     */
    signInLocked(user, minutes) {
      if (!user || lockNotices.take('all')) return;
      send(user.email, { th: 'มีการกรอกรหัสผ่านผิดหลายครั้ง', en: 'Many wrong passwords for your account' }, {
        lang: langOf(user),
        heading: { th: 'มีการกรอกรหัสผ่านผิดหลายครั้ง', en: 'Many wrong passwords for your account' },
        greeting: nameOf(user),
        body: {
          th: [`มีผู้พยายามเข้าสู่ระบบบัญชี ${user.studentId} โดยกรอกรหัสผ่านผิดหลายครั้งติดต่อกัน ระบบจึงพักการเข้าสู่ระบบด้วยรหัสผ่านจากอุปกรณ์หรือเครือข่ายที่ไม่เคยใช้กับบัญชีนี้ไว้ชั่วคราว ท่านยังเข้าสู่ระบบได้ตามปกติจากที่ที่เคยใช้`],
          en: [`Someone tried to sign in to account ${user.studentId} with a wrong password many times in a row. Signing in with the password from places this account has not used is paused for a while; you can still sign in from where you did before.`],
        },
        rows: [
          { th: 'บัญชี', en: 'Account', value: user.studentId },
          { th: 'พักไว้', en: 'Paused for', value: { th: `${minutes} นาที`, en: `${minutes} minutes` }, tone: 'warn' },
        ],
        action: action('/profile', 'เปลี่ยนรหัสผ่าน', 'Change password'),
        after: {
          th: ['หากไม่ใช่ท่าน กรุณาเปลี่ยนรหัสผ่านเป็นรหัสที่คาดเดายากและไม่ซ้ำกับบริการอื่น หากเกิดขึ้นซ้ำ กรุณาแจ้งผู้ดูแลระบบ'],
          en: ['If this was not you, change your password to one that is hard to guess and used nowhere else, and tell an administrator if it keeps happening.'],
        },
      });
    },

    /**
     * The right password, then many wrong two-step codes: codes from the app wait `minutes` (server/lib/second-step.js).
     * Sent for the first wait since the count of wrong codes started over.
     */
    twoStepLocked(user, minutes) {
      if (!user || lockNotices.take('all')) return;
      send(user.email, { th: 'มีการกรอกรหัสยืนยันตัวตนผิดหลายครั้ง', en: 'Many wrong sign-in codes for your account' }, {
        lang: langOf(user),
        heading: { th: 'มีการกรอกรหัสยืนยันตัวตนผิดหลายครั้ง', en: 'Many wrong sign-in codes for your account' },
        greeting: nameOf(user),
        body: {
          th: [`มีผู้กรอกรหัสผ่านของบัญชี ${user.studentId} ถูกต้อง แต่กรอกรหัสยืนยันตัวตนสองขั้นตอนผิดหลายครั้ง ระบบจึงพักการใช้รหัสจากแอปยืนยันตัวตนไว้ชั่วคราว ระหว่างนี้รหัสสำรองยังใช้ได้`],
          en: [`Someone entered the right password for account ${user.studentId}, then a wrong two-step code many times. Codes from the authenticator app are paused for a while; backup codes still work.`],
        },
        rows: [
          { th: 'บัญชี', en: 'Account', value: user.studentId },
          { th: 'พักไว้', en: 'Paused for', value: { th: `${minutes} นาที`, en: `${minutes} minutes` }, tone: 'warn' },
        ],
        action: action('/profile', 'เปลี่ยนรหัสผ่าน', 'Change password'),
        after: {
          th: ['หากไม่ใช่ท่าน แสดงว่ามีผู้อื่นทราบรหัสผ่านของท่าน กรุณาเปลี่ยนรหัสผ่านทันทีและแจ้งผู้ดูแลระบบ'],
          en: ['If this was not you, someone else knows your password: change it at once and tell an administrator.'],
        },
      });
    },
  };
}

module.exports = { createMailNotices };
