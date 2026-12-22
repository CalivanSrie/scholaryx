'use strict';

const crypto = require('node:crypto');
const { createRateLimiter } = require('../rate-limit');
const { RateLimited } = require('../rate-limits');

const HOURS = 48;
const MAILS_PER_HOUR = 5;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hashOf = (token) => crypto.createHash('sha256').update(token).digest('base64url');

function createEmailConfirm({ mail = null, demoGuard = null, now = Date.now } = {}) {
  const sends = createRateLimiter({ max: MAILS_PER_HOUR, windowMinutes: 60 });

  const ready = () => !demoGuard && Boolean(mail) && typeof mail.letter === 'function'
    && typeof mail.passwordResetReady === 'function' && Boolean(mail.passwordResetReady());

  function issue(user) {
    const wait = sends.take(user.id);
    if (wait) throw new RateLimited('record_mail_limit', wait);
    const token = crypto.randomBytes(32).toString('base64url');
    return { token, sealed: { hash: hashOf(token), expires: now() + HOURS * 3600e3 } };
  }

  const expired = (sealed) => !sealed || !(Number(sealed.expires) > now());

  function matches(sealed, token) {
    if (!sealed || typeof token !== 'string' || !TOKEN.test(token)) return false;
    const want = Buffer.from(String(sealed.hash || ''));
    const got = Buffer.from(hashOf(token));
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  function send(user, change, email, token) {
    mail.letter({ id: user.id, lang: user.lang, email }, { th: 'ยืนยันอีเมลส่วนตัว', en: 'Confirm your personal email' }, {
      greeting: null,
      heading: { th: 'ยืนยันอีเมลส่วนตัวสำหรับระเบียนประวัตินักศึกษา', en: 'Confirm the personal email for a student record' },
      body: {
        th: [`กรุณาเข้าสู่ระบบและยืนยันภายใน ${HOURS} ชั่วโมง จากนั้นคำขอจึงจะส่งให้งานทะเบียนอนุมัติ หากท่านไม่ได้เป็นผู้ขอ ไม่ต้องดำเนินการใด`],
        en: [`Please sign in and confirm within ${HOURS} hours; only then does the request go to the registrar for approval. If you did not ask for this, you need not do anything.`],
      },
      path: `/record?change=${encodeURIComponent(change.id)}&confirm=${token}`,
      button: { th: 'ยืนยันอีเมล', en: 'Confirm the email' },
    }, user);
  }

  return { ready, issue, expired, matches, send };
}

module.exports = { createEmailConfirm, HOURS };
