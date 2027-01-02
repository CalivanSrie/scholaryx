'use strict';

/**
 * Sign in with fingerprint or face (passkeys / WebAuthn).
 *   1. Signed in, the person turns it on in "My account" (register), after proving it is them again: the
 *      current password, or for an account without one (university account only) a two-step code, or else a
 *      sign-in less than 10 minutes old. A stolen session alone cannot leave a passkey behind.
 *   2. Next time, one button on the sign-in screen (login). The device decides fingerprint, face or PIN.
 * An admin password reset or two-step reset removes all of the person's passkeys (removeAllPasskeys).
 */

const crypto = require('node:crypto');
const { HttpError, str } = require('../lib/http');
const { publicUser } = require('../lib/auth');
const { originsOf } = require('../lib/android-app');
const { createRateLimiter, windowMinutesOf } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { limitKeyOf } = require('../lib/network');
const { createPendingStarts, addressSlot } = require('../lib/pending-starts');
const { clientIp } = require('../lib/security');
const { createProof, confirmWith } = require('../lib/proof');
const wa = require('../lib/webauthn');
const { decodeCbor } = require('../lib/cbor');
const { createKeyedLock } = require('../lib/keyed-lock');

const PASSKEY_METHODS = ['listPasskeys', 'findPasskey', 'addPasskey', 'updatePasskeyUse', 'deletePasskey'];
const MAX_PER_USER = 10;
const CHALLENGE_MS = 5 * 60 * 1000;
const REGISTER_STARTS_PER_USER = 5;

const adapterSupportsPasskeys = (db) => PASSKEY_METHODS.every((m) => typeof db[m] === 'function');

/** On only when turned on (config or back office) and the database adapter can store passkeys. */
function isPasskeyReady(db, settings) {
  const pk = (settings.get().auth || {}).passkey || {};
  return Boolean(pk.enabled) && adapterSupportsPasskeys(db);
}

/** Removes every passkey of one person (admin resets). Returns how many. Works while the feature is off too. */
async function removeAllPasskeys(db, userId) {
  if (typeof db.deleteUserPasskeys === 'function') return db.deleteUserPasskeys(userId);
  if (!adapterSupportsPasskeys(db)) return 0;
  let removed = 0;
  for (const p of await db.listPasskeys(userId)) if (await db.deletePasskey(userId, p.id)) removed += 1;
  return removed;
}

/** { userId: number of passkeys } for these people. */
async function passkeyCounts(db, userIds) {
  if (typeof db.countPasskeys === 'function') return db.countPasskeys(userIds);
  const counts = {};
  if (!adapterSupportsPasskeys(db)) return counts;
  for (const id of userIds) counts[id] = (await db.listPasskeys(id)).length;
  return counts;
}

function publicPasskey(p) {
  return {
    id: p.id,
    label: p.label,
    synced: Boolean(p.backedUp),
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt || null,
  };
}

function register(route, ctx) {
  const { db, auth, config, settings: store, network, mail = null, signIns = null, demoGuard = null } = ctx;
  const note = (req, user, outcome) => signIns && signIns.record(req, user, { method: 'passkey', ...outcome });
  const ready = () => isPasskeyReady(db, store);
  if (!adapterSupportsPasskeys(db)) {
    console.warn('[passkey] the database adapter has no passkey methods, so fingerprint/face sign-in is off.');
  }
  // Read on every request so back-office changes apply at once.
  const siteSettings = () => {
    const s = store.get();
    return {
      passkey: (s.auth || {}).passkey || {},
      server: { ...(config.app.server || {}), allowedOrigins: (s.server || {}).allowedOrigins || [] },
      publicUrl: (s.site || {}).publicUrl || '',
      appOrigins: originsOf(config.app.androidApp),
    };
  };
  const appName = config.branding.appName || 'Scholaryx';
  const security = config.app.security || {};
  const failures = createRateLimiter({
    max: network.limits.loginPerAddress,
    windowMinutes: windowMinutesOf(security.loginWindowMinutes, 15),
  });
  const trustProxy = Boolean(config.app.server.trustProxy);
  const audit = (user, req, entry) => store.audit({ ...entry, by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });

  const proof = createProof({ db, auth, mail, audit });
  const isTrial = (user) => Boolean(demoGuard) && demoGuard.canTryPasskeys(user);
  const proveItIsYou = async (req, user, body) => (isTrial(user) ? undefined : proof.proveBoth(req, user, body));

  const registering = createPendingStarts({ ttlMs: CHALLENGE_MS, db, kind: 'passkey-add' });
  const signingIn = createPendingStarts({ ttlMs: CHALLENGE_MS, db, kind: 'passkey-sign-in' });
  const onePerPerson = createKeyedLock();

  async function newChallenge(starts, userId, place) {
    const challenge = wa.b64url(crypto.randomBytes(32));
    const wait = await starts.add(challenge, { userId }, place);
    if (wait) throw new RateLimited('too_many_attempts', wait);
    return challenge;
  }

  async function takeChallenge(starts, challenge) {
    const entry = await starts.take(challenge);
    if (!entry) throw new HttpError(400, 'passkey_expired');
    return entry;
  }

  const requireReady = () => {
    if (!ready()) throw new HttpError(501, 'passkey_off');
  };

  // ---------- Manage (signed in) ----------

  route('GET', '/api/passkeys', async ({ user }) => {
    requireReady();
    return { passkeys: (await db.listPasskeys(user.id)).map(publicPasskey), confirmWith: isTrial(user) ? 'signin' : confirmWith(user) };
  }, { feature: 'passkey' });

  // Body: { password } or { code } (see confirmWith).
  route('POST', '/api/passkeys/register/options', async ({ req, user, body }) => {
    requireReady();
    const { rpId } = wa.siteFor(req, siteSettings());
    const existing = await db.listPasskeys(user.id);
    if (existing.length >= MAX_PER_USER && !isTrial(user)) throw new HttpError(409, 'too_many_passkeys');
    await proveItIsYou(req, user, body);
    return {
      publicKey: {
        challenge: await newChallenge(registering, user.id, { slot: user.id, max: REGISTER_STARTS_PER_USER, replaceOldest: true }),
        rp: { name: appName, id: rpId },
        user: { id: wa.b64url(Buffer.from(user.id, 'utf8')), name: user.email || user.studentId, displayName: user.name },
        pubKeyCredParams: wa.algorithms().map((alg) => ({ type: 'public-key', alg })),
        timeout: 120000,
        attestation: 'none',
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        excludeCredentials: existing.map((p) => ({ type: 'public-key', id: p.id, transports: p.transports || [] })),
        hints: ['client-device'],
      },
    };
  }, { feature: 'passkey' });

  route('POST', '/api/passkeys/register/verify', async ({ req, res, user, body }) => {
    requireReady();
    const { rpId, origins } = wa.siteFor(req, siteSettings());
    const clientDataBuf = wa.fromB64url(body.clientDataJSON);
    const clientData = wa.readClientData(clientDataBuf, { type: 'webauthn.create', origins });
    const entry = await takeChallenge(registering, clientData.challenge);
    if (entry.userId !== user.id) throw new HttpError(400, 'passkey_expired');

    const attestation = decodeCbor(wa.fromB64url(body.attestationObject)).value;
    if (!(attestation instanceof Map)) throw new HttpError(400, 'bad_passkey_data');
    const authData = wa.parseAuthData(attestation.get('authData'));
    wa.assertRpId(authData, rpId);
    wa.assertFlags(authData);
    if (!authData.credentialId) throw new HttpError(400, 'bad_passkey_data');

    const { alg, jwk } = wa.coseToJwk(authData.cose);
    const id = wa.b64url(authData.credentialId);
    if (body.id && body.id !== id) throw new HttpError(400, 'bad_passkey_data');

    const record = {
      id,
      userId: user.id,
      publicKey: jwk,
      alg,
      signCount: authData.signCount,
      transports: wa.cleanTransports(body.transports),
      label: str(body.label, 60) || 'Passkey',
      backedUp: Boolean(authData.flags & wa.FLAG_BS),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
    try {
      await onePerPerson(user.id, async () => {
        const kept = await db.listPasskeys(user.id);
        if (kept.length >= MAX_PER_USER) {
          if (!isTrial(user)) throw new HttpError(409, 'too_many_passkeys');
          const oldest = kept.toSorted((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0];
          await db.deletePasskey(user.id, oldest.id);
        }
        await db.addPasskey(record);
      });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, 'passkey_exists');
      throw err;
    }
    audit(user, req, { action: 'passkey_added', name: `${user.studentId}: ${record.label}` });
    if (mail && typeof mail.passkeyAdded === 'function' && !isTrial(user)) mail.passkeyAdded(user, record);
    res.statusCode = 201;
    return { passkey: publicPasskey(record) };
  }, { feature: 'passkey' });

  route('POST', '/api/passkeys/:id/delete', async ({ req, res, user, params, body }) => {
    requireReady();
    if (!(await db.listPasskeys(user.id)).some((p) => p.id === params.id)) throw new HttpError(404, 'not_found');
    await proveItIsYou(req, user, body);
    const removed = await db.deletePasskey(user.id, params.id);
    if (!removed) throw new HttpError(404, 'not_found');
    if (mail && typeof mail.signInChanged === 'function' && !isTrial(user)) mail.signInChanged(user, 'passkey_removed');
    await auth.endAllSessions(user.id);
    await auth.startSession(res, user, req, { renew: true });
    return { ok: true };
  }, { feature: 'passkey' });

  // ---------- Sign in (signed out) ----------

  route('POST', '/api/auth/passkey/options', async ({ req }) => {
    requireReady();
    const { rpId } = wa.siteFor(req, siteSettings());
    const ip = clientIp(req, config.app.server.trustProxy);
    if (failures.isBlocked(ip)) throw new HttpError(429, 'too_many_attempts');
    return {
      publicKey: {
        challenge: await newChallenge(signingIn, null, addressSlot(ip, network)),
        rpId,
        timeout: 120000,
        userVerification: 'required',
        allowCredentials: [],
      },
    };
  }, { feature: 'passkey', public: true });

  route('POST', '/api/auth/passkey/verify', async ({ req, res, body }) => {
    requireReady();
    const ip = clientIp(req, config.app.server.trustProxy);
    if (failures.isBlocked(ip)) throw new HttpError(429, 'too_many_attempts');
    let owner = null;
    try {
      const { rpId, origins } = wa.siteFor(req, siteSettings());
      const clientDataBuf = wa.fromB64url(body.clientDataJSON);
      const clientData = wa.readClientData(clientDataBuf, { type: 'webauthn.get', origins });
      await takeChallenge(signingIn, clientData.challenge);

      const credential = await db.findPasskey(str(body.id, 1400));
      if (!credential) throw new HttpError(401, 'passkey_unknown');
      owner = await db.findUserById(credential.userId);
      if (body.userHandle && body.userHandle !== wa.b64url(Buffer.from(credential.userId, 'utf8'))) {
        throw new HttpError(401, 'passkey_invalid');
      }

      const authData = wa.parseAuthData(wa.fromB64url(body.authenticatorData));
      wa.assertRpId(authData, rpId);
      wa.assertFlags(authData);

      const signed = Buffer.concat([authData.raw, wa.sha256(clientDataBuf)]);
      if (!wa.verifySignature({ alg: credential.alg, jwk: credential.publicKey }, signed, wa.fromB64url(body.signature))) {
        throw new HttpError(401, 'passkey_invalid');
      }
      // A counter that does not go up can mean a copied authenticator. Synced passkeys always send 0.
      if ((authData.signCount > 0 || credential.signCount > 0) && authData.signCount <= credential.signCount) {
        throw new HttpError(401, 'passkey_invalid');
      }

      const user = await db.findUserById(credential.userId);
      if (!user) throw new HttpError(401, 'passkey_unknown');
      if (user.active === false) throw new HttpError(403, 'account_disabled');
      const sampleLimit = demoGuard && ctx.siteHost ? ctx.siteHost.demoSignInLimit : null;
      const sampleWait = sampleLimit ? sampleLimit.take(limitKeyOf(ip)) : 0;
      if (sampleWait) throw new RateLimited('sample_busy', sampleWait);
      await db.updatePasskeyUse(credential.id, authData.signCount);
      await auth.startSession(res, user, req);
      note(req, user, { ok: true });
      return { user: publicUser(user) };
    } catch (err) {
      if (err instanceof HttpError && err.status !== 501) {
        if (!(err instanceof RateLimited)) failures.hit(ip);
        note(req, owner, { ok: false, reason: err.message === 'sample_busy' ? 'too_many_attempts' : String(err.message || 'failed') });
      }
      throw err;
    }
  }, { feature: 'passkey', public: true });
}

module.exports = { register, isPasskeyReady, removeAllPasskeys, passkeyCounts, PASSKEY_METHODS };
