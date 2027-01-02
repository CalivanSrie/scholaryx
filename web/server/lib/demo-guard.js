'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { HttpError } = require('./http');
const { UploadRejected } = require('./uploads');
const { encode } = require('./text');
const { createRateLimiter } = require('./rate-limit');
const { RateLimited } = require('./rate-limits');
const { limitKeyOf } = require('./network');
const { sampleBody, sampleUpload } = require('./demo-text');

const ANY = null;
const LOCKED_ROUTES = [
  [ANY, /^\/api\/admin\/site-mode(\/|$)/],
  [ANY, /^\/api\/admin\/settings$/],
  [ANY, /^\/api\/admin\/sso(\/|$)/],
  [ANY, /^\/api\/admin\/network$/],
  [ANY, /^\/api\/admin\/secrets(\/|$)/],
  [ANY, /^\/api\/admin\/features$/],
  [ANY, /^\/api\/admin\/languages$/],
  [ANY, /^\/api\/admin\/landing(\/|$)/],
  [ANY, /^\/api\/admin\/translate(\/|$)/],
  [ANY, /^\/api\/admin\/docgen(\/|$)/],
  [ANY, /^\/api\/admin\/records(\/|$)/],
  [ANY, /^\/api\/admin\/dirsync(\/|$)/],
  [ANY, /^\/api\/admin\/grades(\/|$)/],
  [ANY, /^\/api\/admin\/calendar(\/|$)/],
  ['GET', /^\/api\/admin\/users\.csv$/],
  [ANY, /^\/api\/registration\/settings$/],
  [ANY, /^\/api\/exams\/settings$/],
  [ANY, /^\/api\/absences\/settings$/],
  [ANY, /^\/api\/attendance\/settings$/],
  [ANY, /^\/api\/advisors\/settings$/],
  [ANY, /^\/api\/evaluation\/settings$/],
  [ANY, /^\/api\/feedback\/settings$/],
  [ANY, /^\/api\/bookings\/settings$/],
  [ANY, /^\/api\/fees\/settings$/],
  [ANY, /^\/api\/scholarships\/settings$/],
  [ANY, /^\/api\/activities\/settings/],
  [ANY, /^\/api\/internships\/settings$/],
  ['POST', /^\/api\/internships\/evaluate$/],
  [ANY, /^\/api\/standing\/settings$/],
  [ANY, /^\/api\/transfer\/settings$/],
  [ANY, /^\/api\/integrity\/settings$/],
  [ANY, /^\/api\/issues\/settings$/],
  [ANY, /^\/api\/admin\/(backup|backups|restore|db|database)(\/|$)/],
  [ANY, /^\/api\/admin\/health(\/|$)/],
  ['POST', /^\/api\/admin\/roles$/],
  [ANY, /^\/api\/admin\/roles\/[^/]+$/],
  [ANY, /^\/api\/site(\/|$)/],
  [ANY, /^\/api\/staff\/announcements(\/|$)/],
  [ANY, /^\/api\/staff\/items(\/|$)/],
  [ANY, /^\/api\/staff\/categories(\/|$)/],
  ['POST', /^\/api\/auth\/forgot$/],
  ['POST', /^\/api\/auth\/reset$/],
  ['POST', /^\/api\/admin\/users\/[^/]+\/invite$/],
  [ANY, /^\/api\/imports\/accounts(\/|$)/],
  [ANY, /^\/api\/v1(\/|$)/],
  [ANY, /^\/api\/privacy\/settings$/],
  [ANY, /^\/api\/admin\/integrations(\/|$)/],
  [ANY, /^\/api\/retention\/rules(\/|$)/],
  [ANY, /^\/api\/admissions\/settings$/],
  [ANY, /^\/api\/(academics|access-log|announcements|dashboard)\/settings$/],
  [ANY, /^\/api\/imports\/[^/]+\/(preview|commit)$/],
  ['POST', /^\/api\/calendar\/feeds(\/|$)/],
  ['POST', /^\/api\/me\/delegations(\/|$)/],
  ['POST', /^\/api\/me\/device-notices(\/|$)/],
  ['POST', /^\/api\/data-export(\/|$)/],
  ['POST', /^\/api\/privacy\/office\/requests\/[^/]+\/prepare-export$/],
  [ANY, /^\/api\/stats\/templates\/import$/],
  [ANY, /^\/api\/auth\/sso(\/|$)/],
  [ANY, /^\/api\/admissions\/rounds\/[^/]+\/enrol$/],
];
const READ_METHODS = new Set(['GET', 'HEAD']);
const WRITE_LOCKED = [/^\/api\/admin(\/|$)/];
const ADMIN_WRITES = [
  ['POST', /^\/api\/auth\/(login|logout|2fa|2fa\/demo-pass)$/],
  ['POST', /^\/api\/auth\/passkey\/(options|verify)$/],
  ['POST', /^\/api\/auth\/demo\/[^/]+$/],
  ['POST', /^\/api\/site-mode$/],
];
const DESK_UPLOADS = new Set(['student', 'issued', 'thesisFile', 'submission', 'issuePhoto']);
const OWN_ACCOUNT_ROUTES = [
  ['POST', /^\/api\/me\/password$/],
  ['POST', /^\/api\/me\/2fa(\/|$)/],
  ['POST', /^\/api\/passkeys\/register(\/|$)/],
  ['POST', /^\/api\/passkeys\/[^/]+\/delete$/],
  ['POST', /^\/api\/me\/avatar(\/|$)/],
  ['POST', /^\/api\/records\/me\/photo(\/|$)/],
  ['POST', /^\/api\/records\/photos\/[^/]+\/withdraw$/],
  ['POST', /^\/api\/me\/sessions(\/|$)/],
];
const PASSKEY_ROUTES = OWN_ACCOUNT_ROUTES.filter(([, re]) => re.source.includes('passkeys'));
const TARGET_ROUTES = [
  ['POST', /^\/api\/admin\/users\/([^/]+)(\/(password|2fa\/reset|roles|invite|sessions\/end|sso\/unlink))?$/],
];
const ROLE_FIELD_ROUTES = [
  ['POST', /^\/api\/admin\/users(\/[^/]+)?$/],
];
const ROLE_LIST_ROUTES = [
  ['POST', /^\/api\/admin\/users\/[^/]+\/roles$/],
];
const QUOTA_CACHE_MS = 30 * 1000;
const WRITES = { perAddress: 600, windowMinutes: 10, total: 5000 };
const UNCOUNTED_WRITES = [/^\/api\/auth(\/|$)/, /^\/api\/site-mode$/];

const matches = (rules, method, pathname) => rules.find(([m, re]) => (m === ANY || m === method) && re.test(pathname));

function segmentKey(segment) {
  let value;
  try {
    value = decodeURIComponent(segment);
  } catch {
    value = segment;
  }
  const clean = value.toLowerCase().split(/[\\/]/).map((s) => s.trim()).filter(Boolean).join('/');
  return encode(clean) || '-';
}

const routeKey = (pathname) => `/${pathname.split(/[\\/]+/).filter(Boolean).map(segmentKey).join('/')}`;

function dirBytes(dir, limit = 200000) {
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < limit) {
    const d = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen += 1;
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {
          continue;
        }
      }
    }
  }
  return stack.length ? Infinity : total;
}

function locked() {
  return new HttpError(403, 'demo_locked');
}

function createDemoGuard({ access, protectedIds = [], quickTry = [], uploadBytes, quotaBytes, dirs = [], writes = WRITES }) {
  const perAddress = createRateLimiter({ max: writes.perAddress, windowMinutes: writes.windowMinutes });
  let written = 0;
  const people = new Map();
  const protectedSet = new Set(protectedIds);
  const guardedKeys = new Set(protectedIds.map(segmentKey));
  let used = { at: 0, bytes: 0 };
  let reserved = 0;
  const usedBytes = () => {
    if (Date.now() - used.at > QUOTA_CACHE_MS) used = { at: Date.now(), bytes: dirs.reduce((n, d) => n + dirBytes(d), 0) };
    return used.bytes;
  };
  const uploadSize = (req) => {
    const declared = Number(req && req.headers['content-length']);
    return declared > 0 ? declared : uploadBytes;
  };

  function reserve(req) {
    const size = uploadSize(req);
    reserved += size;
    return (stored) => {
      reserved -= size;
      used.bytes += stored;
    };
  }
  const isProtected = (user) => Boolean(user) && protectedSet.has(user.id);
  const grantsAdmin = (roleId) => typeof roleId === 'string' && Boolean(access.role(roleId)) && access.grantsAdmin(roleId);

  const isWrite = (method) => !READ_METHODS.has(String(method || '').toUpperCase());
  const lockMethodOf = (method) => (isWrite(method) ? 'POST' : 'GET');
  const lockedFor = (method, key) => Boolean(matches(LOCKED_ROUTES, lockMethodOf(method), key)) || (isWrite(method) && WRITE_LOCKED.some((re) => re.test(key)));
  const adminReadOnly = (user) => Boolean(user) && access.holdsAdminRights(user);

  const canTryPasskeys = (user) => isProtected(user) && user.role === 'student' && !adminReadOnly(user);

  function lockedRoute(method, pathname) {
    if (lockedFor(method, routeKey(pathname))) throw locked();
  }

  const isLockedRoute = (method, pathname) => lockedFor(method, routeKey(pathname));

  function before({ method, pathname, user, upload = null, req = null }) {
    const key = routeKey(pathname);
    if (lockedFor(method, key)) throw locked();
    if (isWrite(method) && adminReadOnly(user) && !matches(ADMIN_WRITES, method, key)) throw locked();
    if (upload && !DESK_UPLOADS.has(upload)) throw locked();
    if (isProtected(user) && matches(OWN_ACCOUNT_ROUTES, lockMethodOf(method), key) && !(canTryPasskeys(user) && matches(PASSKEY_ROUTES, method, key))) throw locked();
    const target = matches(TARGET_ROUTES, lockMethodOf(method), key);
    if (target && guardedKeys.has(target[1].exec(key)[1])) throw locked();
    if (upload) {
      const size = uploadSize(req);
      if (size > uploadBytes) throw new UploadRejected(413, 'file_too_large');
      if (usedBytes() + reserved + size > quotaBytes) throw new HttpError(413, 'demo_quota_full');
    }
  }

  function refuses(user, method, pathname) {
    try {
      before({ method, pathname, user });
      return false;
    } catch (err) {
      if (err.code !== 'demo_locked') throw err;
      return true;
    }
  }

  function body({ method, pathname, body: input }) {
    if (method !== 'POST' || !input || typeof input !== 'object') return;
    const key = routeKey(pathname);
    if (matches(ROLE_FIELD_ROUTES, method, key) && grantsAdmin(input.role)) throw locked();
    if (matches(ROLE_LIST_ROUTES, method, key) && Array.isArray(input.roles)) {
      if (input.roles.some((r) => r && grantsAdmin(r.roleId))) throw locked();
    }
  }

  function takeWrite(method, pathname, address) {
    if (!isWrite(method) || UNCOUNTED_WRITES.some((re) => re.test(routeKey(pathname)))) return;
    const wait = perAddress.take(limitKeyOf(address) || 'unknown');
    if (wait) throw new RateLimited('too_many_requests', wait);
    if (written >= writes.total) throw new HttpError(429, 'demo_writes_full');
    written += 1;
  }

  return {
    lockedRoute,
    isLockedRoute,
    before,
    refuses,
    reserve,
    body,
    takeWrite,
    sample: (pathname, input) => sampleBody(routeKey(pathname), input),
    sampleUpload,
    isProtected,
    adminReadOnly,
    canTryPasskeys,
    uploadLimit: () => uploadBytes,
    quickTryRoles: () => [...quickTry],
    addQuickTryPerson(position, id) {
      people.set(position, [...(people.get(position) || []), id]);
    },
    quickTryPerson(who) {
      const positions = who === 'any' ? [...people.keys()] : [who];
      const ids = people.get(positions.length ? positions[randomInt(positions.length)] : '') || [];
      return ids.length ? ids[randomInt(ids.length)] : '';
    },
    quickTryAllowed: (user) => isProtected(user) && user.active !== false,
  };
}

const lockedRouteRules = () => LOCKED_ROUTES.map(([m, re]) => [m, re.source]);

module.exports = { createDemoGuard, lockedRouteRules, LOCKED_ROUTES, OWN_ACCOUNT_ROUTES, TARGET_ROUTES, ADMIN_WRITES, DESK_UPLOADS, WRITE_LOCKED, WRITES, dirBytes };
