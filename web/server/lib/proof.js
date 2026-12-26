'use strict';

const crypto = require('node:crypto');
const { HttpError, str } = require('./http');
const { verifyPassword } = require('./password');
const { codeCheckFor } = require('./second-step');
const { createRateLimiter } = require('./rate-limit');
const { createGuessLimiter } = require('./attempts');
const { stepsShared, hashOf } = require('./signin-steps');

const FRESH_SIGN_IN_MS = 10 * 60 * 1000;
const PROOFS = { max: 5, windowMinutes: 15 };
const wrongProofsHere = createRateLimiter(PROOFS);

const TOKEN_HEADER = 'x-scholaryx-proof-token';
const TOKEN_MS = 2 * 60 * 1000;
const TOKENS_PER_USER = 5;
const MAX_HOLDERS = 10000;
const KIND = 'proof';
const purposes = new Map();
const tokens = new Map();
const proofSets = new WeakMap();
const proofAccess = new WeakMap();

function useProofSet(db, name) {
  if (db && typeof db === 'object') proofSets.set(db, String(name));
}

function useProofAccess(db, access) {
  if (db && typeof db === 'object' && access && typeof access.permissions === 'function') proofAccess.set(db, access);
}

const heldOf = (acc, u) => (typeof acc.heldPermissions === 'function' && typeof acc.scopesHeld === 'function'
  ? acc.heldPermissions(u).flatMap((k) => acc.scopesHeld(u, k).map((s) => `${k}|${s}`))
  : []);
const treeOf = (acc) => (typeof acc.tree === 'function' ? digest(JSON.stringify(acc.tree().list.map((u) => [u.id, u.parentId || null, u.active !== false]))).toString('base64') : '');
const placeOf = (u) => JSON.stringify([u.role || '', u.orgUnitId || null, (Array.isArray(u.roles) ? u.roles : []).map((a) => [a && a.roleId, a && a.scopeUnitId !== undefined ? a.scopeUnitId : null])]);

function registerProofPurpose(name, { permission = '', feature = '' } = {}) {
  purposes.set(name, { permission, feature });
}

const proofPurpose = (name) => (typeof name === 'string' && purposes.get(name)) || null;
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

function liveTokens(userId, now = Date.now()) {
  const list = (tokens.get(userId) || []).filter((t) => t.expires > now);
  if (list.length) tokens.set(userId, list);
  else tokens.delete(userId);
  return list;
}

function sweepTokens(now = Date.now()) {
  for (const userId of [...tokens.keys()]) liveTokens(userId, now);
  while (tokens.size >= MAX_HOLDERS) tokens.delete(tokens.keys().next().value);
}

function proofNeeded(how) {
  const err = new HttpError(403, 'proof_needed');
  err.detail = how;
  return err;
}

/** How a person proves it is them before a sensitive change: 'password' | 'code' | 'signin'. */
function confirmWith(user) {
  if (user.passwordHash) return 'password';
  if (user.twoFactor && user.twoFactor.enabled) return 'code';
  return 'signin';
}

/** The proof a stolen session alone cannot give: the password, a two-step code, or a sign-in under 10 minutes old. */
function createProof({ db, auth, mail = null, audit, access = null }) {
  const countKey = (user) => `${(db && typeof db === 'object' && proofSets.get(db)) || 'real'}|${user.id}`;
  const wrongProofs = createGuessLimiter(db, 'proof', { ...PROOFS, memory: wrongProofsHere });
  const accessNow = () => {
    const acc = access || (db && typeof db === 'object' ? proofAccess.get(db) : null);
    return acc && typeof acc.permissions === 'function' ? acc : null;
  };

  function snapshotOf(user) {
    const acc = accessNow();
    return {
      id: user.id,
      password: hashOf(user.passwordHash || ''),
      place: placeOf(user),
      rights: acc ? acc.permissions(user) : null,
      held: acc ? heldOf(acc, user) : null,
      tree: acc ? treeOf(acc) : null,
    };
  }

  async function stillTheSame(before) {
    if (!db || typeof db.findUserById !== 'function') return;
    const fresh = await db.findUserById(before.id);
    if (!fresh || fresh.active === false || hashOf(fresh.passwordHash || '') !== before.password || placeOf(fresh) !== before.place) throw new HttpError(403, 'sign_in_again');
    const acc = accessNow();
    if (!acc || !before.rights) return;
    const now = new Set(acc.permissions(fresh));
    const held = new Set(heldOf(acc, fresh));
    if (before.rights.some((k) => !now.has(k)) || before.held.some((x) => !held.has(x)) || treeOf(acc) !== before.tree) throw new HttpError(403, 'sign_in_again');
  }

  async function prove(req, user, body = {}) {
    await proveFrom(req, user, body, snapshotOf(user));
  }

  async function proveFrom(req, user, body, before) {
    const how = confirmWith(user);
    if (how === 'signin') {
      const here = (await auth.listSessions(req, user.id)).find((s) => s.current);
      if (!here || !here.createdAt || Date.now() - here.createdAt > FRESH_SIGN_IN_MS) throw new HttpError(403, 'sign_in_again');
      await stillTheSame(before);
      return;
    }
    const given = how === 'password' ? body.password : body.code;
    if (typeof given !== 'string' || !given.trim()) throw proofNeeded(how);
    if (await wrongProofs.take(countKey(user))) throw new HttpError(429, 'too_many_attempts');
    if (how === 'password') {
      if (!(await verifyPassword(given.slice(0, 256), user.passwordHash))) throw new HttpError(400, 'wrong_password');
    } else {
      const r = await codeCheckFor(db).use(user, str(body.code, 20));
      if (r.lockedFor) audit(user, req, { action: 'two_factor_locked', name: `${user.studentId}: ${Math.ceil(r.lockedFor / 60)} min` });
      if (r.firstWait && mail && typeof mail.twoStepLocked === 'function') mail.twoStepLocked(user, Math.ceil(r.lockedFor / 60));
      if (r.wait) {
        await wrongProofs.undo(countKey(user));
        const err = new HttpError(429, 'two_factor_locked');
        err.retryAfter = r.wait;
        throw err;
      }
      if (!r.used) {
        audit(user, req, { action: 'two_factor_failed', name: user.studentId });
        throw new HttpError(400, 'wrong_code');
      }
    }
    await wrongProofs.reset(countKey(user));
    await stillTheSame(before);
  }

  async function sessionOf(req, user) {
    const here = (await auth.listSessions(req, user.id)).find((s) => s.current);
    return here && here.id ? String(here.id) : '';
  }

  async function issueToken(req, user, body = {}) {
    const purpose = typeof body.purpose === 'string' ? body.purpose : '';
    if (!proofPurpose(purpose)) throw new HttpError(400, 'bad_purpose');
    const session = await sessionOf(req, user);
    if (!session) throw new HttpError(403, 'sign_in_again');
    const before = snapshotOf(user);
    await proveFrom(req, user, body, before);
    const now = Date.now();
    const token = crypto.randomBytes(32).toString('base64url');
    if (stepsShared(db)) {
      const step = { key: hashOf(token), kind: KIND, userId: user.id, data: { session, purpose, before }, expiresAt: now + TOKEN_MS };
      if (await db.startSignInStep(step, { max: TOKENS_PER_USER, replaceOldest: true })) throw new HttpError(429, 'too_many_attempts');
      return { token, expiresIn: TOKEN_MS / 1000 };
    }
    sweepTokens(now);
    const list = liveTokens(user.id, now);
    list.push({ hash: digest(token), session, purpose, expires: now + TOKEN_MS, before });
    while (list.length > TOKENS_PER_USER) list.shift();
    tokens.set(user.id, list);
    return { token, expiresIn: TOKEN_MS / 1000 };
  }

  async function takeToken(user, given) {
    if (stepsShared(db)) {
      const step = given ? await db.useSignInStep(KIND, hashOf(given), { userId: user.id }) : null;
      return step ? { ...step.data, expires: step.expiresAt } : null;
    }
    const now = Date.now();
    const list = liveTokens(user.id, now);
    const hash = digest(given);
    let found = -1;
    for (let i = 0; i < list.length; i += 1) {
      if (crypto.timingSafeEqual(list[i].hash, hash) && given) found = i;
    }
    if (found < 0) return null;
    const [entry] = list.splice(found, 1);
    if (!list.length) tokens.delete(user.id);
    return entry;
  }

  async function proveWithToken(req, user, purpose) {
    const raw = req.headers[TOKEN_HEADER];
    const given = typeof raw === 'string' && raw.length >= 40 && raw.length <= 64 ? raw : '';
    const now = Date.now();
    const entry = await takeToken(user, given);
    if (!entry || entry.purpose !== purpose || entry.session !== (await sessionOf(req, user)) || entry.expires <= now) throw proofNeeded(confirmWith(user));
    await stillTheSame(entry.before);
  }

  return { prove, issueToken, proveWithToken };
}

module.exports = { createProof, useProofSet, useProofAccess, confirmWith, registerProofPurpose, proofPurpose, FRESH_SIGN_IN_MS, TOKEN_HEADER, TOKEN_MS };
