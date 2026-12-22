'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { createRateLimiter } = require('./rate-limit');
const { RateLimited } = require('./rate-limits');
const { resetLinks, forgetResetLinks, hashOf } = require('../api/reset');
const { noteSecret } = require('./known-secrets');

const DAYS = 7;
const PER_ACCOUNT_PER_HOUR = 3;
const PER_ADMIN_PER_HOUR = 100;

const instances = new WeakMap();

function createInvites({ db, settings, mail }, { now = Date.now } = {}) {
  const perAccount = createRateLimiter({ max: PER_ACCOUNT_PER_HOUR, windowMinutes: 60 });
  const perAdmin = createRateLimiter({ max: PER_ADMIN_PER_HOUR, windowMinutes: 60 });

  const ready = () => Boolean(mail && typeof mail.passwordResetReady === 'function' && mail.passwordResetReady()
    && typeof mail.invitation === 'function' && settings && settings.privateDir && typeof db.updateUser === 'function');

  function assertCanSend(by) {
    if (!ready()) throw new HttpError(404, 'not_available');
    if (perAdmin.isBlocked(by.id)) throw new RateLimited('too_many_invites', 3600);
  }

  function assertCanReceive(target) {
    if (target.passwordHash) throw new HttpError(409, 'already_has_password');
    if (target.ssoSubject) throw new HttpError(409, 'uses_university_account');
    if (target.active === false) throw new HttpError(409, 'account_off');
  }

  async function send(target, by, { again = false, before = null } = {}) {
    assertCanSend(by);
    assertCanReceive(target);
    const wait = perAccount.take(target.id);
    if (wait) throw new RateLimited('too_many_invites', wait);
    perAdmin.hit(by.id);
    if (before) await before();
    forgetResetLinks(settings, target.id);
    const token = crypto.randomBytes(32).toString('base64url');
    resetLinks(settings).set(hashOf(token), { userId: target.id, kind: 'invite', by: String(by.id), expires: now() + DAYS * 24 * 60 * 60 * 1000 });
    noteSecret(settings, target.id, by);
    const invitedAt = new Date(now()).toISOString();
    const updated = (await db.updateUser(target.id, { invitedAt })) || { ...target, invitedAt };
    mail.invitation(updated, token, DAYS, by);
    settings.audit({ action: again ? 'user_reinvited' : 'user_invited', name: `${target.studentId} → ${target.email}`, by: by.id, byName: by.name });
    return updated;
  }

  return { ready, assertCanSend, assertCanReceive, send, DAYS };
}

function invitesFor({ db, settings, mail }) {
  if (!settings || typeof settings !== 'object') return createInvites({ db, settings, mail });
  if (!instances.has(settings)) instances.set(settings, createInvites({ db, settings, mail }));
  return instances.get(settings);
}

module.exports = { createInvites, invitesFor, DAYS };
