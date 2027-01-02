'use strict';

/**
 * Two-step sign-in (authenticator app codes, RFC 6238) and one-time backup codes.
 *
 *   Required for the roles in config/app.json → security.twoFactor.requiredRoles (default: admin, staff, teacher),
 *   and for every account when auth.twoFactor.everyone is on.
 *   Until it is set up, such an account can only open the account page to set it up.
 *   Signing in with a password (or the university account, unless trustSso) then asks for a code.
 *   Signing in with fingerprint/face (passkey) already proves two things, so no code is asked.
 *
 * user.twoFactor = { enabled, secret (encrypted), pending (encrypted, during setup),
 *                    lastStep (the last code accepted, so no code works twice), backup: [hashes], enabledAt,
 *                    guard: { count, lastAt, lockedUntil } (wrong codes over days, server/lib/second-step.js) }
 * An admin reset also removes the person's passkeys (they sign in without a code).
 * Needs db.updateUser (account management methods).
 */

const { HttpError, str } = require('../lib/http');
const { publicUser } = require('../lib/auth');
const { createRateLimiter } = require('../lib/rate-limit');
const { createGuessLimiter } = require('../lib/attempts');
const { clientIp } = require('../lib/security');
const totp = require('../lib/totp');
const vault = require('../lib/vault');
const { codeCheckFor } = require('../lib/second-step');
const { demoPassOn, needsDemoPass } = require('../lib/demo-two-factor');
const { removeAllPasskeys } = require('./passkey');
const { createProof, hasBoth, proofNeeded } = require('../lib/proof');
const { assertCanManage } = require('../lib/admin-guard');
const { holdBefore } = require('../lib/protected-holds');
const selfGrant = require('../lib/records/self-grant');
const { RateLimited } = require('../lib/rate-limits');
const { limitKeyOf } = require('../lib/network');

const DEMO_PASSES = { max: 60, windowMinutes: 10 };
const IDENTITY_CHECKS = ['in_person', 'video_call', 'call_back'];

function register(route, ctx) {
  const { db, auth, settings, config, access, secondStep, mail = null, signIns = null } = ctx;
  const note = (req, user, outcome) => signIns && signIns.record(req, user, { method: 'two_step', ...outcome });
  const trustProxy = Boolean(config.app.server.trustProxy);
  const failures = createGuessLimiter(db, 'two-step', { max: 10, windowMinutes: 15 });
  const demoPasses = createRateLimiter({ max: DEMO_PASSES.max, windowMinutes: DEMO_PASSES.windowMinutes });
  const issuer = (config.branding && config.branding.appName) || 'Scholaryx';
  const audit = (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });

  const proof = createProof({ db, auth, mail, audit });
  const proveItIsYou = proof.prove;
  const passwordFirst = async (req, user, body) => {
    if (hasBoth(user)) await proof.checkPassword(req, user, body);
    if (user.twoFactor && user.twoFactor.enabled && !str(body.code, 64).trim()) throw proofNeeded('code');
  };
  const wrongCode = (req, user) => {
    audit(user, req, { action: 'two_factor_failed', name: user.studentId });
    return new HttpError(400, 'wrong_code');
  };

  const tellChange = (person, what, details) => {
    if (mail && typeof mail.signInChanged === 'function') mail.signInChanged(person, what, details);
  };

  const need = () => {
    if (typeof db.updateUser !== 'function') throw new HttpError(404, 'not_available');
  };

  // The code check (with its count of wrong codes over days) is shared with the passkey routes.
  const codeCheck = codeCheckFor(db);
  /** Checks a code; app codes paused for this account answer 429 two_factor_locked (a backup code still works). */
  async function useCode(user, req, code, then = null) {
    const r = await codeCheck.use(user, code, then);
    if (r.lockedFor) audit(user, req, { action: 'two_factor_locked', name: `${user.studentId}: ${Math.ceil(r.lockedFor / 60)} min` });
    if (r.firstWait && mail) mail.twoStepLocked(user, Math.ceil(r.lockedFor / 60));
    if (r.wait) {
      await failures.undo(user.id);
      const err = new HttpError(429, 'two_factor_locked');
      err.retryAfter = r.wait;
      throw err;
    }
    return r.used;
  }

  // ---------- Second step of signing in ----------

  route('POST', '/api/auth/2fa', async ({ req, res, body }) => {
    const userId = await secondStep.peek(req);
    const user = userId ? await db.findUserById(userId) : null;
    if (!user || user.active === false) throw new HttpError(401, !userId && demoPassOn(ctx) && (await secondStep.wrongDemo(req)) === 'wrong' ? 'wrong_code' : 'two_factor_expired');
    let used;
    try {
      if (await failures.take(user.id)) throw new HttpError(429, 'too_many_attempts');
      used = await useCode(user, req, str(body.code, 64));
    } catch (err) {
      await secondStep.fail(req, { counts: false });
      throw err;
    }
    if (!used) {
      const over = await secondStep.fail(req); // after 5 wrong codes, start again from the password
      audit(user, req, { action: 'two_factor_failed', name: user.studentId });
      note(req, user, { ok: false, reason: 'wrong_code', ended: over });
      throw new HttpError(401, over ? 'two_factor_expired' : 'wrong_code');
    }
    if ((await secondStep.finish(req, res)) === false) throw new HttpError(401, 'two_factor_expired');
    await failures.reset(user.id);
    await auth.startSession(res, user, req);
    note(req, user, { ok: true });
    if (used === 'backup') audit(user, req, { action: 'two_factor_backup_used', name: `${user.studentId}: ${(user.twoFactor.backup || []).length - 1} left` });
    return { user: publicUser(await db.findUserById(user.id)) };
  }, { feature: 'twoFactor', public: true });

  route('POST', '/api/auth/2fa/demo-pass', async ({ req, res }) => {
    if (!demoPassOn(ctx)) throw new HttpError(404, 'not_found');
    const wait = demoPasses.take(limitKeyOf(clientIp(req, trustProxy)) || 'unknown');
    if (wait) throw new RateLimited('too_many_attempts', wait);
    const userId = await secondStep.takeDemo(req, res);
    const user = userId ? await db.findUserById(userId) : null;
    if (!needsDemoPass(ctx, user)) throw new HttpError(401, 'two_factor_expired');
    await auth.startSession(res, user, req);
    note(req, user, { ok: true });
    return { user: publicUser(user), home: access.homePath(user) };
  }, { feature: 'twoFactor', public: true });

  // ---------- My two-step sign-in ----------

  route('GET', '/api/me/2fa', async ({ user }) => {
    need();
    const tf = user.twoFactor || {};
    return { enabled: Boolean(tf.enabled), required: access.twoFactorRequired(user), backupLeft: (tf.backup || []).length };
  }, { feature: 'twoFactor' });

  // Step 1: a new secret for the authenticator app (shown as a QR code and as text).
  route('POST', '/api/me/2fa/setup', async ({ req, user, body }) => {
    need();
    const before = user.twoFactor || null;
    if (before && before.enabled) throw new HttpError(409, 'already_on');
    await proveItIsYou(req, user, body);
    const algorithm = totp.newAlgorithm();
    const secret = totp.newSecret(algorithm);
    const saved = await db.updateUser(user.id, { twoFactor: { enabled: false, pending: vault.sealText('twoFactor', secret), ...(algorithm === 'SHA1' ? {} : { algorithm }) } }, { expect: { twoFactor: before } });
    if (saved === null) throw new HttpError(409, 'setup_first');
    return { secret, otpauth: totp.otpauthUrl({ secret, account: user.studentId, issuer, algorithm }) };
  }, { feature: 'twoFactor' });

  // Step 2: the first code from the app proves it was set up; backup codes are shown once.
  route('POST', '/api/me/2fa/enable', async ({ req, res, user, body }) => {
    need();
    const tf = user.twoFactor || {};
    if (tf.enabled) throw new HttpError(409, 'already_on');
    if (!tf.pending) throw new HttpError(409, 'setup_first');
    const secret = vault.openText('twoFactor', tf.pending);
    if (await failures.take(user.id)) throw new HttpError(429, 'too_many_attempts');
    const step = totp.verify(secret, str(body.code, 10), { algorithm: tf.algorithm });
    if (step === null) throw wrongCode(req, user);
    await failures.undo(user.id);
    const { codes, hashes } = await totp.newBackupCodes();
    const saved = await db.updateUser(user.id, {
      twoFactor: { enabled: true, secret: vault.sealText('twoFactor', secret), ...(tf.algorithm ? { algorithm: tf.algorithm } : {}), lastStep: step, backup: hashes, enabledAt: new Date().toISOString() },
    }, { expect: { twoFactor: tf } });
    if (saved === null) throw new HttpError(409, 'setup_first');
    // Other devices signed in before this must sign in again, now with the code.
    await auth.endAllSessions(user.id);
    await auth.startSession(res, user, req);
    audit(user, req, { action: 'two_factor_on', name: user.studentId });
    if (mail && typeof mail.twoFactorOn === 'function') mail.twoFactorOn(user);
    return { backupCodes: codes };
  }, { feature: 'twoFactor' });

  const endOthers = async (req, res, user) => {
    await auth.endAllSessions(user.id);
    await auth.startSession(res, user, req, { renew: true });
  };

  route('POST', '/api/me/2fa/backup-codes', async ({ req, res, user, body }) => {
    need();
    await passwordFirst(req, user, body);
    if (await failures.take(user.id)) throw new HttpError(429, 'too_many_attempts');
    let codes = [];
    const used = await useCode(user, req, str(body.code, 64), async (fresh) => {
      const made = await totp.newBackupCodes();
      const latest = await db.findUserById(user.id);
      if (!latest || !latest.twoFactor || latest.twoFactor.secret !== fresh.twoFactor.secret) throw new HttpError(403, 'sign_in_again');
      const saved = await db.updateUser(user.id, { twoFactor: { ...latest.twoFactor, backup: made.hashes } }, { expect: { twoFactor: latest.twoFactor } });
      if (saved === null) throw new HttpError(403, 'sign_in_again');
      codes = made.codes;
    });
    if (!used) throw wrongCode(req, user);
    await failures.undo(user.id);
    await endOthers(req, res, user);
    audit(user, req, { action: 'two_factor_new_backup', name: user.studentId });
    tellChange(user, 'backup_codes');
    return { backupCodes: codes };
  }, { feature: 'twoFactor' });

  route('POST', '/api/me/2fa/disable', async ({ req, res, user, body }) => {
    need();
    if (access.twoFactorRequired(user)) throw new HttpError(403, 'two_factor_required');
    await passwordFirst(req, user, body);
    if (await failures.take(user.id)) throw new HttpError(429, 'too_many_attempts');
    if (!(await useCode(user, req, str(body.code, 64), () => db.updateUser(user.id, { twoFactor: null })))) throw wrongCode(req, user);
    await failures.undo(user.id);
    await endOthers(req, res, user);
    audit(user, req, { action: 'two_factor_off', name: user.studentId });
    tellChange(user, 'two_step_off');
    return { ok: true };
  }, { feature: 'twoFactor' });

  // ---------- Admin: someone lost their phone ----------

  route('POST', '/api/admin/users/:id/2fa/reset', async ({ req, user, params, body }) => {
    need();
    access.require(user, 'admin.users');
    const target = await db.findUserById(params.id);
    if (!target) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, target);
    if (target.id === user.id) throw new HttpError(403, 'cannot_change_self');
    await proof.proveBoth(req, user, body);
    const seen = body && body.identityCheck;
    if (!IDENTITY_CHECKS.includes(seen)) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { identityCheck: seen ? 'invalid' : 'required' };
      throw err;
    }
    const stillManaged = async () => {
      const fresh = await db.findUserById(target.id);
      if (!fresh) throw new HttpError(404, 'not_found');
      assertCanManage(access, user, fresh);
    };
    await stillManaged();
    const held = await holdBefore(ctx, target, { reason: 'two_factor_reset', by: user });
    await selfGrant.serial(db, async () => {
      await access.reload(db);
      await stillManaged();
      await db.updateUser(target.id, { twoFactor: null });
    });
    if (!(held && held.told)) tellChange(target, 'two_step_reset', { byAdmin: true });
    // A passkey also signs in without a code, so whoever might hold the lost phone loses those too.
    let passkeys = 0;
    try {
      passkeys = await removeAllPasskeys(db, target.id);
    } finally {
      await auth.endAllSessions(target.id);
    }
    audit(user, req, { action: 'two_factor_reset', name: `${target.studentId}; identity checked: ${seen}${passkeys ? `; passkeys removed: ${passkeys}` : ''}` });
    return { ok: true };
  }, { feature: 'twoFactor' });
}

module.exports = { register, IDENTITY_CHECKS };
