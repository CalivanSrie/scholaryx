'use strict';

/**
 * "Forgot password" by email (only when email and the site address are set up).
 *   POST /api/auth/forgot { identifier }  → always { ok: true }: the answer never tells whether an account exists
 *   POST /api/auth/reset  { token, password } → sets the new password, signs the account out everywhere
 * The link holds a random token; only its SHA-256 is kept (private folder), for 30 minutes, usable once.
 * Accounts that sign in with the university account only (no password) get no link.
 * Limits: 3 emails an hour per account, and security.rateLimits.passwordResets per address (any account,
 * existing or not), so one address cannot have links sent to every account.
 * Any password change (here, "change my password", an admin reset) ends every link still out for that
 * person (forgetResetLinks). Passkeys are kept: the owner may still be the one holding them.
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { HttpError, str } = require('../lib/http');
const { hashPassword, passwordProblem } = require('../lib/password');
const { createRateLimiter } = require('../lib/rate-limit');
const { createPrivateStore } = require('../lib/private-store');
const { clientIp } = require('../lib/security');
const { answerOf } = require('../lib/turnstile');
const { serial } = require('../lib/records/self-grant');

const MINUTES = 30;
const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url');

// One store per private folder, shared with the routes that change passwords elsewhere.
const stores = new Map();
function resetLinks(settings) {
  const file = path.join(settings.privateDir, 'password-resets.json');
  if (!stores.has(file)) stores.set(file, createPrivateStore(file, { saveDelayMs: 200 }));
  return stores.get(file);
}

/** The person's password changed: links sent before stop working. */
function forgetResetLinks(settings, userId) {
  if (!settings || !settings.privateDir) return;
  resetLinks(settings).prune((v) => v && v.userId !== userId);
}

function linkOpens(entry, user) {
  if (!user || user.active === false) return false;
  return !user.ssoSubject || (entry.kind !== 'invite' && Boolean(user.passwordHash));
}

function register(route, { db, auth, settings, mail, config, rateLimits, turnstile = null, protectedHolds = null }) {
  const trustProxy = Boolean(config && config.app.server && config.app.server.trustProxy);
  const tokens = resetLinks(settings);
  const perAccount = createRateLimiter({ max: 3, windowMinutes: 60 });
  const ready = () => Boolean(mail && mail.passwordResetReady()) && typeof db.updateUser === 'function';

  route('POST', '/api/auth/forgot', async ({ req, body }) => {
    if (!ready()) throw new HttpError(404, 'not_available');
    const identifier = str(body.identifier, 200).toLowerCase();
    if (!identifier) throw new HttpError(400, 'missing_fields');
    // Counted before looking the account up, so the answer over the limit is the same for any account.
    rateLimits.take('passwordResets', clientIp(req, trustProxy));
    if (turnstile && !(await turnstile.verify(answerOf(body), clientIp(req, trustProxy)))) throw new HttpError(400, 'bot_check');
    tokens.prune((v) => v && v.expires > Date.now());
    const user = await db.findUserByLogin(identifier);
    // Same answer either way, and at most three emails an hour for one account.
    if (user && user.active !== false && user.passwordHash && user.email && !perAccount.isBlocked(user.id)) {
      perAccount.hit(user.id);
      const token = crypto.randomBytes(32).toString('base64url');
      tokens.set(hashOf(token), { userId: user.id, expires: Date.now() + MINUTES * 60 * 1000 });
      mail.passwordReset(user, token, MINUTES);
      settings.audit({ action: 'password_reset_requested', name: user.studentId, by: user.id, byName: user.name });
    }
    return { ok: true };
  }, { feature: 'signin', public: true });

  route('POST', '/api/auth/reset', async ({ body }) => {
    if (!ready()) throw new HttpError(404, 'not_available');
    const key = hashOf(str(body.token, 100));
    const entry = tokens.get(key);
    // Taken out before anything waits, so the same link sent twice at the same moment works only once.
    tokens.delete(key);
    if (!entry || entry.expires < Date.now()) throw new HttpError(400, 'reset_link_expired');
    const user = await db.findUserById(entry.userId);
    if (!linkOpens(entry, user)) throw new HttpError(400, 'reset_link_expired');
    const subject = user.ssoSubject || '';
    const next = typeof body.password === 'string' ? body.password : '';
    const problem = passwordProblem(next, user);
    if (problem) {
      tokens.set(key, entry); // a weak password: the person may try again with the same link
      const err = new HttpError(400, 'weak_password');
      err.detail = problem;
      throw err;
    }
    // This link and every other one sent to this person (asked for more than once) stop working.
    forgetResetLinks(settings, user.id);
    const invited = entry.kind === 'invite';
    const passwordHash = await hashPassword(next);
    await serial(db, async () => {
      const fresh = await db.findUserById(user.id);
      if (!linkOpens(entry, fresh) || (fresh.ssoSubject || '') !== subject) throw new HttpError(400, 'reset_link_expired');
      if (protectedHolds && (invited || protectedHolds.heldUntil(fresh))) await protectedHolds.hold(user.id, { reason: invited ? 'invite_used' : 'reset_link_used', by: null, before: fresh });
      await db.updateUser(user.id, { passwordHash, mustChangePassword: false });
    });
    await auth.endAllSessions(user.id);
    settings.audit({ action: invited ? 'invite_accepted' : 'password_reset', name: user.studentId, by: user.id, byName: user.name });
    return { ok: true };
  }, { feature: 'signin', public: true });
}

module.exports = { register, forgetResetLinks, resetLinks, hashOf };
