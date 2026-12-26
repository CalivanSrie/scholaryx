'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { HttpError, str } = require('../lib/http');
const { hashPassword, verifyPassword, needsRehash } = require('../lib/password');
const { createFailureLock, windowMinutesOf } = require('../lib/rate-limit');
const {
  isShared, createGuessLimiter, takeAllGuesses, createGuessSpread, createGuessLock, rememberAddress, knowsAddress, lockRowKept, KNOWN_PER_ACCOUNT, KNOWN_MS,
} = require('../lib/attempts');
const { KEY_NAMES } = require('../lib/vault');
const { createPrivateStore } = require('../lib/private-store');
const { RateLimited } = require('../lib/rate-limits');
const { limitKeyOf } = require('../lib/network');
const { clientIp } = require('../lib/security');
const { publicUser } = require('../lib/auth');
const { isLive, isPublicPassword, samplePasswordOf } = require('../lib/demo-accounts');
const { needsDemoPass } = require('../lib/demo-two-factor');
const { temporaryPasswordExpired } = require('../lib/known-secrets');
const tt = require('../lib/timetable');
const { reachOf: academicReach } = require('../lib/academics');
const { isSsoConfigured } = require('./sso');
const { avatarByRecord } = require('../lib/record-photos');
const hasAdvisees = require('../lib/records/advisees').createAdviseeCheck();
const approvals = require('../lib/approvals');
const { forCtx: classLists } = require('../lib/class-lists');
const { forCtx: attendance } = require('../lib/attendance');
const { forCtx: advisorsOf } = require('../lib/advisors');
const { forCtx: assignments } = require('../lib/assignments');
const { forCtx: issues } = require('../lib/issues');
const { forCtx: evaluation } = require('../lib/evaluation');
const { forCtx: feedback } = require('../lib/feedback');
const { forCtx: bookings } = require('../lib/bookings');
const { forCtx: accessLog } = require('../lib/access-log');
const { forCtx: fees } = require('../lib/fees');
const { forCtx: scholarships } = require('../lib/scholarships');
const { forCtx: activities } = require('../lib/activities');
const { forCtx: internships } = require('../lib/internships');
const { forCtx: announcementsOf } = require('../lib/announcements');
const { forCtx: calendarOf } = require('../lib/calendar');
const { forCtx: quality } = require('../lib/quality');
const { forCtx: health } = require('../lib/health');
const { forCtx: dashboard } = require('../lib/metrics');
const { forCtx: retentionOf } = require('../lib/retention');
const { forCtx: dataExportOf } = require('../lib/data-export');
const { forCtx: statsOf } = require('../lib/stats');
const { forCtx: integrationsOf } = require('../lib/integrations');
const { forCtx: backupsOf } = require('../lib/backups');
const { forCtx: attention } = require('../lib/attention');

function register(route, ctx) {
  const { db, auth, config, settings, access, features, secondStep, network, mail = null, demoGuard = null, signIns = null, protectedHolds = null } = ctx;
  const note = (req, user, outcome) => signIns && signIns.record(req, user, { method: 'password', ...outcome });
  const orgTree = () => (access && typeof access.tree === 'function' ? access.tree() : null);
  const security = config.app.security || {};
  const windowMinutes = windowMinutesOf(security.loginWindowMinutes, 15);
  // Limits are read on each use (the back office can change them); listed addresses get their own.
  // Failed sign-ins per account from one address (guessing one person's password)…
  const accountLimiter = createGuessLimiter(db, 'login-pair', { max: network.limits.loginPerAccount, windowMinutes });
  // …and per address across all accounts (trying one password on many accounts).
  const addressLimiter = createGuessLimiter(db, 'login-address', { max: network.limits.loginPerAddress, windowMinutes });
  // …and per account from all addresses together (guessing one person's password from many addresses):
  // after security.loginAccountLock.maxFailures the account waits, longer each time (server/lib/rate-limit.js).
  // While it waits, a new address gets 429 without its password being checked; an address that has signed in
  // to this account before still gets in, so a stranger tripping the lock does not shut the student out.
  const saved = createPrivateStore(settings.privateDir && !isShared(db) ? path.join(settings.privateDir, 'login-locks.json') : '');
  const lockSettings = (key) => {
    const lock = network.limits.loginAccountLock();
    return String(key).startsWith('known:') ? { ...lock, maxFailures: lock.maxFailures * 2 } : lock;
  };
  const locksHere = createFailureLock({
    settings: lockSettings,
    windowMinutes,
    saved: (Array.isArray(saved.get('locks')) ? saved.get('locks') : []).filter(lockRowKept),
    onChange: () => saved.set('locks', locksHere),
    evictable: (key) => key.startsWith('name:'),
  });
  const accountLock = createGuessLock(db, locksHere, { settings: lockSettings, windowMinutes });
  // Where each account last signed in with its password (IPv6 per /64, like every limit here: limitKeyOf in
  // server/lib/network.js).
  const knownAddresses = new Map(); // account id → Map(address key → last sign-in time)
  for (const row of Array.isArray(saved.get('known')) ? saved.get('known') : []) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !Array.isArray(row[1])) continue;
    const list = new Map(row[1].filter((a) => Array.isArray(a) && typeof a[0] === 'string' && Date.now() - a[1] < KNOWN_MS).slice(-KNOWN_PER_ACCOUNT));
    if (list.size) knownAddresses.set(row[0], list);
  }
  const known = {
    // What is saved: [account id, [[address key, time], …]], addresses older than 90 days left out.
    toJSON: () => [...knownAddresses].map(([id, list]) => [id, [...list].filter(([, at]) => Date.now() - at < KNOWN_MS)]).filter(([, list]) => list.length),
  };
  const isKnown = async (user, ip) => {
    if (user && isShared(db)) return knowsAddress(db, user.id, limitKeyOf(ip));
    const at = user && (knownAddresses.get(user.id) || new Map()).get(limitKeyOf(ip));
    return Boolean(at && Date.now() - at < KNOWN_MS);
  };
  const remember = async (user, ip) => {
    if (isShared(db)) {
      await rememberAddress(db, user.id, limitKeyOf(ip)).catch((err) => console.warn(`[auth] a sign-in address could not be saved: ${(err && err.code) || 'failed'}`));
      return;
    }
    const list = knownAddresses.get(user.id) || new Map();
    list.delete(limitKeyOf(ip));
    list.set(limitKeyOf(ip), Date.now());
    while (list.size > KNOWN_PER_ACCOUNT) list.delete(list.keys().next().value);
    knownAddresses.set(user.id, list);
    saved.set('known', known);
  };
  const spread = createGuessSpread(db, 'login-spread', {
    max: (ip) => Math.max(20, Math.ceil(network.limits.loginPerAddress(ip) / 2)),
    windowMinutes: 60,
  });
  const nameSalt = crypto.randomBytes(32);
  const nameKey = (text) => {
    const secret = typeof settings.secret === 'function' ? settings.secret(KEY_NAMES.twoFactor) : '';
    const key = secret ? Buffer.from(crypto.hkdfSync('sha256', secret, 'scholaryx', 'login-locks names', 32)) : nameSalt;
    return crypto.createHmac('sha256', key).update(text.toLowerCase()).digest('base64url');
  };
  const ipOf = (req) => clientIp(req, config.app.server.trustProxy);
  // Hash checked when there is no password to check (no such user, or an account that signs in with the
  // university account only), so every path takes the same time. Made from random bytes nobody knows:
  // a fixed word here would be printed in the source code for anyone to type.
  const dummyHash = hashPassword(crypto.randomBytes(32).toString('base64url'));

  const strengthenHash = async (user, password) => {
    if (typeof db.updateUser !== 'function') return;
    try {
      const next = await hashPassword(password);
      const fresh = await db.findUserById(user.id);
      if (!fresh || fresh.passwordHash !== user.passwordHash) return;
      await db.updateUser(user.id, { passwordHash: next }, { expect: { passwordHash: user.passwordHash } });
    } catch (err) {
      console.warn(`[auth] could not move a password to the stronger hash: ${(err && err.code) || 'failed'}`);
    }
  };

  route('POST', '/api/auth/login', async ({ req, res, body }) => {
    const identifier = str(body.identifier, 254);
    const password = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
    if (!identifier || !password) throw new HttpError(400, 'missing_fields');

    const ip = ipOf(req);
    if (await addressLimiter.isBlocked(ip)) throw new HttpError(429, 'too_many_attempts');
    const user = await db.findUserByLogin(identifier);
    // Counted per account, not per text typed: the student number and the email of one account (in any
    // letter case) share one count, so switching between them does not double the guesses.
    // A name that is not an account is counted the same way, so the lock does not tell which names exist.
    const account = user ? `id:${user.id}` : `name:${nameKey(identifier)}`;
    const key = `${limitKeyOf(ip)}|${account}`;
    const fromKnown = await isKnown(user, ip);
    const lockKey = fromKnown ? `known:${key}` : account;
    if (await takeAllGuesses([[accountLimiter, key], [addressLimiter, ip]])) {
      note(req, user, { ok: false, reason: 'too_many_attempts' });
      throw new HttpError(429, 'too_many_attempts');
    }
    const giveBack = () => Promise.all([accountLimiter.undo(key), addressLimiter.undo(ip)]);
    const placed = fromKnown ? 'before' : await spread.take(ip, account);
    if (!placed) {
      await giveBack();
      note(req, user, { ok: false, reason: 'too_many_attempts' });
      throw new HttpError(429, 'too_many_attempts');
    }
    const wait = await accountLock.begin(lockKey);
    if (wait) {
      await giveBack();
      if (placed === 'new') await spread.remove(ip, account);
      note(req, user, { ok: false, reason: 'too_many_attempts' });
      throw new RateLimited('too_many_attempts', wait);
    }

    const hasPassword = Boolean(user && user.passwordHash);
    let ok = false;
    try {
      ok = await verifyPassword(password, hasPassword ? user.passwordHash : await dummyHash);
    } catch (err) {
      await accountLock.release(lockKey);
      throw err;
    }
    const name = user ? user.studentId : '-';
    // An account with no password (made by the university sign-in) never signs in with one.
    if (!hasPassword || !ok) {
      const { wait: locked, trips } = await accountLock.fail(lockKey);
      note(req, user, { ok: false, reason: hasPassword ? 'wrong_password' : 'no_password' });
      // Who tried, from where (never the password). Many in a row show up in the change history.
      settings.audit({ action: 'login_failed', name, ip });
      if (locked) {
        settings.audit({ action: 'login_account_locked', name, ip, minutes: Math.ceil(locked / 60) });
        // The owner hears of it once (the first wait in a row), and only when the name is a real account.
        if (user && mail && !fromKnown && trips === 1) mail.signInLocked(user, Math.ceil(locked / 60));
        throw new RateLimited('too_many_attempts', locked);
      }
      throw new HttpError(401, 'invalid_credentials');
    }
    await Promise.all([accountLimiter.reset(key), addressLimiter.undo(ip), spread.remove(ip, account), accountLock.succeed(lockKey)]);
    if (user.active === false) {
      note(req, user, { ok: false, reason: 'account_disabled' });
      throw new HttpError(403, 'account_disabled');
    }
    // A password from the README works only while trying the system out, never on a live site.
    if (isLive(settings) && isPublicPassword(password)) {
      settings.audit({ action: 'login_demo_password_refused', name, ip });
      note(req, user, { ok: false, reason: 'demo_password' });
      throw new HttpError(403, 'demo_password_live');
    }
    if (await temporaryPasswordExpired(settings, user)) {
      settings.audit({ action: 'login_temporary_password_expired', name, ip });
      note(req, user, { ok: false, reason: 'temporary_password_expired' });
      throw new HttpError(403, 'temporary_password_expired');
    }
    const sampleLimit = demoGuard && ctx.siteHost ? ctx.siteHost.demoSignInLimit : null;
    const sampleWait = sampleLimit ? sampleLimit.take(limitKeyOf(ip)) : 0;
    if (sampleWait) {
      note(req, user, { ok: false, reason: 'too_many_attempts' });
      throw new RateLimited('sample_busy', sampleWait);
    }
    if (needsRehash(user.passwordHash) && !(demoGuard && demoGuard.isProtected(user))) await strengthenHash(user, password);
    const done = (r) => remember(user, ipOf(r));
    // Two-step sign-in on: the password is not enough; wait for the code.
    // `home`: where this role starts (its own page and menu). Not before the code: it would tell
    // someone holding only the password what kind of account this is.
    if (user.twoFactor && user.twoFactor.enabled) {
      await secondStep.begin(res, user, { done });
      return { twoFactor: true };
    }
    if (needsDemoPass(ctx, user)) {
      await secondStep.begin(res, user, { demo: true, done });
      return { twoFactor: true, demoPass: true };
    }
    await auth.startSession(res, user, req);
    await done(req);
    note(req, user, { ok: true });
    return { user: publicUser(user, orgTree()), home: access.homePath(user) };
  }, { feature: 'signin', public: true });

  route('POST', '/api/auth/logout', async ({ req, res }) => {
    await auth.endSession(req, res);
    res.setHeader('Clear-Site-Data', '"storage"');
    return { ok: true };
  }, { feature: 'signin', public: true });

  // Asking a teacher to sign needs these database methods (server/api/signatures.js).
  const signing = () => ['setRequestSigners', 'listRequestsForSigner', 'listUsers'].every((m) => typeof db[m] === 'function');

  route('GET', '/api/me', async ({ user }) => ({
    ...(await reachOf(user)),
    // The university pages are on (server/lib/site-pages.js): only then is site management offered to others than admins.
    siteOn: features.on('website'),
    ...(features.on('studentRecords') ? { records: { own: access.is.student(user), ...(access.is.teacher(user) && (await hasAdvisees(db, user, access)) ? { advisor: true } : {}) } } : {}),
    ...(features.on('academics') ? { academics: await academicReach(db, user, access.is) } : {}),
    ...(features.on('grades') && approvals.attach(ctx).grades.on() ? { grades: await approvals.attach(ctx).grades.session(user) } : {}),
    ...(features.on('registration') && approvals.attach(ctx).registration.on() ? { registration: await approvals.attach(ctx).registration.session(user) } : {}),
    ...(features.on('examTimetable') && approvals.attach(ctx).exams.on() ? { exams: await approvals.attach(ctx).exams.session(user) } : {}),
    ...(features.on('assistance') && approvals.attach(ctx).assistance.on() ? { assist: await approvals.attach(ctx).assistance.session(user) } : {}),
    ...(features.on('absences') && approvals.attach(ctx).absences.on() ? { absences: await approvals.attach(ctx).absences.session(user) } : {}),
    ...(features.on('graduation') && approvals.attach(ctx).graduation.on() ? { graduation: await approvals.attach(ctx).graduation.session(user) } : {}),
    ...(features.on('academicStanding') && approvals.attach(ctx).standing.on() ? { standing: await approvals.attach(ctx).standing.session(user) } : {}),
    ...(features.on('competency') && approvals.attach(ctx).competency.on() ? { competency: await approvals.attach(ctx).competency.session(user) } : {}),
    ...(features.on('classLists') && classLists(ctx).on() ? { classLists: await classLists(ctx).session(user) } : {}),
    ...(features.on('creditTransfer') && approvals.attach(ctx).transfer.on() ? { transfer: await approvals.attach(ctx).transfer.session(user) } : {}),
    ...(features.on('thesis') && approvals.attach(ctx).thesis.on() ? { thesis: await approvals.attach(ctx).thesis.session(user) } : {}),
    ...(features.on('integrity') && approvals.attach(ctx).integrity.on() ? { integrity: await approvals.attach(ctx).integrity.session(user) } : {}),
    ...(features.on('attendance') && attendance(ctx).on() ? { attendance: await attendance(ctx).session(user) } : {}),
    ...(features.on('assignments') && assignments(ctx).on() ? { assignments: await assignments(ctx).session(user) } : {}),
    ...(features.on('evaluation') && evaluation(ctx).on() ? { evaluation: await evaluation(ctx).session(user) } : {}),
    ...(features.on('advisors') && advisorsOf(ctx).on() ? { advisors: await advisorsOf(ctx).session(user) } : {}),
    ...(features.on('feedback') && feedback(ctx).on() ? { feedback: await feedback(ctx).session(user) } : {}),
    ...(features.on('issues') && issues(ctx).on() ? { issues: await issues(ctx).session(user) } : {}),
    ...(features.on('bookings') && bookings(ctx).on() ? { bookings: await bookings(ctx).session(user) } : {}),
    ...(features.on('fees') && fees(ctx).on() ? { fees: await fees(ctx).session(user) } : {}),
    ...(features.on('scholarships') && scholarships(ctx).on() ? { scholarships: await scholarships(ctx).session(user) } : {}),
    ...(features.on('activities') && activities(ctx).on() ? { activities: await activities(ctx).session(user) } : {}),
    ...(features.on('internships') && internships(ctx).on() ? { internships: await internships(ctx).session(user) } : {}),
    ...(features.on('accessLog') && accessLog(ctx).on() ? { accessLog: accessLog(ctx).session(user) } : {}),
    ...(features.on('announcements') && announcementsOf(ctx).on() ? { announcements: await announcementsOf(ctx).session(user) } : {}),
    ...(features.on('calendarFeeds') && calendarOf(ctx).on() ? { calendarFeeds: await calendarOf(ctx).session(user) } : {}),
    ...(features.on('dataQuality') && quality(ctx).on() ? { quality: quality(ctx).session(user) } : {}),
    ...(features.on('systemHealth') && health(ctx).on() ? { health: health(ctx).session(user) } : {}),
    ...(features.on('execDashboard') && dashboard(ctx).on() ? { dashboard: dashboard(ctx).session(user) } : {}),
    ...(features.on('privacy') && require('../lib/privacy').forCtx(ctx).on() ? { privacy: await require('../lib/privacy').forCtx(ctx).session(user) } : {}),
    ...(features.on('privacy') && require('../lib/privacy').forCtx(ctx).on() ? { legal: await require('../lib/privacy').forCtx(ctx).legalPublished().catch(() => []) } : {}),
    ...(features.on('retention') && retentionOf(ctx).on() ? { retention: retentionOf(ctx).session(user) } : {}),
    ...(demoGuard && demoGuard.refuses(user, 'POST', '/api/calendar/feeds') ? { calendarLocked: true } : {}),
    ...(demoGuard && demoGuard.refuses(user, 'POST', '/api/records/me/photo') ? { photoLocked: true } : {}),
    ...(features.on('dataExport') && !(demoGuard && demoGuard.refuses(user, 'POST', '/api/data-export/me')) && dataExportOf(ctx).session(user).use ? { dataExport: dataExportOf(ctx).session(user) } : {}),
    ...(features.on('statsExport') && statsOf(ctx).on() ? { stats: statsOf(ctx).session(user) } : {}),
    ...(features.on('integrations') && integrationsOf(ctx).on() ? { integrations: integrationsOf(ctx).session(user) } : {}),
    ...(features.on('backups') && backupsOf(ctx).on() ? { backups: backupsOf(ctx).session(user) } : {}),
    ...(features.on('admissions') && require('../lib/admissions/rounds').forCtx(ctx).on() ? { admissions: require('../lib/admissions/rounds').forCtx(ctx).session(user) } : {}),
    ...(require('../lib/admissions/review').forCtx(ctx).on() ? { admissionsReview: require('../lib/admissions/review').forCtx(ctx).session(user) } : {}),
    ...(features.on('admissions') && require('../lib/admissions/enrol').forCtx(ctx).session(user) ? { admissionsEnrol: require('../lib/admissions/enrol').forCtx(ctx).session(user) } : {}),
    ...(await attention(ctx).session(user)),
    user: publicUser(user, orgTree()),
    canSetAvatar: features.on('avatars') && typeof db.setUserAvatar === 'function' && !avatarByRecord(features, access, user),
    canChangePassword: Boolean(user.passwordHash) && typeof db.updateUser === 'function',
    canLinkSso: features.on('sso') && isSsoConfigured(settings) && !user.ssoSubject && typeof db.findUserBySsoSubject === 'function' && typeof db.updateUser === 'function',
    twoFactorRequired: access.twoFactorRequired(user),
    needsTwoFactorSetup: access.needsTwoFactorSetup(user),
    // What this account may do (server/lib/access.js). Screens only use it to show or hide things;
    // the server checks every call again.
    permissions: access.permissions(user),
    home: access.homePath(user), // this role's own start page
    // Signed out after this many minutes without use (0 = never): the page warns a little before.
    idleMinutes: access.idleMinutes(user),
    staffFaculties: access.can(user, 'staff.requests') ? (user.staffFaculties || null) : undefined,
    ...(protectedHolds && protectedHolds.viewFor(user) ? { hold: protectedHolds.viewFor(user) } : {}),
    ...(demoGuard && demoGuard.isProtected(user) ? { demoAccount: true, demoPassword: samplePasswordOf(user), canTryPasskeys: demoGuard.canTryPasskeys(user), canChangePassword: false, canSetAvatar: false, canLinkSso: false } : {}),
    ...(demoGuard && demoGuard.adminReadOnly(user) ? { demoReadOnly: true, canChangePassword: false, canSetAvatar: false, canLinkSso: false } : {}),
  }), { feature: 'accounts' });

  /**
   * From the timetable (server/lib/timetable.js): canAskTeacher, someone this account can ask to sign its own
   * requests; teaches (teachers only), a section they teach this term. The screens leave out what would be empty.
   */
  async function reachOf(user) {
    const asks = access.can(user, 'requests.own') && signing();
    const teacher = access.can(user, 'sign.requests');
    if (!asks && !teacher) return { canAskTeacher: false };
    const reach = await tt.timetableReach(db, settings, user, access.is);
    return { canAskTeacher: asks && reach.canAsk, ...(teacher ? { teaches: reach.teaches && features.on('timetable') } : {}) };
  }

  return { flush: saved.flush };
}

module.exports = { register };
