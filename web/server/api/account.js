'use strict';

/**
 * The signed-in person's own account: change password.
 * Needs the current password (also when an admin has just set a temporary one).
 * After a change, every other session of this person is signed out, and "forgot password" links still out stop working.
 */

const { HttpError } = require('../lib/http');
const { hashPassword, verifyPassword, passwordProblem } = require('../lib/password');
const { namesOf } = require('../lib/site-words');
const { wasTemporary } = require('../lib/known-secrets');
const { createGuessLimiter } = require('../lib/attempts');
const { publicUser } = require('../lib/auth');
const { forgetResetLinks } = require('./reset');
const { createProof, hasBoth } = require('../lib/proof');

function register(route, { db, auth, settings, config, mail = null, demoGuard = null }) {
  const siteNames = namesOf({ config, settings });
  const shownSessions = async (req, user) => {
    const list = await auth.listSessions(req, user.id);
    return demoGuard && demoGuard.isProtected(user) ? list.filter((s) => s.current) : list;
  };
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const proveItIsYou = proof.proveBoth;
  const wrongTries = createGuessLimiter(db, 'password-change', { max: 5, windowMinutes: 15 });

  route('POST', '/api/me/password', async ({ req, res, user, body }) => {
    if (typeof db.updateUser !== 'function') throw new HttpError(404, 'not_available');
    if (!user.passwordHash) throw new HttpError(409, 'no_password'); // signs in with the university account only
    if (await wrongTries.take(user.id)) throw new HttpError(429, 'too_many_attempts');

    const current = typeof body.current === 'string' ? body.current : '';
    const next = typeof body.next === 'string' ? body.next : '';
    if (!(await verifyPassword(current, user.passwordHash))) {
      settings.audit({ action: 'password_proof_failed', name: user.studentId, by: user.id, byName: user.name });
      throw new HttpError(400, 'wrong_password');
    }
    await wrongTries.reset(user.id);
    const problem = passwordProblem(next, user, siteNames()) || (next === current || (await wasTemporary(settings, user.id, next)) ? 'same_as_before' : null);
    if (problem) {
      const err = new HttpError(400, 'weak_password');
      err.detail = problem;
      throw err;
    }
    if (hasBoth(user)) await proof.checkCode(req, user, body);
    const updated = await db.updateUser(user.id, { passwordHash: await hashPassword(next), mustChangePassword: false });
    await auth.endAllSessions(user.id);
    await forgetResetLinks(settings, user.id);
    await auth.startSession(res, updated, req);
    settings.audit({ action: 'password_changed', name: user.studentId, by: user.id, byName: user.name });
    if (mail && typeof mail.passwordChanged === 'function' && !user.mustChangePassword) mail.passwordChanged(user);
    return { user: publicUser(updated) };
  }, { feature: 'accounts' });

  // "Sign out on all other devices": ends every session, then starts a fresh one for this browser.
  route('POST', '/api/me/sessions/end-others', async ({ req, res, user, body }) => {
    await proveItIsYou(req, user, body);
    await auth.endAllSessions(user.id);
    await auth.startSession(res, user, req, { renew: true });
    settings.audit({ action: 'signed_out_everywhere', name: user.studentId, by: user.id, byName: user.name });
    return { ok: true };
  }, { feature: 'accounts' });

  // The devices where this person is signed in (a short label, when they started, last used).
  route('GET', '/api/me/sessions', async ({ req, user }) => ({ sessions: await shownSessions(req, user) }), { feature: 'accounts' });

  // Sign out one of them (for example a library computer). This device: use the sign-out button.
  route('POST', '/api/me/sessions/:id/end', async ({ req, user, params, body }) => {
    const mine = (await auth.listSessions(req, user.id)).find((s) => s.id === params.id);
    if (!mine) throw new HttpError(404, 'not_found');
    if (mine.current) throw new HttpError(409, 'current_session');
    await proveItIsYou(req, user, body);
    await auth.endSessionById(user.id, params.id);
    settings.audit({ action: 'signed_out_device', name: `${user.studentId}: ${mine.device || '-'}`, by: user.id, byName: user.name });
    return { sessions: await shownSessions(req, user) };
  }, { feature: 'accounts' });
}

module.exports = { register };
