'use strict';

/**
 * "Forgot password" by email (only when email and the site address are set up).
 *   POST /api/auth/forgot { identifier }  → always { ok: true }: the answer never tells whether an account exists
 *   POST /api/auth/reset  { token, password } → sets the new password, signs the account out everywhere
 * The link holds a random token; only its SHA-256 is kept (private folder), for 30 minutes, usable once.
 * Accounts that sign in with the university account only (no password) get no link.
 * Limits: 3 emails an hour per account from one address and 6 from all of them, and security.rateLimits.passwordResets per address (any account,
 * existing or not), so one address cannot have links sent to every account.
 * Any password change (here, "change my password", an admin reset) ends every link still out for that
 * person (forgetResetLinks). Passkeys are kept: the owner may still be the one holding them.
 */

const crypto = require('node:crypto');
const { HttpError, str } = require('../lib/http');
const { hashPassword, passwordProblem } = require('../lib/password');
const { namesOf } = require('../lib/site-words');
const { wasTemporary } = require('../lib/known-secrets');
const { createRateLimiter, takeAll } = require('../lib/rate-limit');
const { hashOf, passwordMark, resetLinks, saveLink, takeLink, endLinks, forgetResetLinks } = require('../lib/reset-links');
const { clientIp } = require('../lib/security');
const { limitKeyOf } = require('../lib/network');
const { answerOf } = require('../lib/turnstile');
const { serial } = require('../lib/records/self-grant');
const { afterAnswer } = require('../lib/after-answer');

const MINUTES = 30;

function linkOpens(entry, user) {
  if (!user || user.active === false) return false;
  if (entry.password && entry.password !== passwordMark(user)) return false;
  return !user.ssoSubject || (entry.kind !== 'invite' && Boolean(user.passwordHash));
}

function register(route, { db, auth, settings, mail, config, rateLimits, turnstile = null, protectedHolds = null }) {
  const siteNames = namesOf({ config, settings });
  const trustProxy = Boolean(config && config.app.server && config.app.server.trustProxy);
  const perPair = createRateLimiter({ max: 3, windowMinutes: 60 });
  const perAccount = createRateLimiter({ max: 6, windowMinutes: 60 });
  const ready = () => Boolean(mail && mail.passwordResetReady()) && typeof db.updateUser === 'function';

  async function sendLink(identifier, ip) {
    const user = await db.findUserByLogin(identifier);
    if (!user || user.active === false || !user.passwordHash || !user.email) return;
    if (takeAll([[perPair, `${limitKeyOf(ip)}|${user.id}`], [perAccount, user.id]])) return;
    const token = crypto.randomBytes(32).toString('base64url');
    await saveLink(settings, token, { userId: user.id, password: passwordMark(user), expires: Date.now() + MINUTES * 60 * 1000 });
    mail.passwordReset(user, token, MINUTES);
    settings.audit({ action: 'password_reset_requested', name: user.studentId, by: user.id, byName: user.name });
  }

  route('POST', '/api/auth/forgot', async ({ req, res, body }) => {
    if (!ready()) throw new HttpError(404, 'not_available');
    const identifier = str(body.identifier, 200).toLowerCase();
    if (!identifier) throw new HttpError(400, 'missing_fields');
    // Counted before looking the account up, so the answer over the limit is the same for any account.
    const ip = clientIp(req, trustProxy);
    rateLimits.take('passwordResets', ip);
    if (turnstile && !(await turnstile.verify(answerOf(body), ip))) throw new HttpError(400, 'bot_check');
    await afterAnswer(res, () => sendLink(identifier, ip), '[reset] a reset link could not be sent');
    return { ok: true };
  }, { feature: 'signin', public: true });

  route('POST', '/api/auth/reset', async ({ body }) => {
    if (!ready()) throw new HttpError(404, 'not_available');
    const link = await takeLink(settings, str(body.token, 100));
    if (!link) throw new HttpError(400, 'reset_link_expired');
    const { entry } = link;
    try {
      const user = await db.findUserById(entry.userId);
      if (link.ended() || !linkOpens(entry, user)) throw new HttpError(400, 'reset_link_expired');
      const next = typeof body.password === 'string' ? body.password : '';
      const problem = passwordProblem(next, user, siteNames()) || ((await wasTemporary(settings, user.id, next)) ? 'same_as_before' : null);
      if (problem) {
        await link.putBack();
        const err = new HttpError(400, 'weak_password');
        err.detail = problem;
        throw err;
      }
      // This link and every other one sent to this person (asked for more than once) stop working.
      await forgetResetLinks(settings, user.id, link);
      const invited = entry.kind === 'invite';
      const passwordHash = await hashPassword(next);
      const stillOpens = (fresh) => !link.ended() && linkOpens(entry, fresh)
        && ['ssoSubject', 'email', 'passwordHash'].every((k) => (fresh[k] || '') === (user[k] || ''));
      await serial(db, async () => {
        const fresh = await db.findUserById(user.id);
        if (!stillOpens(fresh)) throw new HttpError(400, 'reset_link_expired');
        if (protectedHolds && (invited || protectedHolds.heldUntil(fresh))) {
          await protectedHolds.hold(user.id, { reason: invited ? 'invite_used' : 'reset_link_used', by: null, before: fresh });
          if (!stillOpens(await db.findUserById(user.id))) throw new HttpError(400, 'reset_link_expired');
        }
        if (!(await link.finish())) throw new HttpError(400, 'reset_link_expired');
        const saved = await db.updateUser(user.id, { passwordHash, mustChangePassword: false }, { expect: { passwordHash: user.passwordHash || '' } });
        if (saved === null) throw new HttpError(400, 'reset_link_expired');
      });
      await auth.endAllSessions(user.id);
      settings.audit({ action: invited ? 'invite_accepted' : 'password_reset', name: user.studentId, by: user.id, byName: user.name });
      if (!invited && mail && typeof mail.passwordChanged === 'function') mail.passwordChanged(user);
      return { ok: true };
    } finally {
      link.release();
    }
  }, { feature: 'signin', public: true });
}

module.exports = { register, forgetResetLinks, endLinks, resetLinks, hashOf };
