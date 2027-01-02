'use strict';

const crypto = require('node:crypto');
const { HttpError, str, authCookie, appendCookie } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { limitKeyOf } = require('../lib/network');
const { matchBackupCode } = require('../lib/totp');
const { verifyPassword, hashPassword } = require('../lib/password');
const { isPublicPassword } = require('../lib/demo-accounts');
const { createCodeCheck } = require('../lib/second-step');
const { supportsAttempts, knowsAddress } = require('../lib/attempts');
const { openTextWithKey, KEY_NAMES, PREVIOUS_NAMES } = require('../lib/vault');
const { publicUser } = require('../lib/auth');
const { RateLimited } = require('../lib/rate-limits');
const { QUICK_TRY, current: wantedMode } = require('../lib/site-mode');
const { rejectUnknown, ANY } = require('../lib/admin-guard');
const { OWNER_COOKIE } = require('../lib/site-host');
const { needsDemoPass } = require('../lib/demo-two-factor');

const CONFIRM = { demo: 'DEMO', real: 'REAL', reset: 'RESET' };

function register(route, ctx) {
  const { db, auth, config, settings, access, mail = null } = ctx;
  const host = ctx.siteHost || null;
  const mode = ctx.siteMode || 'real';
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const ipOf = (req) => clientIp(req, trustProxy);
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const usable = () => Boolean(host) && !host.locked();
  const notFound = () => new HttpError(404, 'not_found');
  const secure = () => (typeof ctx.secureCookies === 'function' ? ctx.secureCookies() : false);
  const deviceOf = (req) => (host && host.ownerDevice ? host.ownerDevice.fromRequest(req, secure()) : null);
  const markDevice = (req, res, user) => {
    if (!host || !host.ownerDevice || !res || typeof res.setHeader !== 'function') return;
    const before = deviceOf(req);
    const { token, maxAge } = host.ownerDevice.issue(user.id, before ? before.id : null);
    appendCookie(res, authCookie(OWNER_COOKIE, token, { maxAge, secure: secure(), path: '/' }));
  };
  const liveDevice = async (req) => (host && host.ownerDevice ? host.ownerDevice.live(req, secure()) : null);
  const unknownHash = hashPassword(crypto.randomBytes(32).toString('base64url'));
  const dummyHash = () => unknownHash;

  route('GET', '/api/admin/site-mode', async ({ user }) => {
    if (!usable()) throw notFound();
    access.require(user, 'system.mode');
    return { mode: host.mode(), twoFactor: Boolean(user.twoFactor && user.twoFactor.enabled), demo: host.demoStatus() };
  }, { feature: 'admin' });

  route('POST', '/api/admin/site-mode', async ({ req, res, user, body }) => {
    if (!usable()) throw notFound();
    access.require(user, 'system.mode');
    rejectUnknown(body, { mode: ANY, confirm: ANY }, { code: 'invalid_fields' });
    if (body.mode !== 'demo') throw Object.assign(new HttpError(400, 'invalid_fields'), { fields: { mode: 'invalid' } });
    if (host.mode() === 'demo' || wantedMode() === 'demo') throw new HttpError(409, 'already_in_mode');
    if (!(user.twoFactor && user.twoFactor.enabled)) throw new HttpError(403, 'two_factor_needed');
    if (body.confirm !== CONFIRM.demo) throw Object.assign(new HttpError(400, 'confirm_needed'), { fields: { confirm: 'confirm_needed' } });
    const status = host.demoStatus();
    if (!status.available) throw Object.assign(new HttpError(409, 'demo_not_available'), { detail: status.reason });
    await proof.prove(req, user, body);
    host.auditReal({ action: 'site_mode_changed', name: 'real → demo', by: user.id, byName: user.name, ip: ipOf(req) });
    markDevice(req, res, user);
    host.request('demo', user.name);
    return { switching: true, mode: 'demo' };
  }, { feature: 'admin' });

  route('GET', '/api/site-mode', async () => {
    if (!usable()) throw notFound();
    return host.publicStatus();
  }, { feature: 'signin', public: true });

  const signedInFrom = async (realDb, userId, ip) => host.knownAddress(userId, ip) || (supportsAttempts(realDb) && knowsAddress(realDb, userId, limitKeyOf(ip)));

  async function lockKeyOf({ access: realAccess, db: realDb }, user, { identifier, code, ip, device }) {
    if (!user || !realAccess.can(user, 'system.mode')) {
      return `name:${crypto.createHash('sha256').update(user ? user.id : identifier.toLowerCase()).digest('base64url')}`;
    }
    const tf = user.twoFactor || {};
    const codeHash = tf.enabled ? await matchBackupCode(code, tf.backup || []) : null;
    if (codeHash) return `backup:${user.id}|${codeHash}`;
    if (device && device.userId === user.id) return `device:${user.id}|${device.id}`;
    return (await signedInFrom(realDb, user.id, ip)) ? `known:${limitKeyOf(ip)}|${user.id}` : `id:${user.id}`;
  }

  const mayOwn = (realAccess, user) => Boolean(user) && user.active !== false && realAccess.can(user, 'system.mode') && Boolean(user.twoFactor && user.twoFactor.enabled);

  async function ownerOf({ access: realAccess }, user, { password, code }) {
    const checkable = Boolean(user && user.passwordHash) && !isPublicPassword(password);
    const right = await verifyPassword(password, checkable ? user.passwordHash : await dummyHash());
    if (!checkable || !right) return null;
    if (!mayOwn(realAccess, user)) return null;
    return host.withOwnerCode(user.id, async ({ db: realDb, access: freshAccess }) => {
      const now = realDb ? await realDb.findUserById(user.id) : null;
      if (!now || !freshAccess || !mayOwn(freshAccess, now) || now.passwordHash !== user.passwordHash) return null;
      const refuse = typeof host.realSealedOnly === 'function' && host.realSealedOnly('twoFactor') ? 'twoFactor' : '';
      const check = createCodeCheck(realDb, { openSecret: (sealed) => openTextWithKey([process.env[KEY_NAMES.twoFactor] || '', process.env[PREVIOUS_NAMES.twoFactor] || ''], sealed, { refuse }) });
      const r = await check.use(now, code);
      return r.used ? now : null;
    });
  }

  async function checkOwner(given) {
    return host.withReal(async (real) => {
      const user = real.db ? await real.db.findUserByLogin(given.identifier) : null;
      const key = await lockKeyOf(real, user, given);
      const wait = host.ownerLock.begin(key);
      if (wait) throw new RateLimited('too_many_attempts', wait);
      let owner;
      try {
        owner = await ownerOf(real, user, given);
      } catch (err) {
        host.ownerLock.release(key);
        throw err;
      }
      if (!owner) return { owner, lockedFor: host.ownerLock.fail(key) };
      host.ownerLock.succeed(key);
      return { owner, lockedFor: 0 };
    });
  }

  route('POST', '/api/site-mode', async ({ req, res, body }) => {
    if (!usable()) throw notFound();
    const action = body.task === 'real' || body.task === 'reset' ? body.task : '';
    if (!action) throw Object.assign(new HttpError(400, 'invalid_fields'), { fields: { task: 'invalid' } });
    const identifier = str(body.identifier, 254);
    const password = typeof body.password === 'string' ? body.password : '';
    const code = str(body.code, 64);
    if (!identifier || !password || !code) throw new HttpError(400, 'missing_fields');
    if (body.confirm !== CONFIRM[action]) throw Object.assign(new HttpError(400, 'confirm_needed'), { fields: { confirm: 'confirm_needed' } });
    const ip = ipOf(req);
    const device = await liveDevice(req);
    const counted = device ? `device:${device.id}` : ip;
    const wait = host.addressLimit.take(counted);
    if (wait) throw new RateLimited('too_many_attempts', wait);
    if (!host.realNetwork().adminAllowed(ip)) {
      host.auditReal({ action: 'site_mode_refused', name: identifier.slice(0, 60), ip });
      throw Object.assign(new HttpError(403, 'admin_address_not_allowed'), { detail: ip });
    }
    const { owner, lockedFor } = await checkOwner({ identifier, password, code, ip, device });
    if (!owner) {
      host.auditReal({ action: 'site_mode_refused', name: identifier.slice(0, 60), ip });
      if (lockedFor) throw new RateLimited('too_many_attempts', lockedFor);
      throw new HttpError(401, 'invalid_credentials');
    }
    host.addressLimit.undo(counted);
    markDevice(req, res, owner);
    if (action === 'real') {
      if (host.mode() === 'real') throw new HttpError(409, 'already_in_mode');
      host.auditReal({ action: 'site_mode_changed', name: 'demo → real', by: owner.id, byName: owner.name, ip });
      host.request('real', owner.name);
      return { switching: true, mode: 'real' };
    }
    if (!host.demoStatus().prepared) throw new HttpError(409, 'demo_not_prepared');
    host.auditReal({ action: 'demo_reset_requested', name: 'demo data', by: owner.id, byName: owner.name, ip });
    host.requestReset(owner.name);
    return { resetting: true };
  }, { feature: 'signin', public: true });

  route('POST', '/api/auth/demo/:who', async ({ req, res, params, body }) => {
    if (mode !== 'demo' || !host || !ctx.demoGuard) throw notFound();
    const login = Object.prototype.hasOwnProperty.call(QUICK_TRY, params.who) ? QUICK_TRY[params.who] : '';
    if (!login && params.who !== 'any') throw notFound();
    const wait = host.quickTryLimit.take(ipOf(req));
    if (wait) throw new RateLimited('too_many_attempts', wait);
    const drawn = !login || (body && body.random === true) ? ctx.demoGuard.quickTryPerson(params.who) : '';
    const user = drawn ? await db.findUserById(drawn) : login ? await db.findUserByLogin(login) : null;
    if (!user || !ctx.demoGuard.quickTryAllowed(user)) throw notFound();
    if (needsDemoPass(ctx, user)) {
      await ctx.secondStep.begin(res, user, { demo: true });
      return { twoFactor: true, demoPass: true };
    }
    await auth.startSession(res, user, req);
    return { user: publicUser(user), home: access.homePath(user) };
  }, { feature: 'signin', public: true });
}

module.exports = { register, CONFIRM };
