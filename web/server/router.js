'use strict';

const { HttpError, sendJson, readJsonBody, readRawBody, dropBody, rememberReply } = require('./lib/http');
const { createOwnHosts } = require('./lib/own-hosts');
const { assertSafeWrite, assertSafeUpload, secureCookiesFrom, clientIp, useProxySettings, proxyHeadersIgnored } = require('./lib/security');
const { POLICIES, isUnsafeName, UploadRejected } = require('./lib/uploads');
const { duringUpload } = require('./lib/file-checks/details');
const { createRateLimits, RateLimited } = require('./lib/rate-limits');
const { createRateLimiter } = require('./lib/rate-limit');
const { createStepPace, FINAL_STEPS } = require('./lib/step-pace');
const { createSecondStep } = require('./lib/second-step');
const { rememberAddress } = require('./lib/attempts');
const { createNetwork, actsAsAdmin, limitKeyOf } = require('./lib/network');
const { createFeatures, validSpec } = require('./lib/features');
const { isAppClient } = require('./lib/app-client');
const { createSignIns } = require('./lib/sign-ins');
const { createMachineRoutes, isMachinePath } = require('./lib/machine-routes');
const admissionsGate = require('./lib/admissions');
const applyAccess = require('./lib/admissions/applicants');
const { rememberPerson, personOf } = require('./lib/request-person');

// What an admin account can still do from an address outside the allowed networks: see who it is (so the page
// can explain) and sign out.
const ALLOWED_OFF_NETWORK = new Set(['GET /api/me', 'POST /api/auth/logout', 'GET /api/branding']);
const ALLOWED_BEFORE_PASSWORD_CHANGE = new Set([
  'GET /api/me', 'POST /api/me/password', 'POST /api/auth/logout', 'GET /api/branding', 'POST /api/me/language',
]);
// What an account that must turn on two-step sign-in can still do.
const ALLOWED_BEFORE_TWO_FACTOR = new Set([
  ...ALLOWED_BEFORE_PASSWORD_CHANGE, 'GET /api/me/2fa', 'POST /api/me/2fa/setup', 'POST /api/me/2fa/enable',
]);

const MODULES = [
  require('./api/auth'),
  require('./api/home'),
  require('./api/documents'),
  require('./api/requests'),
  require('./api/request-contact'),
  require('./api/files'),
  require('./api/avatar'),
  require('./api/twofactor'),
  require('./api/account'),
  require('./api/users'),
  require('./api/invites'),
  require('./api/signatures'),
  require('./api/timetable'),
  require('./api/staff'),
  require('./api/passkey'),
  require('./api/sso'),
  require('./api/admin'),
  require('./api/landing'),
  require('./api/site'),
  require('./api/faculty-sites'),
  require('./api/messages'),
  require('./api/verify'),
  require('./api/notifications'),
  require('./api/device-notices'),
  require('./api/reset'),
  require('./api/admin-overview'),
  require('./api/org'),
  require('./api/second-admin'),
  require('./api/features'),
  require('./api/workflow'),
  require('./api/record-photos'),
  require('./api/imports'),
  require('./api/translate'),
  require('./api/languages'),
  require('./api/academics'),
  require('./api/teaching-search'),
  require('./api/class-timetable'),
  require('./api/docgen'),
  require('./api/site-mode'),
  require('./api/proof'),
  require('./api/geo'),
  require('./api/sign-ins'),
  require('./api/dirsync'),
  require('./api/records'),
  require('./api/record-search'),
  require('./api/grades'),
  require('./api/grades-transcript'),
  require('./api/registration'),
  require('./api/exams'),
  require('./api/assistance'),
  require('./api/absences'),
  require('./api/graduation'),
  require('./api/standing'),
  require('./api/competency'),
  require('./api/class-lists'),
  require('./api/transfer'),
  require('./api/thesis'),
  require('./api/integrity'),
  require('./api/attendance'),
  require('./api/assignments'),
  require('./api/evaluation'),
  require('./api/advisors'),
  require('./api/feedback'),
  require('./api/issues'),
  require('./api/bookings'),
  require('./api/fees'),
  require('./api/scholarships'),
  require('./api/activities'),
  require('./api/internships'),
  require('./api/access-log'),
  require('./api/announcements'),
  require('./api/calendar'),
  require('./api/quality'),
  require('./api/health'),
  require('./api/dashboard'),
  require('./api/privacy'),
  require('./api/retention'),
  require('./api/data-export'),
  require('./api/stats'),
  require('./api/integrations'),
  require('./api/backups'),
  require('./api/admissions-rounds'),
  require('./api/apply'),
  require('./api/admissions-review'),
  require('./api/admissions-enrol'),
];

function createApiRouter(ctx) {
  const routes = [];
  const uploadsInFlight = new Map();
  let uploadsTotal = 0;
  const MAX_UPLOADS_PER_USER = 2;
  const MAX_UPLOADS_TOTAL = 16;

  /**
   * route(method, pattern, handler, { public, upload })
   *   public: no sign-in needed
   *   upload: the body is a raw file instead of JSON. The value names what the upload is for
   *           ('student', 'issued', 'form', 'avatar' in server/lib/uploads.js POLICIES), which
   *           sets the size limit here and the accepted file types in the handler.
   *   download: the route sends a stored file, counted against the download limit
   */
  function route(method, pattern, handler, { public: isPublic = false, upload = null, download = false, early = null, feature = null, machine = null, maxJson } = {}) {
    if (upload && !POLICIES[upload]) throw new Error(`route ${pattern}: unknown upload purpose "${upload}"`);
    if (feature !== null && !validSpec(feature)) throw new Error(`route ${pattern}: unknown feature "${feature}"`);
    const keys = [];
    const source = pattern.split(/(:\w+)/).map((part) => {
      if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      keys.push(part.slice(1));
      return '([^/]+)';
    }).join('');
    if (machine || isMachinePath(pattern)) {
      machineRoutes.add({ method, pattern, re: new RegExp(`^${source}$`), keys, handler, feature, machine, upload, isPublic, download });
      return;
    }
    routes.push({ method, re: new RegExp(`^${source}$`), keys, handler, isPublic, upload, download, early, feature, maxJson, finalStep: FINAL_STEPS.has(`${method} ${pattern}`) });
  }

  // Allowed addresses and live limits (server/lib/network.js), then rate limits (server/lib/rate-limits.js).
  // The server makes it first when its own pages need it too (the contact forms' limits); else it is made here.
  ctx.features = ctx.features || createFeatures({ settings: ctx.settings });
  ctx.network = ctx.network || createNetwork({ settings: ctx.settings });
  const rateLimits = createRateLimits(ctx.config.app.security, ctx.network);
  ctx.rateLimits = rateLimits;
  const pace = createStepPace({ minMs: (ctx.config.app.security || {}).minStepMs });
  ctx.secureCookies = ctx.secureCookies || (() => secureCookiesFrom(ctx.settings, ctx.config.app.server || {}));
  ctx.secondStep = createSecondStep({
    secure: ctx.secureCookies,
    db: ctx.db,
    remember: (userId, req) => rememberAddress(ctx.db, userId, limitKeyOf(clientIp(req, (ctx.config.app.server || {}).trustProxy)))
      .catch((err) => console.warn(`[auth] a sign-in address could not be saved: ${(err && err.code) || 'failed'}`)),
  });
  ctx.signIns = createSignIns({ db: ctx.db, features: ctx.features, config: ctx.config, demo: ctx.siteMode === 'demo', mail: ctx.mail });
  const endAllSessions = ctx.auth.endAllSessions;
  ctx.auth.endAllSessions = async (userId) => {
    await ctx.secondStep.dropUser(userId);
    await endAllSessions(userId);
  };
  // How the visitor's address is read behind a proxy (server/lib/security.js clientIp), for every caller.
  useProxySettings(ctx.config.app.server || {});
  const trustProxy = Boolean((ctx.config.app.server || {}).trustProxy);
  let proxyWarned = false;
  const machineRoutes = createMachineRoutes(ctx, { take: (ip) => rateLimits.take('address', ip), ipOf: (req) => clientIp(req, trustProxy) });

  /** Back office only from listed addresses (Admin → Network and limits): 403 from anywhere else, logged. */
  function assertAdminNetwork(req) {
    const ip = clientIp(req, trustProxy);
    if (ctx.network.adminAllowed(ip)) return;
    const err = new HttpError(403, 'admin_address_not_allowed');
    err.detail = ip;
    throw err;
  }
  const ownerPaths = new Set(['/api/site-mode']);
  async function addressKey(req, pathname) {
    const host = ctx.siteHost;
    const device = ownerPaths.has(pathname) && host && host.ownerDevice ? await host.ownerDevice.live(req, ctx.secureCookies()) : null;
    return device ? `device:${device.id}` : clientIp(req, trustProxy);
  }

  const uploadMax = (purpose) => (ctx.demoGuard ? Math.min(POLICIES[purpose].maxBytes, ctx.demoGuard.uploadLimit(purpose)) : POLICIES[purpose].maxBytes);
  const closers = [];
  for (const mod of MODULES) {
    const made = mod.register(route, ctx);
    if (made && typeof made.flush === 'function') closers.push(made.flush);
  }

  // Read on every request so changes made in the back office apply at once.
  const ownHosts = ctx.ownHosts || createOwnHosts({ app: ctx.config.app, settings: ctx.settings });
  const fromElsewhere = (req) => {
    const from = req.headers['sec-fetch-site'];
    return from === 'cross-site' || (from === 'same-site' && ownHosts.split());
  };

  const unknownApplicants = createRateLimiter({ max: ctx.network.limits.apiPerAddress, windowMinutes: 1 });
  async function applicantOf(req, pathname) {
    if (admissionsGate.gone(ctx) || !String(req.headers.cookie || '').includes(applyAccess.COOKIE)) return null;
    const ip = clientIp(req, trustProxy);
    const wait = unknownApplicants.take(ip);
    if (wait) throw new RateLimited('too_many_requests', wait);
    let known = true;
    try {
      const found = await applyAccess.applicantFor(ctx, req, req.method, pathname);
      known = Boolean(found);
      return found;
    } finally {
      if (known) unknownApplicants.undo(ip);
    }
  }

  async function dispatch(req, res, url, state) {
    const applied = await applicantOf(req, url.pathname);
    if (ctx.fresh && isMachinePath(url.pathname)) await ctx.fresh();
    if (isMachinePath(url.pathname)) return machineRoutes.dispatch(req, res, url, state);
    if (admissionsGate.isAdmissionsApi(url.pathname) && admissionsGate.gone(ctx)) {
      const upload = routes.find((r) => r.upload && r.method === req.method && r.re.test(url.pathname));
      if (upload) state.limit = uploadMax(upload.upload);
      throw new HttpError(404, 'not_found');
    }
    const { method } = req;
    let pathMatched = false;
    const allowed = new Set();
    if (!ctx.features.on('app') && isAppClient(req)) throw new HttpError(403, 'app_disabled');
    if (req.headers['x-scholaryx-proof'] !== undefined) throw new HttpError(400, 'proof_header_removed');

    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      if (!r.feature || ctx.features.on(r.feature)) {
        pathMatched = true;
        allowed.add(r.method);
      }
      if (r.method !== method) continue;
      if (r.feature && !ctx.features.on(r.feature)) throw new HttpError(404, 'not_found');
      if (ctx.demoGuard) ctx.demoGuard.lockedRoute(method, url.pathname);
      if (r.upload) state.limit = uploadMax(r.upload);

      const params = {};
      try {
        r.keys.forEach((k, i) => {
          params[k] = decodeURIComponent(m[i + 1]);
        });
      } catch {
        throw new HttpError(400, 'bad_path');
      }

      if (method !== 'GET') {
        if (r.upload) assertSafeUpload(req, ownHosts.writeRules(req));
        else assertSafeWrite(req, ownHosts.writeRules(req));
      }

      if (method === 'GET' && !r.isPublic && fromElsewhere(req)) throw new HttpError(403, 'bad_origin');

      // Check sign-in before reading any body, so strangers cannot make us read 10 MB.
      if (!proxyWarned && proxyHeadersIgnored(req, trustProxy)) {
        proxyWarned = true;
        console.warn('[security] requests arrive through a proxy (X-Forwarded-For or CF-Connecting-IP) that the server does not trust, so every visitor counts as the proxy\'s address for the rate limits, the sign-in limits and the network allowlist. Set SCX_TRUST_PROXY=cloudflare behind Cloudflare Tunnel, or SCX_TRUST_PROXY=true (with SCX_TRUST_PROXY_HOPS and trustedProxies) behind your own proxy.');
      }
      const user = await ctx.auth.currentUser(req);
      if (user && applyAccess.isApplyApi(url.pathname)) throw new HttpError(404, 'not_found');
      const applicant = applied ? applied.applicant : null;
      const actorId = user ? user.id : applicant ? `apply:${applicant.id}` : null;
      const pacedAs = user && ctx.demoGuard && ctx.demoGuard.isProtected(user) ? `${user.id}:${(personOf(req) || {}).session || ''}` : actorId;
      if (applicant && !user) rememberPerson(req, { id: actorId, role: 'applicant' });
      // Signed-in calls count per account (many students share one campus address);
      // signed-out calls count per address.
      if (user && !ownerPaths.has(url.pathname)) rateLimits.take('account', user.id);
      else rateLimits.take('address', await addressKey(req, url.pathname));

      if (!r.isPublic && !user) throw new HttpError(401, ctx.auth.wasIdle(req) ? 'idle_timeout' : 'unauthorized');
      // The back office can be limited to listed network addresses (Admin → Network and limits).
      if (url.pathname.startsWith('/api/admin/')) assertAdminNetwork(req);
      // The same lock covers everything an admin account does, not only /api/admin/: the university pages,
      // faculty sites, staff work and adding a passkey act with admin rights too. Staff, teachers and students
      // are not affected.
      if (user && actsAsAdmin(ctx.access, user) && !ALLOWED_OFF_NETWORK.has(`${method} ${url.pathname}`)) assertAdminNetwork(req);
      // A new or reset password must be changed before anything else.
      if (user && user.mustChangePassword && !ALLOWED_BEFORE_PASSWORD_CHANGE.has(`${method} ${url.pathname}`)) {
        throw new HttpError(403, 'password_change_required');
      }
      // Admins and staff must turn on two-step sign-in before anything else.
      if (user && ctx.access.needsTwoFactorSetup(user) && !ALLOWED_BEFORE_TWO_FACTOR.has(`${method} ${url.pathname}`)) {
        throw new HttpError(403, 'two_factor_setup_required');
      }

      if (ctx.demoGuard) {
        ctx.demoGuard.before({ method, pathname: url.pathname, user, upload: r.upload, req });
        ctx.demoGuard.takeWrite(method, url.pathname, clientIp(req, trustProxy));
      }
      if (r.upload && !actorId) throw new HttpError(401, 'unauthorized');
      if (r.upload) rateLimits.take('uploads', actorId);
      // Every upload: a name with a code extension anywhere ("photo.jpg.json.js") is refused before reading the file.
      if (r.upload && isUnsafeName(req.headers['x-file-name'])) throw new UploadRejected(422, 'file_name_unsafe');
      if (r.download) rateLimits.take('downloads', user.id);

      let slot = null;
      if (r.upload) {
        const mine = uploadsInFlight.get(actorId) || 0;
        if (mine >= MAX_UPLOADS_PER_USER || uploadsTotal >= MAX_UPLOADS_TOTAL) throw new RateLimited('too_many_uploads', 5);
        const declared = Number(req.headers['content-length']);
        if (declared > uploadMax(r.upload)) throw new UploadRejected(413, 'file_too_large');
        uploadsInFlight.set(actorId, mine + 1);
        uploadsTotal += 1;
        slot = actorId;
      }
      const settleDemo = r.upload && ctx.demoGuard ? ctx.demoGuard.reserve(req) : null;
      let stored = 0;
      try {
        if (r.early) await r.early({ user, size: Number(req.headers['content-length']) || 0 });
        let body = {};
        state.reading = true;
        if (method !== 'GET') body = r.upload ? await readRawBody(req, uploadMax(r.upload)) : await readJsonBody(req, r.maxJson);
        if (method !== 'GET' && user && ctx.fresh) await ctx.fresh();
        if (r.feature && !ctx.features.on(r.feature)) throw new HttpError(404, 'not_found');
        if (ctx.demoGuard && !r.upload) ctx.demoGuard.body({ method, pathname: url.pathname, body, user });
        if (ctx.demoGuard && method !== 'GET') {
          if (!r.upload) req.typedBody = body;
          const { body: kept, name, changed } = r.upload ? await ctx.demoGuard.sampleUpload(r.upload, body) : ctx.demoGuard.sample(url.pathname, body);
          body = kept;
          if (name) req.headers['x-file-name'] = name;
          if (name || changed) res.setHeader('X-Demo-Sample', '1');
        }

        state.asked = Boolean(user) && !url.pathname.startsWith('/api/me/');
        if (r.finalStep) await pace.finalStep(pacedAs, url.pathname);
        const handle = () => r.handler({ req, res, url, params, query: url.searchParams, body, user, applicant, purpose: r.upload });
        const result = await (r.upload ? duringUpload(req, handle) : handle());
        if (r.upload) stored = body.length;
        if (result !== undefined && !res.headersSent) await sendJson(res, res.statusCode || 200, result, req);
        return;
      } finally {
        pace.stepDone(pacedAs, url.pathname);
        if (settleDemo) settleDemo(stored);
        if (slot) {
          const left = (uploadsInFlight.get(slot) || 1) - 1;
          if (left > 0) uploadsInFlight.set(slot, left);
          else uploadsInFlight.delete(slot);
          uploadsTotal -= 1;
        }
      }
    }
    if (!pathMatched) throw new HttpError(404, 'not_found');
    const notAllowed = new HttpError(405, 'method_not_allowed');
    notAllowed.allow = [...allowed].sort().join(', ');
    throw notAllowed;
  }

  async function handle(req, res, url) {
    const state = { reading: false, limit: undefined };
    rememberReply(req, res);
    try {
      return await dispatch(req, res, url, state);
    } catch (err) {
      // Answered before the body was read (not found, not allowed…): the body is dropped first, so the sender
      // gets the answer.
      if (!state.reading && dropBody(req, state.limit)) err.close = true;
      if (state.asked && err.status === 404 && err.code === 'not_found') err.refused = true;
      throw err;
    }
  }

  return { handle, flush: () => closers.forEach((f) => f()) };
}

module.exports = { createApiRouter };
