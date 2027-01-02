'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { RateLimited } = require('../rate-limits');
const { createGuessLimiter, takeAllGuesses } = require('../attempts');
const { limitKeyOf } = require('../network');
const { afterAnswer } = require('../after-answer');
const { answerOf } = require('../turnstile');
const languages = require('../languages');
const siteMode = require('../site-mode');
const gate = require('./index');
const applicants = require('./applicants');

const FORM = 'apply';
const CODE = /^\d{6}$/;
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/;
const MAX_TRIES = 5;
const MAX_CODE_TRIES = 15;
const DUMMY = crypto.randomBytes(32).toString('hex');

const limitsByCtx = new WeakMap();
function limitsOf(ctx) {
  if (!limitsByCtx.has(ctx)) {
    const limiter = (name, max, windowMinutes) => createGuessLimiter(ctx.db, `apply-${name}`, { max, windowMinutes });
    limitsByCtx.set(ctx, {
      askIp: limiter('ask-ip', 20, 15),
      askPair: limiter('ask-pair', 3, 15),
      askPairDay: limiter('ask-pair-day', 6, 1440),
      askEmail: limiter('ask-email', 8, 15),
      askEmailDay: limiter('ask-email-day', 15, 1440),
      signInIp: limiter('sign-in-ip', 30, 15),
      signInPair: limiter('sign-in-pair', 10, 15),
      signInEmail: limiter('sign-in-email', 30, 15),
      codePair: limiter('code-pair', MAX_TRIES, 60),
    });
  }
  return limitsByCtx.get(ctx);
}

const take = async (limiter, key, code) => {
  const wait = await limiter.take(key);
  if (wait) throw new RateLimited(code, wait);
};

const pairOf = (ip, key) => `${limitKeyOf(ip)}|${key}`;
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

async function makeCode(ctx, x, db, { email, hash, lang }) {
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
}

async function requestCode(ctx, body, { ip, res = null }) {
  const x = gate.forCtx(ctx);
  const db = x.db();
  const src = body && typeof body === 'object' ? body : {};
  const limits = limitsOf(ctx);
  await take(limits.askIp, ip, 'too_many_requests');
  const email = emailIn(src);
  if (!email || email.length > 254 || !EMAIL.test(email)) throw new HttpError(400, 'bad_email');
  const stamp = ctx.messages ? ctx.messages.tokenProblem(FORM, src._t) : '';
  if (stamp) throw new HttpError(400, stamp);
  if (typeof src.website === 'string' && src.website.trim() !== '') return { ok: true };
  if (ctx.turnstile && !(await ctx.turnstile.verify(answerOf(src), ip))) throw new HttpError(400, 'bot_check');
  if (demoBlocked(ctx, email)) return { ok: true };
  const hash = x.emailHash(email);
  const pair = pairOf(ip, hash);
  if (await takeAllGuesses([[limits.askPair, pair], [limits.askPairDay, pair], [limits.askEmail, hash], [limits.askEmailDay, hash]])) return { ok: true };
  const lang = languages.isEnabled(src.lang, ctx.settings) ? src.lang : languages.defaultLang(ctx.settings);
  await afterAnswer(res, () => makeCode(ctx, x, db, { email, hash, lang }), '[apply] a sign-in code could not be sent');
  return { ok: true };
}

async function signIn(ctx, body, { ip, res, req = null }) {
  const x = gate.forCtx(ctx);
  const db = x.db();
  const src = body && typeof body === 'object' ? body : {};
  const limits = limitsOf(ctx);
  await take(limits.signInIp, ip, 'too_many_requests');
  const email = emailIn(src);
  const given = typeof src.code === 'string' ? src.code.trim() : '';
  if (!email || !EMAIL.test(email) || !CODE.test(given)) throw new HttpError(400, 'code_wrong');
  if (ctx.turnstile && !(await ctx.turnstile.verify(answerOf(src), ip))) throw new HttpError(400, 'bot_check');
  const hash = x.emailHash(email);
  const pair = pairOf(ip, hash);
  const wait = await takeAllGuesses([[limits.signInPair, pair], [limits.signInEmail, hash]]);
  if (wait) throw new RateLimited('too_many_requests', wait);
  let counts = false;
  const note = (what) => console.log(`[apply] sign-in by code ${what}: applicant ${hash.slice(0, 10)}${ctx.siteMode === 'demo' ? '' : ` from ${ip}`}`);
  try {
    const entered = await useCode(ctx, x, db, { hash, given, ip, res, req });
    note('let in');
    return entered;
  } catch (err) {
    counts = Boolean(err && err.code === 'code_wrong');
    if (counts) note('refused');
    throw err;
  } finally {
    if (!counts) {
      await limits.signInPair.undo(pair);
      await limits.signInEmail.undo(hash);
    }
  }
}

async function useCode(ctx, x, db, { hash, given, ip, res, req }) {
  const wrong = () => new HttpError(400, 'code_wrong');
  const applicant = await db.getApplicantByEmailHash(hash);
  const row = applicant ? await db.getApplyCode(applicant.id) : null;
  if (!row) {
    sameHash(codeHash(x, DUMMY, given), codeHash(x, DUMMY, '000000'));
    throw wrong();
  }
  const refused = await limitsOf(ctx).codePair.take(pairOf(ip, row.id));
  const spent = refused ? null : await db.spendApplyCodeTry(row.id, { maxTries: MAX_CODE_TRIES });
  const match = sameHash(codeHash(x, applicant.id, given), row.codeHash);
  if (!spent) {
    if (row.tries >= MAX_CODE_TRIES || Date.parse(row.expiresAt) <= Date.now()) await db.deleteApplyCode(row.id).catch(() => null);
    throw wrong();
  }
  if (!match) {
    if (spent.tries >= MAX_CODE_TRIES) await db.deleteApplyCode(row.id).catch(() => null);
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

module.exports = { FORM, MAX_TRIES, MAX_CODE_TRIES, requestCode, signIn, codeHash, limitsOf };
