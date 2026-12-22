'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { RateLimited } = require('../rate-limits');
const { createRateLimiter } = require('../rate-limit');
const { answerOf } = require('../turnstile');
const languages = require('../languages');
const siteMode = require('../site-mode');
const gate = require('./index');
const applicants = require('./applicants');

const FORM = 'apply';
const CODE = /^\d{6}$/;
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/;
const MAX_TRIES = 5;
const DUMMY = crypto.randomBytes(32).toString('hex');

const limitsByCtx = new WeakMap();
function limitsOf(ctx) {
  if (!limitsByCtx.has(ctx)) {
    limitsByCtx.set(ctx, {
      askIp: createRateLimiter({ max: 20, windowMinutes: 15 }),
      askEmail: createRateLimiter({ max: 3, windowMinutes: 15 }),
      askEmailDay: createRateLimiter({ max: 10, windowMinutes: 1440 }),
      signInIp: createRateLimiter({ max: 30, windowMinutes: 15 }),
      signInEmail: createRateLimiter({ max: 10, windowMinutes: 15 }),
    });
  }
  return limitsByCtx.get(ctx);
}

const take = (limiter, key, code) => {
  const wait = limiter.take(key);
  if (wait) throw new RateLimited(code, wait);
};

const emailIn = (body) => (typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 255) : '');
const codeHash = (x, applicantId, code) => x.emailHash(`code:${applicantId}:${code}`);
const sameHash = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function settingsOf(ctx) {
  return require('./apply').settingsOf(ctx);
}

function demoBlocked(ctx, email) {
  if (ctx.siteMode !== 'demo') return false;
  const domain = siteMode.demoEmailDomain();
  return !domain || !email.endsWith(`@${domain}`);
}

function sendCode(ctx, { email, lang, code, minutes, applicantId }) {
  if (!ctx.mail || typeof ctx.mail.letter !== 'function') return;
  ctx.mail.letter({ email, name: '', lang }, { th: 'รหัสเข้าสู่ระบบรับสมัคร', en: 'Your admissions sign-in code' }, {
    heading: { th: 'รหัสเข้าสู่ระบบรับสมัคร', en: 'Your sign-in code' },
    body: {
      th: [`ใช้รหัสนี้เพื่อเข้าสู่ระบบรับสมัคร รหัสใช้ได้ ${minutes} นาที และใช้ได้ครั้งเดียว หากท่านไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร`],
      en: [`Use this code to sign in to the admissions pages. It works for ${minutes} minutes, once. If you did not ask for it, you can ignore this email.`],
    },
    rows: [{ th: 'รหัส', en: 'Code', value: code }],
  }, { id: `apply:${applicantId}` });
}

async function requestCode(ctx, body, { ip }) {
  const x = gate.forCtx(ctx);
  const db = x.db();
  const src = body && typeof body === 'object' ? body : {};
  const limits = limitsOf(ctx);
  take(limits.askIp, ip, 'too_many_requests');
  const email = emailIn(src);
  if (!email || email.length > 254 || !EMAIL.test(email)) throw new HttpError(400, 'bad_email');
  const stamp = ctx.messages ? ctx.messages.tokenProblem(FORM, src._t) : '';
  if (stamp) throw new HttpError(400, stamp);
  if (typeof src.website === 'string' && src.website.trim() !== '') return { ok: true };
  if (ctx.turnstile && !(await ctx.turnstile.verify(answerOf(src), ip))) throw new HttpError(400, 'bot_check');
  if (demoBlocked(ctx, email)) return { ok: true };
  const hash = x.emailHash(email);
  if (limits.askEmail.take(hash) || limits.askEmailDay.take(hash)) return { ok: true };
  const lang = languages.isEnabled(src.lang, ctx.settings) ? src.lang : languages.defaultLang(ctx.settings);
  let applicant = await db.getApplicantByEmailHash(hash);
  if (!applicant) {
    try {
      applicant = await db.saveApplicant({ emailHash: hash, emailSealed: x.seal(email), sealed: '', lang });
    } catch (err) {
      if (!(err && err.code === 'SCX_CONFLICT')) throw err;
      applicant = await db.getApplicantByEmailHash(hash);
      if (!applicant) throw err;
    }
  }
  const minutes = settingsOf(ctx).codeMinutes;
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.saveApplyCode({ applicantId: applicant.id, codeHash: codeHash(x, applicant.id, code), expiresAt: new Date(Date.now() + minutes * 60e3).toISOString() });
  sendCode(ctx, { email, lang: applicant.lang || lang, code, minutes, applicantId: applicant.id });
  return { ok: true };
}

async function signIn(ctx, body, { ip, res, req = null }) {
  const x = gate.forCtx(ctx);
  const db = x.db();
  const src = body && typeof body === 'object' ? body : {};
  const limits = limitsOf(ctx);
  take(limits.signInIp, ip, 'too_many_requests');
  const email = emailIn(src);
  const given = typeof src.code === 'string' ? src.code.trim() : '';
  if (!email || !EMAIL.test(email) || !CODE.test(given)) throw new HttpError(400, 'code_wrong');
  const hash = x.emailHash(email);
  take(limits.signInEmail, hash, 'too_many_requests');
  const wrong = () => new HttpError(400, 'code_wrong');
  const applicant = await db.getApplicantByEmailHash(hash);
  const row = applicant ? await db.getApplyCode(applicant.id) : null;
  if (!row) {
    sameHash(codeHash(x, DUMMY, given), codeHash(x, DUMMY, '000000'));
    throw wrong();
  }
  const spent = await db.spendApplyCodeTry(row.id, { maxTries: MAX_TRIES });
  const match = sameHash(codeHash(x, applicant.id, given), row.codeHash);
  if (!spent) {
    if (row.tries >= MAX_TRIES || Date.parse(row.expiresAt) <= Date.now()) await db.deleteApplyCode(row.id).catch(() => null);
    throw wrong();
  }
  if (!match) {
    if (spent.tries >= MAX_TRIES) await db.deleteApplyCode(row.id).catch(() => null);
    throw wrong();
  }
  if (!(await db.deleteApplyCode(row.id))) throw wrong();
  let saved = applicant;
  for (let i = 0; i < 3; i += 1) {
    try {
      saved = await db.saveApplicant({ id: saved.id, lastSignInAt: new Date().toISOString() }, { expectedVersion: saved.version });
      break;
    } catch (err) {
      if (!(err && err.code === 'SCX_CONFLICT')) throw err;
      saved = await db.getApplicant(applicant.id);
      if (!saved) throw wrong();
    }
  }
  await applicants.startSession(ctx, res, applicant.id, Date.now(), req);
  await db.addAdmissionsAudit({ action: 'apply.signed_in', by: applicant.id, detail: {} });
  return { ok: true };
}

module.exports = { FORM, MAX_TRIES, requestCode, signIn, codeHash, limitsOf };
