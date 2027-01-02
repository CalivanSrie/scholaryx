'use strict';

/**
 * Sign in with the university account (OpenID Connect).
 * The admin fills in the details at /console. Nothing here needs code changes per university.
 */

const { HttpError, redirect, readAuthCookie, authCookie, appendCookie } = require('../lib/http');
const { ConflictError } = require('../db');
const oidc = require('../lib/oidc');
const { createPendingStarts, addressSlot } = require('../lib/pending-starts');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp, askedOrigin } = require('../lib/security');
const { createProof, confirmWith } = require('../lib/proof');
const { isStrict } = require('../lib/strict-mode');
const { serial } = require('../lib/records/self-grant');
const { isLive } = require('../lib/demo-accounts');
const { logText } = require('../lib/log-text');
const { forgetResetLinks } = require('./reset');
const { isPasskeyReady } = require('./passkey');

const SECRET_NAME = 'SCX_SSO_CLIENT_SECRET';
const COOKIE = 'scx_sso';
const HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$|^\[[0-9A-Fa-f:]+\](:\d{1,5})?$/;
const PENDING_MS = 10 * 60 * 1000;
const APP_CODE_MS = 2 * 60 * 1000;
const CLOCK_MS = 60 * 1000;
const OWN_PATH = /^\/(?![/\\])[^\\\s]*$/;
const isAppKey = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

function ssoOf(settings) {
  return (settings.get().auth || {}).sso || {};
}

/** True when every value needed to sign in is filled in. */
function isSsoReady(settings) {
  return Boolean(ssoOf(settings).enabled) && isSsoConfigured(settings);
}

function isSsoConfigured(settings) {
  const sso = ssoOf(settings);
  return Boolean(sso.clientId && oidc.issuerFor(sso) && !oidc.isSharedTenant(sso) && settings.secret(SECRET_NAME));
}

const pinOf = (sso) => {
  const pin = sso.issuerPin;
  return pin && typeof pin === 'object' && typeof pin.is === 'string' && pin.for === oidc.issuerFor(sso) ? pin.is : '';
};
const providerOfSettings = (sso, options = {}) => oidc.discover(oidc.issuerFor(sso), { ...options, expected: pinOf(sso) });

function pinIssuer(settings, issuer) {
  const over = settings.getOverrides();
  const sso = ssoOf(settings);
  const pin = { for: oidc.issuerFor(sso), is: issuer };
  if (pinOf(sso) === issuer) return;
  settings.saveOverrides({ ...over, auth: { ...(over.auth || {}), sso: { ...((over.auth || {}).sso || {}), issuerPin: pin } } });
}

/**
 * Whether the provider answers, so the "university account" button leads somewhere: a provider that is down
 * (or a test one that was stopped) would only end in an error. Asked again after 5 minutes (1 minute after a
 * failure); while a new answer is on the way the last one is used. The first time, the answer is waited for
 * up to 3 seconds (no answer by then: not shown).
 */
const HEALTH_OK_MS = 5 * 60 * 1000;
const HEALTH_DOWN_MS = 60 * 1000;
const HEALTH_WAIT_MS = 3000;
const health = new Map(); // issuer -> { ok: true|false|null, at, pending }

function noteHealth(issuer, ok, why = '') {
  const before = health.get(issuer);
  if (!ok && (!before || before.ok !== false)) console.warn(`[sso] the university sign-in is hidden: the provider does not answer (${why})`);
  health.set(issuer, { ok, at: Date.now(), pending: null });
  return ok;
}

/** Forgets what is known about the provider (after the settings change). */
function forgetSsoHealth() {
  health.clear();
}

/** Ready (isSsoReady) and the provider answers: the sign-in button may be shown. */
async function isSsoUsable(settings) {
  if (!isSsoReady(settings)) return false;
  const issuer = oidc.issuerFor(ssoOf(settings));
  let entry = health.get(issuer) || { ok: null, at: 0, pending: null };
  const fresh = entry.ok !== null && Date.now() - entry.at < (entry.ok ? HEALTH_OK_MS : HEALTH_DOWN_MS);
  if (!fresh && !entry.pending) {
    const pending = providerOfSettings(ssoOf(settings), { fresh: true, local: !isLive(settings) })
      .then(() => noteHealth(issuer, true), (err) => noteHealth(issuer, false, err.message));
    entry = { ...entry, pending };
    health.set(issuer, entry);
  }
  if (entry.ok !== null) return entry.ok;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), HEALTH_WAIT_MS); });
  try {
    return await Promise.race([entry.pending, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The admin's "test the connection", also run before the university sign-in is switched on: the provider's
 * settings and its signing keys must be readable. Throws an Error saying what failed.
 */
async function testConnection(sso, settings = null) {
  const local = !isLive(settings);
  const doc = await oidc.discover(oidc.issuerFor(sso), { fresh: true, local });
  const signs = doc.id_token_signing_alg_values_supported;
  if (isStrict() && Array.isArray(signs) && !signs.some((a) => oidc.allowedAlgs().includes(a))) {
    throw new oidc.OidcError('bad_discovery', `Strict mode (SCX_STRICT) needs a provider that signs with ${oidc.allowedAlgs().join(' or ')}; this one offers ${signs.slice(0, 10).join(', ')}`);
  }
  const jwks = await oidc.fetchJson(doc.jwks_uri, { local });
  const keys = Array.isArray(jwks.keys) ? jwks.keys.length : 0;
  if (!keys) throw new oidc.OidcError('bad_discovery', 'The provider lists no signing keys');
  return { issuer: doc.issuer, keys, signInPage: new URL(doc.authorization_endpoint).host };
}

/**
 * The identity an account is bound to: one person at one provider, never changed by the person. Microsoft: the
 * tenant and object ID (the same in every app of the university); others: the issuer and "sub".
 * Written "<provider>|<id>"; '' when the token names nobody.
 */
function ssoSubjectOf(sso, claims) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  if (sso.provider === 'microsoft' && text(claims.tid) && text(claims.oid)) {
    return `microsoft:${text(claims.tid).toLowerCase()}|${text(claims.oid).toLowerCase()}`;
  }
  return text(claims.sub) && text(claims.iss) ? `${text(claims.iss)}|${text(claims.sub)}` : '';
}
const providerOf = (subject) => subject.slice(0, subject.indexOf('|'));

/**
 * The email address the provider vouches for, or '' when there is none.
 * Microsoft (always one university tenant, never a shared one): "email", else the sign-in name
 * (preferred_username, upn), which the university's own IT sets. Not for a guest from another organisation
 * ("idp" names another tenant), and not an "email" Microsoft marks as unchecked (xms_edov false).
 * Other providers: "email" only, and only with email_verified true; anyone may type any user name.
 */
function trustedEmail(sso, claims) {
  const clean = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  if (sso.provider === 'microsoft') {
    const tid = clean(claims.tid);
    if (claims.idp && (!tid || !String(claims.idp).toLowerCase().includes(tid))) return '';
    const unchecked = claims.xms_edov === false || claims.xms_edov === 'false';
    return (unchecked ? '' : clean(claims.email)) || clean(claims.preferred_username) || clean(claims.upn);
  }
  return claims.email_verified === true || claims.email_verified === 'true' ? clean(claims.email) : '';
}

/**
 * Why a university sign-in may not be bound to an account found by its email or student number ('' = it may).
 * - The account is bound to another person at this provider.
 * - The account was made on the self sign-up page of older versions, where nothing proves the email or student number belongs to the person:
 *   someone could make an account in a student's name before the student first signs in with the university,
 *   then keep opening it with their password. Bound only when the account's own session asks for it (the
 *   person is signed in with its password and then signs in with the university account).
 * Accounts made by an admin, loaded by the university, or from before this check are bound on first sign-in,
 * except a teacher, staff or admin account found by student number, and any account with an admin right
 * (however it was found, whatever provider it was bound to before): those only from their own session too.
 */
function linkProblem(user, subject, signedIn, matchBy = 'email', isStudent = (u) => u.role === 'student', isPrivileged = (u) => u.role === 'admin') {
  if (user.ssoSubject && providerOf(user.ssoSubject) === providerOf(subject)) return 'bound_to_another';
  const ownSession = Boolean(signedIn && signedIn.id === user.id);
  if (user.ssoUnlinked === true && !ownSession) return 'unlinked_before';
  if (user.signedUp && user.passwordHash && !user.ssoSubject && !ownSession) return 'made_on_signup';
  if (matchBy === 'studentId' && !isStudent(user) && !ownSession) return 'not_a_student';
  if (!ownSession && isPrivileged(user)) return 'privileged_account';
  if (!ownSession && isStrict()) return 'link_first';
  return '';
}

/** The address the university sends people back to. Give this exact value to the university's IT team. */
function redirectUriFor(req, settings, config) {
  const publicUrl = (settings.get().site || {}).publicUrl;
  if (publicUrl) return `${publicUrl}/api/auth/sso/callback`;
  const { proto, host } = askedOrigin(req, config.app.server || {});
  return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}/api/auth/sso/callback` : '';
}

const DEFAULT_SCOPES = 'openid email profile';
function scopesOf(sso) {
  const unused = new Set(['offline_access', ...(sso.provider === 'google' && !sso.studentIdClaim ? ['profile'] : [])]);
  return (sso.scopes || DEFAULT_SCOPES).split(' ').filter((s) => s && !unused.has(s)).join(' ');
}

const askedByAnotherSite = (req) => ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']);

async function usedBefore(db, user) {
  if (user.passwordHash || user.ssoSubject) return true;
  return typeof db.listPasskeys === 'function' && (await db.listPasskeys(user.id)).length > 0;
}

function register(route, { db, auth, config, settings, secondStep, access, secureCookies, network = null, mail = null, signIns = null, protectedHolds = null }) {
  const note = (req, user, outcome) => signIns && signIns.record(req, user, { method: 'sso', ...outcome });
  const secureNow = () => Boolean(secureCookies ? secureCookies() : config.app.server.secureCookies);
  const ipOf = (req) => clientIp(req, Boolean((config.app.server || {}).trustProxy));
  const audit = (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name, ip: ipOf(req) });
  const proof = createProof({ db, auth, mail, audit, access });
  const pending = createPendingStarts({ ttlMs: PENDING_MS, db, kind: 'sso' });
  const appCodes = createPendingStarts({ ttlMs: APP_CODE_MS, db, kind: 'sso-app' });

  const setStateCookie = (res, value, maxAge) =>
    appendCookie(res, authCookie(COOKIE, value, { maxAge, secure: secureNow(), path: '/api/auth/sso' }));

  async function providerNow() {
    const issuer = oidc.issuerFor(ssoOf(settings));
    try {
      return await providerOfSettings(ssoOf(settings), { local: !isLive(settings) });
    } catch (err) {
      console.warn(`[sso] cannot read provider settings: ${err.message}`);
      noteHealth(issuer, false, err.message); // the button is hidden until the provider answers again
      return null;
    }
  }

  const acceptsSteps = (claims) => {
    const tf = (config.app.security || {}).twoFactor || {};
    return tf.trustSso === true && oidc.usedTwoSteps(claims, tf.ssoTwoStepValues);
  };

  async function open(req, res, user, twoSteps) {
    if (user.twoFactor && user.twoFactor.enabled && twoSteps !== true) {
      await secondStep.begin(res, user);
      return { twoFactor: true };
    }
    await auth.startSession(res, user, req);
    note(req, user, { ok: true });
    return { home: access.homePath(user) };
  }

  async function startAt(doc, req, res, { linkFor = null, app = '', confirm = null } = {}) {
    const sso = ssoOf(settings);
    const state = oidc.randomToken();
    const nonce = oidc.randomToken();
    const verifier = oidc.randomToken(48);
    const redirectUri = redirectUriFor(req, settings, config);
    const wait = await pending.add(state, { nonce, verifier, redirectUri, linkFor, app, ...(confirm ? { confirm: { ...confirm, at: Date.now() } } : {}) }, addressSlot(ipOf(req), network));
    if (wait) throw new RateLimited('too_many_attempts', wait);
    setStateCookie(res, state, PENDING_MS / 1000);

    const url = new URL(doc.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: sso.clientId,
      redirect_uri: redirectUri,
      scope: scopesOf(sso),
      state,
      nonce,
      code_challenge: oidc.pkceChallenge(verifier),
      code_challenge_method: 'S256',
      ...(sso.provider === 'microsoft' || sso.provider === 'google' ? { prompt: 'select_account' } : {}),
      ...(confirm ? { max_age: '0', ...(sso.provider === 'google' ? {} : { prompt: 'login' }) } : {}),
    }).toString();
    return url.toString();
  }

  route('GET', '/api/auth/sso', async ({ req, res, query = new URLSearchParams() }) => {
    if (!isSsoReady(settings)) return redirect(res, '/login?sso=off');
    const app = query.get('app') || '';
    if (query.has('app') && !(config.app.androidApp && isAppKey(app))) return redirect(res, '/login?sso=failed');
    if (!app && askedByAnotherSite(req)) return redirect(res, '/login');
    if (!redirectUriFor(req, settings, config)) return redirect(res, `/login?sso=failed${app ? '&app=1' : ''}`);
    const doc = await providerNow();
    return redirect(res, doc ? await startAt(doc, req, res, { app }) : `/login?sso=failed${app ? '&app=1' : ''}`);
  }, { feature: 'sso', public: true });

  route('POST', '/api/auth/sso/app', async ({ req, res, body }) => {
    if (!isSsoReady(settings)) throw new HttpError(404, 'not_available');
    const { code, proof: shown } = body || {};
    const left = isAppKey(code) && isAppKey(shown) ? await appCodes.take(code) : null;
    if (!left || left.challenge !== oidc.pkceChallenge(shown)) throw new HttpError(400, 'app_sign_in_expired');
    const user = await db.findUserById(left.userId);
    if (!user || user.active === false) {
      if (user) note(req, user, { ok: false, reason: 'account_disabled' });
      throw new HttpError(403, 'account_disabled');
    }
    return open(req, res, user, left.twoSteps);
  }, { feature: 'sso', public: true });

  route('POST', '/api/auth/sso/link', async ({ req, res, user, body }) => {
    if (!isSsoReady(settings)) throw new HttpError(404, 'not_available');
    if (user.ssoSubject) throw new HttpError(409, 'university_account_linked');
    if (!redirectUriFor(req, settings, config)) throw new HttpError(400, 'bad_request');
    await proof.proveBoth(req, user, body);
    const doc = await providerNow();
    if (!doc) throw new HttpError(503, 'university_sign_in_down');
    return { url: await startAt(doc, req, res, { linkFor: user.id }) };
  }, { feature: 'sso' });

  route('POST', '/api/auth/sso/confirm', async ({ req, res, user, body }) => {
    if (!isSsoReady(settings)) throw new HttpError(404, 'not_available');
    if (!user.ssoSubject || confirmWith(user) !== 'signin') throw new HttpError(409, 'no_university_account');
    if (!redirectUriFor(req, settings, config)) throw new HttpError(400, 'bad_request');
    const back = typeof body.back === 'string' && body.back.length <= 500 && OWN_PATH.test(body.back) ? body.back : '/profile';
    const doc = await providerNow();
    if (!doc) throw new HttpError(503, 'university_sign_in_down');
    return { url: await startAt(doc, req, res, { confirm: { userId: user.id, back } }) };
  }, { feature: 'sso' });

  async function confirmed(req, res, user, { confirm }, claims) {
    const same = Boolean(user) && user.id === confirm.userId && user.ssoSubject === ssoSubjectOf(ssoOf(settings), claims) && confirmWith(user) === 'signin';
    const again = claims.auth_time === undefined || (typeof claims.auth_time === 'number' && claims.auth_time * 1000 >= confirm.at - CLOCK_MS);
    if (!same || !again) {
      if (user) note(req, user, { ok: false, reason: 'not_confirmed' });
      return;
    }
    await auth.startSession(res, user, req);
    note(req, user, { ok: true });
    audit(user, req, { action: 'sso_confirmed', name: user.studentId });
  }

  const hasOtherWayIn = async (user) => Boolean(user.passwordHash)
    || (isPasskeyReady(db, settings) && (await db.listPasskeys(user.id)).length > 0);

  route('POST', '/api/auth/sso/unlink', async ({ req, res, user, body }) => {
    if (typeof db.updateUser !== 'function') throw new HttpError(404, 'not_available');
    if (!user.ssoSubject) throw new HttpError(409, 'no_university_account');
    if (!(await hasOtherWayIn(user))) throw new HttpError(409, 'only_way_in');
    await proof.proveBoth(req, user, body);
    if (protectedHolds && protectedHolds.heldUntil(user)) await protectedHolds.hold(user.id, { reason: 'sso_unlinked', by: user, before: user });
    const updated = await serial(db, async () => {
      const fresh = await db.findUserById(user.id);
      if (!fresh || !(await hasOtherWayIn(fresh))) throw new HttpError(409, 'only_way_in');
      return db.updateUser(user.id, { ssoSubject: null, ssoUnlinked: true });
    });
    await auth.endAllSessions(user.id);
    await auth.startSession(res, updated, req, { renew: true });
    audit(user, req, { action: 'sso_unlinked', name: user.studentId });
    if (mail && typeof mail.signInChanged === 'function') mail.signInChanged(user, 'university_unlinked');
    return { ok: true };
  }, { feature: 'sso' });

  route('GET', '/api/auth/sso/callback', async ({ req, res, query, user: signedIn }) => {
    let fromApp = false;
    let back = '';
    const fail = (code) => {
      setStateCookie(res, '', 0);
      if (back) return redirect(res, back);
      return redirect(res, `/login?sso=${code}${fromApp ? '&app=1' : ''}`);
    };
    if (!isSsoReady(settings)) return fail('off');

    const state = query.get('state') || '';
    const entry = state ? await pending.take(state) : null;
    fromApp = Boolean(entry && entry.app);
    if (entry && entry.confirm) back = entry.confirm.back;
    if (query.get('error')) return fail(query.get('error') === 'access_denied' ? 'cancelled' : 'failed');
    const cookieState = readAuthCookie(req, COOKIE, secureNow());
    if (!entry || !cookieState || cookieState !== state) return fail('expired');
    const owner = signedIn && entry.linkFor === signedIn.id ? signedIn : null;
    const code = query.get('code');
    if (!code || code.length > 4096) return fail('failed');

    const sso = ssoOf(settings);
    let claims;
    try {
      const local = !isLive(settings);
      const doc = await providerOfSettings(sso, { local });
      const tokens = await oidc.exchangeCode({
        local,
        tokenEndpoint: doc.token_endpoint,
        code,
        redirectUri: entry.redirectUri,
        clientId: sso.clientId,
        clientSecret: settings.secret(SECRET_NAME),
        verifier: entry.verifier,
      });
      if (typeof tokens.id_token !== 'string') throw new oidc.OidcError('bad_response', 'No ID token in the answer');
      claims = await oidc.verifyIdToken(tokens.id_token, {
        jwksUri: doc.jwks_uri,
        issuer: doc.issuer,
        clientId: sso.clientId,
        nonce: entry.nonce,
        local,
      });
    } catch (err) {
      console.warn(`[sso] sign-in refused: ${logText(`${err.code || ''} ${err.message}`)}`);
      return fail('failed');
    }

    if (entry.confirm) {
      await confirmed(req, res, signedIn, entry, claims);
      setStateCookie(res, '', 0);
      return redirect(res, back);
    }

    const email = trustedEmail(sso, claims);
    const domains = Array.isArray(sso.allowedDomains) ? sso.allowedDomains : [];
    // An address is needed (to match by, or for the allowed domains) but the provider does not vouch for it.
    const offered = [claims.email, claims.preferred_username, claims.upn].some((v) => typeof v === 'string' && v.trim());
    if (!email && offered && (sso.matchBy !== 'studentId' || domains.length)) {
      console.warn('[sso] sign-in refused: the provider does not vouch for the email address (not verified, or a guest account)');
      return fail('failed');
    }
    // Exactly one "@": "x@uni.ac.th@evil.com" must not pass as an address at uni.ac.th.
    const at = email.split('@');
    if (domains.length && (at.length !== 2 || !at[0] || !domains.includes(at[1]))) return fail('domain_not_allowed');

    const studentId = sso.studentIdClaim ? String(claims[sso.studentIdClaim] || '').trim() : '';
    // findUserByLogin matches a student number OR an email, so each kind of match only accepts its own
    // shape: a user name with no "@" sent as the email must not open the account with that student number.
    const lookup = sso.matchBy === 'studentId'
      ? (studentId.includes('@') ? '' : studentId)
      : (email.includes('@') ? email : '');
    const subject = ssoSubjectOf(sso, claims);
    if (!subject || subject.length > 1000) {
      console.warn('[sso] sign-in refused: the token names no person (sub)');
      return fail('failed');
    }
    if (typeof db.findUserBySsoSubject !== 'function' || typeof db.updateUser !== 'function') {
      console.warn('[sso] sign-in refused: the database adapter cannot remember university accounts (findUserBySsoSubject, updateUser)');
      return fail('failed');
    }

    // Someone who signed in before: their account, whatever their email or student number is now.
    let user = await db.findUserBySsoSubject(subject);
    if (!user && !lookup) return fail('no_account');
    if (!user) user = await db.findUserByLogin(lookup);
    if (user && user.ssoSubject !== subject) {
      const problemOf = (u) => (u.active === false ? 'account_disabled' : linkProblem(u, subject, owner, sso.matchBy === 'studentId' ? 'studentId' : 'email',
        (x) => access.holdsRole(x, 'student') && access.heldPermissions({ ...x, active: true }).every((p) => p === 'requests.own'),
        access.holdsPrivileged));
      const refuse = (u, why) => {
        if (why !== 'account_disabled') settings.audit({ action: 'sso_account_conflict', userId: u.id, why });
        note(req, u, { ok: false, reason: why === 'account_disabled' ? why : 'account_conflict' });
        return fail(['account_disabled', 'privileged_account'].includes(why) ? why : 'account_conflict');
      };
      const why = problemOf(user);
      if (why) return refuse(user, why);
      const byOwner = Boolean(owner && owner.id === user.id);
      const inUse = byOwner || (await usedBefore(db, user));
      const held = protectedHolds && !byOwner && inUse ? await protectedHolds.hold(user.id, { reason: 'sso_linked', by: null, before: user }) : null;
      try {
        const found = user;
        const done = await serial(db, async () => {
          const fresh = await db.findUserById(found.id);
          if (!fresh) return { user: null };
          if (fresh.ssoSubject === subject) return { user: fresh };
          const late = problemOf(fresh);
          if (late) return { user: fresh, late };
          const linked = (await db.updateUser(found.id, { ssoSubject: subject, ssoUnlinked: false })) || fresh;
          await forgetResetLinks(settings, found.id);
          return { user: linked, linked: true };
        });
        if (done.late) return refuse(done.user, done.late);
        if (done.linked && inUse && !(held && held.told) && mail && typeof mail.signInChanged === 'function') mail.signInChanged(done.user, 'university_linked');
        user = done.user;
      } catch (err) {
        if (!(err instanceof ConflictError) && err.code !== 'SCX_CONFLICT') throw err;
        return fail('account_conflict');
      }
    }
    if (!user) return fail('no_account');
    if (user.active === false) {
      note(req, user, { ok: false, reason: 'account_disabled' });
      return fail('account_disabled');
    }

    setStateCookie(res, '', 0);
    if (entry.app) {
      const appCode = oidc.randomToken();
      if (await appCodes.add(appCode, { userId: user.id, challenge: entry.app, twoSteps: acceptsSteps(claims) }, addressSlot(ipOf(req), network))) return fail('failed');
      return redirect(res, `/login?app=1#${appCode}`);
    }
    const opened = await open(req, res, user, acceptsSteps(claims));
    return redirect(res, opened.twoFactor ? '/login?step=2fa' : opened.home);
  }, { feature: 'sso', public: true });
}

module.exports = { register, isSsoReady, isSsoConfigured, isSsoUsable, forgetSsoHealth, testConnection, pinIssuer, pinOf, redirectUriFor, scopesOf, ssoSubjectOf, trustedEmail, linkProblem, SECRET_NAME };
