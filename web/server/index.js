// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
if (require.main === module) require('./lib/server-log').useServerLog();
const { ROOT } = require('./lib/config');
const { loadSecretsEnv, copyHistory } = require('./lib/settings');

// Secrets first, so everything below sees them in process.env.
const envState = loadSecretsEnv(ROOT);

const { loadConfig } = require('./lib/config');
const { createDb } = require('./db');
const { createSessionStore } = require('./lib/session');
const { openDbSessionStore, supportsDbSessions } = require('./lib/session-db');
const { keepLinksInDb, supportsDbLinks } = require('./lib/reset-links');
const { shareAttempts, supportsAttempts } = require('./lib/attempts');
const { shareSteps, supportsSteps } = require('./lib/signin-steps');
const { noticeProcess, supportsProcesses } = require('./lib/processes');
const { createSharedState, supportsSharedState } = require('./lib/shared-state');
const { createAuth } = require('./lib/auth');
const { createApiRouter } = require('./router');
const { HttpError, sendJson, redirect, readFormBody, dropBody, countEach, clientErrorHandler, bareHeaders, BARE_HEADERS } = require('./lib/http');
const { applySecurityHeaders, permissionsPolicy, clientIp, cspWith, assertSameSiteForm, writeRulesFrom, secureCookiesFrom, plainHttpTarget } = require('./lib/security');
const { createDenialLog, isDenial, isHeldBack, codeShown } = require('./lib/denial-log');
const { pageOf } = require('./lib/urls');
const { isPoolBusy } = require('./db/pool');
const { createTurnstile } = require('./lib/turnstile');
const { safeJoin, sendFile, sendText } = require('./lib/static');
const { withAssetVersions, IMMUTABLE } = require('./lib/asset-version');
const { createAppFiles } = require('./lib/app-files');
const { buildBrandCss } = require('./lib/branding');
const { createFileStore, dropCancelledFiles } = require('./lib/uploads');
const { createUploadQuota } = require('./lib/upload-quota');
const { createAccess } = require('./lib/access');
const { migrateAtStart } = require('./lib/org-migrate');
const { migrateSiteTextAtStart } = require('./lib/site-migrate');
const { everyText } = require('./lib/site-text');
const { migrateAcademicsAtStart } = require('./lib/academics/migrate');
const { initSigning } = require('./lib/signing');
const approvals = require('./lib/approvals');
const { migrateRecordsAtStart } = require('./lib/records/migrate');
const { migrateGradesAtStart } = require('./lib/grades/migrate');
const { migrateRegistryAtStart } = require('./lib/registration/migrate');
const { migrateAdmissionsAtStart } = require('./lib/admissions/migrate');
const { createAdmissionsDb } = require('./db/admissions');
const admissionsGate = require('./lib/admissions');
const applyAccess = require('./lib/admissions/applicants');
const { initVault, startKeys, startRecordsKey } = require('./lib/vault');
const { verifyPassword } = require('./lib/password');
const { createSiteFiles, publicView, bannerInfo } = require('./lib/landing');
const landingPage = require('./lib/landing-page');
const { renderSitemap } = require('./lib/sitemap-page');
const privacyFor = require('./lib/privacy').forCtx;
const legal = require('./lib/legal');
const { legalHtml } = require('./lib/legal/page');
const admissionsApply = require('./lib/admissions/apply');
const { parseCookies } = require('./lib/http');
const { publicBranding } = require('./lib/branding');
const { createSitePages, normalizeSettings: normalizeSiteSettings, categoryList } = require('./lib/site-pages');
const { createFacultySites } = require('./lib/faculty-sites');
const { createSiteMedia } = require('./lib/site-media');
const { createSiteSync, supported: siteSyncSupported } = require('./lib/site-sync');
const { blocksText } = require('./lib/blocks');
const { sendMedia } = require('./lib/static');
const { renderErrorPage, wantsHtml } = require('./lib/error-page');
const { withCreditYears } = require('./lib/credit');
const { DEMO_LOGINS, isLive, positionOf } = require('./lib/demo-accounts');
const { logText } = require('./lib/log-text');
const { errorText, copyServerLog } = require('./lib/server-log');
const { createLogForward, targetOf: logTarget } = require('./lib/log-forward');
const { listenTls, renewListener } = require('./lib/tls-peer');
const { serve, requestIdOf } = require('./lib/request-context');
const { createCspReports, PLACE: CSP_REPORTS } = require('./lib/csp-reports');
const { withLeavingNotice } = require('./lib/leaving-notice');
const { refusePlainDb } = require('./lib/db-transport');
const { refuseUnsafeLive } = require('./lib/live-guard');
const { createOwnHosts, SYSTEM, SHARED } = require('./lib/own-hosts');
const { createMailer } = require('./lib/mailer');
const { createMailNotices } = require('./lib/mail-notices');
const { createNetwork, actsAsAdmin } = require('./lib/network');
const { createMessages, forPublic } = require('./lib/messages');
const contactPages = require('./lib/contact-pages');
const { jsonFileOf, markRunning, unmarkRunning, runningServer } = require('./lib/running-server');
const { keepDataPrivate } = require('./lib/owner-only');
const { isAppClient, isPublicPage } = require('./lib/app-client');
const { linksOf, LINKS_PATH } = require('./lib/android-app');
const { createFeatures } = require('./lib/features');
const languages = require('./lib/languages');
const { isPasskeyReady } = require('./api/passkey');
const { isSsoReady } = require('./api/sso');
const siteMode = require('./lib/site-mode');
const { useProofSet, useProofAccess } = require('./lib/proof');
const { createSiteHost } = require('./lib/site-host');
const { closeSiteParts } = require('./lib/site-close');
const { startSealUpgrade } = require('./lib/seal-upgrade');
const { sealOlderText } = require('./lib/sealed-only');
const { createDemoGuard } = require('./lib/demo-guard');
const { withDemoBanner } = require('./lib/demo-banner');
const { withAppLook, withHomeScreen } = require('./lib/app-look');
const { SIGN, SIGN_PATH } = require('./lib/app-client');
const { createProtectedHolds } = require('./lib/protected-holds');
const { createSecondAdmin } = require('./lib/second-admin');
const { isStrict } = require('./lib/strict-mode');
const firstPaint = require('./lib/first-paint');
const rolePages = require('./lib/role-pages');
const { createPageText } = require('./lib/page-text');

// The contact pages of the university website (server/lib/contact-pages.js) and the kind of message each sends.
const CONTACT_PAGES = { '/contact': 'contact', '/qa': 'qa', '/feedback': 'feedback' };
// Public pages that are there only while the front page or the university pages are on (see publicPages).
const GATED_PAGES = ['/news', '/programs', '/units', ...Object.keys(CONTACT_PAGES), '/sitemap'];
// App pages whose forms carry the bot check (server/lib/turnstile.js) when it is set up.
const BOT_VIEWS = new Set(['forgot', 'intern-evaluate', 'apply']);
const PAGE_PART = /\.(?:css|js|mjs|json|map|webmanifest|woff2|svg|png|jpe?g|webp|webm|ico)$/i;
const isForPrograms = (pathname) => pathname.startsWith('/api/') || pathname.startsWith('/i18n/') || pathname.startsWith('/.well-known/') || PAGE_PART.test(pathname);
const hiddenFrom = (viewer) => Object.assign(new HttpError(404, 'not_found'), { refused: Boolean(viewer) });
const NEXT_MAX = 2000;
const DEMO_MAX_SESSIONS = 5000;
const VISITOR_LEFT = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ECONNRESET', 'EPIPE']);
const CRASH = { requestsMs: 5000, closeMs: 10000, allMs: 20000, most: 10 };
const MESSAGE_FIELDS = ['name', 'firstName', 'lastName', 'email', 'phone', 'subject', 'body', 'category'];

/** Start-up warnings for an installation that still has try-out settings. */
async function warnAboutTryOutSetup(db, settings) {
  const open = [];
  for (const [login, password] of DEMO_LOGINS) {
    const user = await db.findUserByLogin(login).catch(() => null);
    if (user && user.active !== false && user.passwordHash && (await verifyPassword(password, user.passwordHash))) open.push(login);
  }
  const live = isLive(settings);
  if (open.length) {
    console.warn(`[warning] Demo accounts with public passwords are still on: ${open.join(', ')}.`);
    console.warn(live
      ? '          This is a live site, so nobody can sign in with those passwords. Delete the accounts, and create your admin with npm run create-admin.'
      : '          Fine for trying it out. Before real use: delete them, and create your admin with npm run create-admin.');
  }
  if (live && db.name === 'json') console.warn('[warning] The json database is for trying it out only. Use PostgreSQL for real students (see README).');
}

/**
 * Screen routes. `auth: true` pages send signed-out visitors to /login;
 * `needs` is the permission (server/lib/access.js) without which the visitor goes to /home.
 */
const PAGES = {
  '/login': { view: 'login', auth: false, title: 'login.pageTitle' },
  // Anyone may check a document the university issued, signed in or not.
  '/verify': { view: 'verify', auth: false, open: true, title: 'verify.pageTitle', feature: 'verify' },
  '/forgot': { view: 'forgot', auth: false, title: 'forgot.pageTitle' },
  '/reset': { view: 'forgot', auth: false, title: 'forgot.resetTitle' },
  '/invite': { view: 'forgot', auth: false, title: 'invite.pageTitle' },
  '/home': { view: 'home', auth: true, title: 'home.pageTitle' },
  '/hub': { view: 'hub', auth: true, title: 'hub.pageTitle', feature: ['documents', 'requests'] },
  '/request': { view: 'request', auth: true, title: 'req.pageTitle', feature: 'requests' },
  '/status': { view: 'status', auth: true, title: 'status.pageTitle', feature: 'requests' },
  '/profile': { view: 'profile', auth: true, title: 'profile.pageTitle' },
  '/sign-ins': { view: 'sign-ins', auth: true, title: 'signins.pageTitle', feature: 'signInStats' },
  '/inbox': { view: 'inbox', auth: true, title: 'inbox.pageTitle', feature: 'workflow' },
  '/academics': { view: 'academics', auth: true, title: 'academics.pageTitle', feature: 'academics' },
  '/class-timetable': { view: 'class-timetable', auth: true, title: 'classtime.pageTitle', feature: 'academics' },
  '/teaching-timetables': { view: 'teaching-timetables', auth: true, title: 'teachtime.pageTitle', feature: 'academics' },
  '/grades': { view: 'grades', auth: true, students: true, title: 'gradepage.pageTitle', feature: 'grades' },
  '/console': { view: 'admin', auth: true, needs: ['admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org'], title: 'admin.pageTitle' },
  '/staff': { view: 'staff', auth: true, needs: ['staff.requests', 'staff.content', 'announcements.post'], title: 'staff.pageTitle', feature: ['requests', 'announcements', 'documents'] },
  '/sign': { view: 'sign', auth: true, needs: 'sign.requests', title: 'sign.pageTitle', feature: 'signatures' },
  '/teacher': { view: 'teacher', auth: true, needs: 'sign.requests', title: 'teacher.pageTitle', feature: 'signatures' },
  // Faculty staff see only their faculties' pages there; the university pages need site.edit (api/site.js).
  '/grade-entry': { view: 'grade-entry', auth: true, needs: 'grades.enter', title: 'gradestaff.entryTitle', feature: 'grades' },
  '/grade-office': { view: 'grade-office', auth: true, needs: ['grades.review', 'grades.approve', 'grades.manage', 'grades.view'], title: 'gradestaff.officeTitle', feature: 'grades' },
  '/registration': { view: 'registration', auth: true, students: true, title: 'registration.pageTitle', feature: 'registration' },
  '/registration-office': { view: 'registration-office', auth: true, needs: ['registration.manage', 'registration.approve'], title: 'registration.officeTitle', feature: 'registration' },
  '/exam-office': { view: 'exam-office', auth: true, needs: ['exams.manage', 'exams.approve'], title: 'exams.officeTitle', feature: 'examTimetable' },
  '/assistance': { view: 'assistance', auth: true, title: 'assist.pageTitle', feature: 'assistance' },
  '/absences': { view: 'absences', auth: true, title: 'absences.pageTitle', feature: 'absences' },
  '/graduation': { view: 'graduation', auth: true, title: 'graduation.pageTitle', feature: 'graduation' },
  '/standing': { view: 'standing', auth: true, needs: 'standing.manage', title: 'standing.pageTitle', feature: 'academicStanding' },
  '/competency': { view: 'competency', auth: true, title: 'competency.pageTitle', feature: 'competency' },
  '/class-lists': { view: 'class-lists', auth: true, title: 'classlists.pageTitle', feature: 'classLists' },
  '/credit-transfer': { view: 'credit-transfer', auth: true, title: 'transfer.pageTitle', feature: 'creditTransfer' },
  '/thesis': { view: 'thesis', auth: true, title: 'thesis.pageTitle', feature: 'thesis' },
  '/integrity': { view: 'integrity', auth: true, title: 'integrity.pageTitle', feature: 'integrity' },
  '/attendance': { view: 'attendance', auth: true, title: 'attendance.pageTitle', feature: 'attendance' },
  '/attend': { view: 'attend', auth: true, title: 'attendance.checkInTitle', feature: 'attendance' },
  '/assignments': { view: 'assignments', auth: true, title: 'assignments.pageTitle', feature: 'assignments' },
  '/issues': { view: 'issues', auth: true, title: 'issues.pageTitle', feature: 'issues' },
  '/issues-office': { view: 'issues-office', auth: true, needs: ['issues.handle', 'issues.manage'], title: 'issues.officeTitle', feature: 'issues' },
  '/evaluation': { view: 'evaluation', auth: true, title: 'evaluation.pageTitle', feature: 'evaluation' },
  '/evaluation-office': { view: 'evaluation-office', auth: true, needs: ['evaluation.manage', 'evaluation.view'], title: 'evaluation.officeTitle', feature: 'evaluation' },
  '/advisor': { view: 'advisor', auth: true, students: true, title: 'advisors.myTitle', feature: 'advisors' },
  '/advisees': { view: 'advisees', auth: true, title: 'advisors.pageTitle', feature: 'advisors' },
  '/feedback-send': { view: 'feedback', auth: true, title: 'feedback.pageTitle', feature: 'feedback' },
  '/feedback-office': { view: 'feedback-office', auth: true, needs: 'feedback.manage', title: 'feedback.officeTitle', feature: 'feedback' },
  '/bookings': { view: 'bookings', auth: true, title: 'bookings.pageTitle', feature: 'bookings' },
  '/bookings-office': { view: 'bookings-office', auth: true, needs: 'bookings.manage', title: 'bookings.officeTitle', feature: 'bookings' },
  '/fees': { view: 'fees', auth: true, students: true, title: 'fees.pageTitle', feature: 'fees' },
  '/fees-office': { view: 'fees-office', auth: true, needs: ['fees.view', 'fees.collect', 'fees.confirm', 'fees.manage'], title: 'fees.officeTitle', feature: 'fees' },
  '/scholarships': { view: 'scholarships', auth: true, students: true, title: 'scholarships.pageTitle', feature: 'scholarships' },
  '/scholarships-office': { view: 'scholarships-office', auth: true, needs: ['scholarships.manage', 'scholarships.review', 'scholarships.award'], title: 'scholarships.officeTitle', feature: 'scholarships' },
  '/activities': { view: 'activities', auth: true, title: 'activities.pageTitle', feature: 'activities' },
  '/activities-office': { view: 'activities-office', auth: true, needs: ['activities.checkin', 'activities.manage'], title: 'activities.officeTitle', feature: 'activities', camera: true },
  '/internships': { view: 'internships', auth: true, title: 'internships.pageTitle', feature: 'internships' },
  '/internships-office': { view: 'internships-office', auth: true, needs: ['internships.manage', 'internships.supervise'], title: 'internships.officeTitle', feature: 'internships' },
  '/privacy': { view: 'privacy', auth: true, title: 'privacy.nav', feature: ['accessLog', 'privacy', 'retention', 'dataExport'] },
  '/privacy-office': { view: 'privacy-office', auth: true, needs: 'privacy.manage', title: 'privacy.navOffice', feature: ['privacy', 'retention'] },
  '/privacy-notice': { view: 'privacy-notice', auth: false, open: true, title: 'privacy.public.title', feature: 'privacy', legal: 'privacy' },
  '/terms': { view: 'privacy-notice', auth: false, open: true, title: 'legal.terms.title', feature: 'privacy', legal: 'terms' },
  '/cookies': { view: 'privacy-notice', auth: false, open: true, title: 'legal.cookies.title', feature: 'privacy', legal: 'cookies' },
  '/access-log': { view: 'access-log', auth: true, needs: 'access.audit', title: 'accesslog.pageTitle', feature: 'accessLog' },
  '/announcements': { view: 'announcements', auth: true, title: 'announcements.pageTitle', feature: 'announcements' },
  '/calendar-links': { view: 'calendar-links', auth: true, title: 'calendar.pageTitle', feature: 'calendarFeeds' },
  '/data-quality': { view: 'data-quality', auth: true, needs: 'quality.view', title: 'quality.pageTitle', feature: 'dataQuality' },
  '/system-health': { view: 'system-health', auth: true, needs: 'admin.health', title: 'health.pageTitle', feature: 'systemHealth' },
  '/dashboard': { view: 'dashboard', auth: true, needs: ['dashboard.view', 'admin.settings'], title: 'dashboard.pageTitle', feature: 'execDashboard' },
  '/stats-export': { view: 'stats-export', auth: true, needs: ['stats.export', 'stats.manage'], title: 'stats.pageTitle', feature: 'statsExport' },
  '/integrations': { view: 'integrations', auth: true, needs: 'admin.integrations', title: 'integrations.pageTitle', feature: 'integrations' },
  '/backups': { view: 'backups', auth: true, needs: 'admin.backups', title: 'backups.pageTitle', feature: 'backups' },
  '/admissions-office': { view: 'admissions-office', auth: true, needs: ['admissions.manage', 'admissions.view', 'admissions.review', 'admissions.decide', 'admissions.enrol'], title: 'admissions.office.title', feature: 'admissions' },
  '/intern-evaluate': { view: 'intern-evaluate', auth: false, open: true, title: 'internships.evaluateTitle', feature: 'internships', noReferrer: true },
  '/record': { view: 'record', auth: true, title: 'records.pageTitle', feature: 'studentRecords' },
  '/certificates': { view: 'certificates', auth: true, needs: 'docgen.issue', title: 'docgen.page.title', feature: 'docgen' },
  '/site': { view: 'site', auth: true, needs: (on) => (on('facultySites') ? 'faculty.site' : 'site.edit'), title: 'siteEdit.pageTitle', feature: 'website' },
  '/site-mode': { view: 'site-mode', auth: false, open: true, title: 'sitemode.pageTitle', siteMode: true },
  '/apply': { view: 'apply', auth: false, open: true, title: 'apply.pageTitle', feature: 'admissions', noReferrer: true },
  '/apply/me': { view: 'apply', auth: false, open: true, title: 'apply.meTitle', feature: 'admissions', noReferrer: true },
  '/apply/round/:code': { view: 'apply', auth: false, open: true, title: 'apply.roundTitle', feature: 'admissions', noReferrer: true },
  '/apply/form/:id': { view: 'apply', auth: false, open: true, title: 'apply.formTitle', feature: 'admissions', noReferrer: true },
  '/apply/result/:id': { view: 'apply', auth: false, open: true, title: 'apply.resultTitle', feature: 'admissions', noReferrer: true },
};

async function openSite(mode = 'real', siteHost = null) {
  const opened = [];
  try {
    return await buildSite(mode, siteHost, opened);
  } catch (err) {
    for (const stop of opened.reverse()) {
      try {
        await stop();
      } catch (failed) {
        console.warn(`[site-mode] closing what the ${mode} data set had opened: ${failed.message}`);
      }
    }
    throw err;
  }
}

async function openAdmissionsDb(config, mode, live = false) {
  try {
    const url = config.database.adapter === 'postgres' ? siteMode.admissionsDbUrl(mode) : '';
    if (url) refusePlainDb(url, config.database.postgres || {}, { live, label: 'admissions database' });
    return await createAdmissionsDb(config, { mode });
  } catch (err) {
    console.warn(`[admissions] the admissions database is not open (${err.code || err.message}); admissions stay off`);
    return null;
  }
}

async function buildSite(mode, siteHost, opened) {
  const config = loadConfig();
  const demo = mode === 'demo';
  const dataSet = siteMode.paths(mode, config);
  const settings = siteMode.settingsFor(mode, { appConfig: config.app, envState });
  const severalProcesses = !demo && siteMode.dbConfig(mode, config.database).adapter === 'postgres';
  if (severalProcesses) settings.follow();
  const siteEnv = siteMode.envFor(mode);
  const features = createFeatures({ settings, env: siteEnv });
  const moved = features.start();
  if (Object.keys(moved).length) console.log(`[features] old switches moved to Admin → Systems: ${Object.entries(moved).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ')}`);
  const langStart = languages.start(settings, { envState, oldDefault: config.branding.locale });
  if (langStart) console.log(`[languages] ${langStart.existing ? 'kept the earlier default language' : 'new installation, default language'}: ${langStart.default} (Admin → Systems → Languages)`);
  const publicDir = path.join(config.root, 'public');
  const viewsDir = path.join(config.root, 'views');
  const liveSite = !demo && isLive(settings);
  if (config.database.adapter === 'postgres') {
    const chosen = siteMode.dbConfig(mode, config.database);
    refusePlainDb((chosen.postgres || {}).url || siteMode.realDbUrl(config.database), config.database.postgres || {}, { live: liveSite });
  }
  if (liveSite) refuseUnsafeLive({ env: process.env, app: config.app, settings });
  const db = await createDb(siteMode.dbConfig(mode, config.database), { root: config.root });
  useProofSet(db, mode);
  opened.push(async () => {
    if (typeof db.close === 'function') await db.close();
  });
  // Saved in the private folder (hashes only), so a restart or a dev reload does not sign people out.
  const protectedIds = new Set(demo ? (siteMode.manifestOf() || { accounts: [] }).accounts : []);
  const sessionFile = path.join(settings.privateDir, 'sessions.json');
  const sessions = !demo && siteMode.dbConfig(mode, config.database).adapter === 'postgres' && supportsDbSessions(db)
    ? await openDbSessionStore({ db, ttlHours: config.app.session.ttlHours || 8, privateDir: settings.privateDir, importFile: config.app.session.persist === false ? '' : sessionFile })
    : createSessionStore({
      ttlHours: config.app.session.ttlHours || 8,
      file: config.app.session.persist === false ? '' : sessionFile,
      sharedAccount: demo ? (userId) => protectedIds.has(userId) : null,
      ...(demo ? { maxTotal: DEMO_MAX_SESSIONS } : {}),
    });
  opened.push(() => sessions.close());
  if (severalProcesses && supportsDbLinks(db)) opened.push(await keepLinksInDb(settings, db));
  if (severalProcesses && supportsAttempts(db)) opened.push(await shareAttempts(db, { privateDir: settings.privateDir }));
  if (severalProcesses && supportsAttempts(db) && supportsSteps(db)) opened.push(shareSteps(db));
  const unnotice = severalProcesses && supportsProcesses(db) ? await noticeProcess(db) : null;
  if (unnotice) opened.push(unnotice);
  const admissionsDb = features.locked('admissions') ? null : await openAdmissionsDb(config, mode, liveSite);
  if (admissionsDb) opened.push(() => admissionsDb.close());
  const secureCookies = () => secureCookiesFrom(settings, config.app.server);
  const access = demo
    ? createAccess(config.app, { features, lockedPermissions: siteMode.DEMO_LOCKED_PERMISSIONS, twoFactorExempt: (u) => protectedIds.has(u.id) })
    : createAccess(config.app, { features, twoFactorEveryone: () => ((settings.get().auth || {}).twoFactor || {}).everyone === true });
  useProofAccess(db, access);
  const quickTry = [];
  const demoGuard = demo ? createDemoGuard({ access, protectedIds: [...protectedIds], quickTry, ...siteMode.demoLimits(), dirs: [dataSet.uploads, dataSet.site, dataSet.forms] }) : null;
  let freshState = async () => {};
  const fresh = () => freshState();
  const auth = createAuth({
    db, sessions, secureCookies, idleMinutes: (user) => access.idleMinutes(user), fresh, sameDevice: (config.app.session || {}).sameDevice !== false,
    onOtherDevice: (req, user, { from, seen }) => settings.audit({
      action: 'session_other_device', name: `${user.studentId}: ${from} → ${seen}`, by: user.id, byName: user.name, ip: clientIp(req, Boolean(config.app.server.trustProxy)),
    }),
  });
  const denials = createDenialLog({ audit: (entry) => settings.audit(entry), maxSignedOut: 20 });
  const countHeldBack = countEach('of people who are not signed in that were held back');
  const cspReports = createCspReports();
  const ownHosts = createOwnHosts({ app: config.app, settings });
  for (const problem of ownHosts.problems()) console.warn(`[config] ${problem.text} Until then that part stays at the address of the system.`);
  const hostNames = (req) => [req.headers.host, ...[(settings.get().site || {}).publicUrl, ...ownHosts.origins()].map((address) => (URL.parse(String(address || '')) || {}).host)].filter(Boolean);
  const originAt = (req, area) => (ownHosts.split() ? ownHosts.originAt(area) : landingPage.originFor(req, (settings.get().site || {}).publicUrl, (settings.get().server || {}).allowedOrigins));
  // Attached files live outside public/ (default data/uploads; move with SCX_UPLOAD_DIR).
  const uploads = createFileStore(dataSet.uploads);
  uploads.quota = createUploadQuota({ db, uploads });
  const jsonFile = jsonFileOf(siteMode.dbConfig(mode, config.database), config.root);
  keepDataPrivate([jsonFile && path.dirname(jsonFile), uploads.dir], { root: config.root });
  uploads.legacyFiles().then((list) => {
    if (list.length) console.warn(`[uploads] ${list.length} file(s) are from before the per-person folders. Stop the server and run: npm run uploads:organize`);
  });
  dropCancelledFiles(db, uploads).then((n) => {
    if (n) console.log(`[uploads] ${n} file(s) of cancelled requests were deleted`);
  }, (err) => console.warn(`[uploads] could not delete the files of cancelled requests: ${err.message}`));
  await startKeys({ settings, db, uploadsDir: uploads.dir });
  initVault(settings); // keys for encrypting uploads and two-step secrets
  await startRecordsKey({ settings, db });
  await sealOlderText({ db, settings });
  initSigning(settings);
  // University pages (/edu, faculty sites, front page banners): public files in data/site (move with SCX_SITE_DIR).
  // With PostgreSQL the database holds them and the folder is a copy made at start-up (see lib/site-sync.js).
  const siteDir = dataSet.site;
  const siteSync = siteSyncSupported(db) ? createSiteSync({ db, siteDir, settings }) : null;
  if (siteSync) {
    opened.push(() => siteSync.stop());
    const r = await siteSync.restore();
    if (r.first) console.log('[site-db] database has no /edu pages yet: importing them from the site folder');
    else if (r.restored || r.removed) console.log(`[site-db] site folder updated from the database (${r.restored} written, ${r.removed} removed)`);
  }
  const siteText = await migrateSiteTextAtStart({ siteDir, backupDir: dataSet.backups, backup: !demo, siteSync });
  if (siteText.moved) console.log(`[site] ${siteText.moved} page(s) of the ${mode} data set now keep their text by language${siteText.backup ? ` (copy before the change: ${siteText.backup})` : ''}`);
  const siteFiles = createSiteFiles(siteDir);
  const sitePages = createSitePages(siteDir, { renumber: !siteText.stopped });
  const facultySites = createFacultySites(siteDir);
  if (siteSync) {
    const sent = await siteSync.pushAll();
    if (sent) console.log(`[site-db] ${sent} file(s) saved to the database`);
    siteSync.wrap({ sitePages, facultySites, siteFiles });
  }
  await migrateAtStart({ db, config, settings, sites: facultySites.list(), jsonFile, backup: !demo });
  await access.reload(db);
  await migrateAcademicsAtStart({ db, config, settings, access, jsonFile, backup: !demo });
  await legal.migrateLegalAtStart({ db, mode: demo ? 'demo' : 'real', audit: (entry) => settings.audit(entry) })
    .catch((err) => console.error(`[legal] the legal documents were not brought up to date: ${err.message}`));
  if (demoGuard) {
    for (const [who, login] of Object.entries(siteMode.QUICK_TRY)) {
      const person = await db.findUserByLogin(login);
      if (person && demoGuard.quickTryAllowed(person)) quickTry.push(who);
    }
    for (const person of protectedIds.size ? await db.listUsers({ active: true, limit: 100000 }) : []) {
      const position = positionOf(person);
      if (quickTry.includes(position) && demoGuard.quickTryAllowed(person) && !demoGuard.adminReadOnly(person)) demoGuard.addQuickTryPerson(position, person.id);
    }
  }
  const siteMedia = createSiteMedia({ sitePages, facultySites, settings });
  const swept = siteMedia.sweep();
  if (swept) console.log(`[site] ${swept} file(s) no page uses any more were removed`);
  // Email (optional, SCX_SMTP_URL): notices to students and teachers, "forgot password".
  const onDrop = ({ to, bounces, reason }) => settings.audit({
    action: reason === 'refused' ? 'mail_notice_refused' : reason === 'evicted' ? 'mail_notice_evicted' : reason === 'full' ? 'mail_notice_not_queued' : reason === 'expired' ? 'mail_notice_expired' : 'mail_notice_dropped',
    name: bounces ? `${to} (${bounces})` : to,
    by: 'system',
    byName: 'system',
  });
  const mailer = demo ? createMailer(siteEnv, { onlyDomain: siteMode.demoEmailDomain(), onDrop }) : createMailer(process.env, { queueFile: path.join(settings.privateDir, 'mail-queue.json'), onDrop });
  if (mailer.enabled) console.log('[mail] email is on');
  const mail = createMailNotices({ mailer, settings, branding: config.branding, access, features });
  if (demo) mail.passwordResetReady = () => false;
  const protectedHolds = createProtectedHolds({ db, settings, access, mail, demoGuard, supportEmail: config.branding.supportEmail || '' });
  await protectedHolds.load();
  access.useHolds(protectedHolds.heldUntil);
  const secondAdmin = createSecondAdmin({ db, settings, access, mail, enabled: !demo, strict: isStrict(), heldUntil: protectedHolds.heldUntil });
  if (severalProcesses && supportsSharedState(db)) freshState = createSharedState({ db, settings, access, holds: protectedHolds });
  features.ready('passkey', () => isPasskeyReady(db, settings));
  features.ready('sso', () => isSsoReady(settings));
  const siteSettings = () => normalizeSiteSettings(settings.get().sitePages);
  // Messages from the contact pages: the API (with JavaScript) and the plain forms below share one set of limits.
  const network = createNetwork({ settings });
  // Bot check on public forms (optional, SCX_TURNSTILE_*): off, and nothing of it shown, without both keys.
  const turnstile = createTurnstile(siteEnv, { siteUrls: () => [...writeRulesFrom(settings).allowedOrigins, ...ownHosts.origins()] });
  if (turnstile.enabled) console.log('[turnstile] bot check is on');
  const messages = createMessages({ db, settings, mail, network, siteSettings, security: config.app.security, turnstile });
  const apiCtx = { db, auth, config, settings, features, uploads, access, siteFiles, sitePages, facultySites, mail, network, messages, turnstile, secureCookies, siteMedia, formsDir: dataSet.forms, siteHost, siteMode: mode, demoGuard, protectedHolds, secondAdmin, admissionsDb, fresh, ownHosts };
  features.ready('admissions', () => admissionsGate.forCtx(apiCtx).ready());
  const api = createApiRouter(apiCtx);
  await approvals.startUp(apiCtx);
  await migrateRecordsAtStart({ db, config, settings, access, records: approvals.attach(apiCtx).records, jsonFile, backup: !demo })
    .catch((err) => console.warn(`[records] could not make the student records or grant their rights: ${err.message}`));
  await migrateGradesAtStart({ db, settings, access });
  await migrateRegistryAtStart({ db, settings, access });
  await migrateAdmissionsAtStart({ db, settings, access, on: () => admissionsGate.forCtx(apiCtx).on() });
  const brandCss = buildBrandCss(config.branding);
  const dictionaries = landingPage.createDictionaries(publicDir);
  const pageText = createPageText({ publicDir, viewsDir, dictionaries });
  const appFiles = createAppFiles({ publicDir, brandCss });
  /** Published faculty and unit websites, for the /programs and /units cards. */
  const directory = (site) => facultySites.list().filter((x) => x.published).map((f) => ({
    kind: f.kind, name: f.faculty, url: `/${site.folder}/${f.code}/`, cover: f.cover ? `/media/${f.code}/${f.cover}` : '', aiPictures: Boolean(f.cover) && f.aiPictures === true,
  }));
  if (!demo) warnAboutTryOutSetup(db, settings).catch(() => {});
  const banner = (given, lang, user = null) => {
    const html = isStrict() ? withLeavingNotice(given, dictionaries(lang)) : given;
    return demo ? withDemoBanner(html, dictionaries(lang), { viewOnly: demoGuard.adminReadOnly(user) }) : html;
  };

  /**
   * The public pages that exist right now. Each depends on the front page (and its news switch) or the
   * university pages being on; with both off, /news and /programs are not found.
   */
  function publicPages() {
    const view = publicView(settings.get().landing);
    const pages = new Set();
    if (view.enabled) pages.add('/programs');
    if (view.enabled && view.news.enabled && features.on('announcements') && require('./lib/announcements').supported(db)) pages.add('/news');
    if (siteSettings().enabled) {
      pages.add('/news');
      pages.add('/programs');
      if (features.on('facultySites')) pages.add('/units');
      if (features.on('messages')) Object.keys(CONTACT_PAGES).forEach((p) => pages.add(p));
    }
    if (view.enabled || siteSettings().enabled) pages.add('/sitemap');
    return pages;
  }

  async function privacyNoticeLive() {
    return legalLive('privacy');
  }

  async function legalDoc(kind, audience = 'everyone') {
    if (!features.on('privacy')) return null;
    const x = privacyFor(apiCtx);
    if (!x.on()) return null;
    return x.publicNotice(audience || 'everyone', kind).catch(() => null);
  }

  async function legalLive(kind) {
    return Boolean(await legalDoc(kind));
  }

  async function legalPages() {
    const out = [];
    for (const kind of legal.KINDS) if (await legalLive(kind)) out.push(legal.PAGES[kind]);
    return out;
  }

  async function applyOpen() {
    if (!admissionsGate.forCtx(apiCtx).on()) return false;
    return admissionsApply.listRounds(apiCtx, { limit: 1 }).then((r) => r.total > 0, () => false);
  }

  async function openPages() {
    const [docs, apply] = await Promise.all([legalPages(), applyOpen()]);
    return [...docs, ...(apply ? ['/apply'] : []), ...(features.on('verify') ? ['/verify'] : [])];
  }

  async function sendSitemap(req, res, url) {
    const site = siteSettings();
    const view = publicView(settings.get().landing);
    const live = publicPages();
    const home = sitePages.get('index');
    const main = [
      ...(view.enabled ? ['/'] : []),
      ...(site.enabled && !(home && !home.published) ? [`/${site.folder}/`] : []),
      ...['/news', '/programs', '/units'].filter((p) => live.has(p)),
    ];
    const contact = Object.keys(CONTACT_PAGES).filter((p) => live.has(p));
    const services = await openPages();
    const sites = site.enabled && features.on('facultySites') ? facultySites.list().filter((f) => f.published) : [];
    return await sendPublic(req, res, url, (options) => renderSitemap({ ...options, site: site.enabled ? site : null, links: { main, contact, services }, sites }));
  }
  /** Whether a link on a public page leads to a page: another site, an app page, or a public page that is on. */
  function linkLive(url) {
    if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return true;
    const pathname = pageOf(url);
    const site = siteSettings();
    if (pathname === `/${site.folder}` || pathname.startsWith(`/${site.folder}/`)) return site.enabled && sitePathLive(site, pathname.slice(site.folder.length + 2));
    return !GATED_PAGES.includes(pathname) || publicPages().has(pathname);
  }

  function sitePathLive(site, rest) {
    if (rest === '') {
      const home = sitePages.get('index');
      return !(home && !home.published);
    }
    if (rest === 'search' || rest === 'posts') return true;
    const facultyAt = /^([a-z][a-z0-9-]{1,29})(?:\/([^/]*))?$/.exec(rest);
    const faculty = facultyAt ? facultySites.get(facultyAt[1]) : null;
    if (faculty) {
      if (!features.on('facultySites') || !faculty.published) return false;
      const sub = facultyAt[2] || '';
      return !sub || sub === 'index' || sub === 'index.html' || faculty.pages.some((p) => p.id === sub && p.published);
    }
    const post = rest !== 'index' ? sitePages.get(rest) || sitePages.get(sitePages.movedTo(rest) || '') : null;
    return Boolean(post && post.published);
  }

  /**
   * Sends an app page (views/*.html) with the browser tab title and page language already right for the
   * visitor ("Sign in · Scholaryx"), so the tab is correct before the page's script arrives.
   */
  const phoneLanguage = (req) => (isAppClient(req) ? req.headers['accept-language'] : '');

  async function sendView(req, res, url, page, user = null) {
    if (user) res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const file = path.join(viewsDir, `${page.view}.html`);
    let html = await require('node:fs/promises').readFile(file, 'utf8');
    if (page.view === 'login') html = rolePages.withLegalLinks(rolePages.withNoticeLink(html, await privacyNoticeLive()), (await legalPages()).map((p) => p.slice(1)));
    if (page.view === 'profile' && user) html = rolePages.withIdLabel(html, access.is.student(user));
    const { lang } = landingPage.pickLang(url, parseCookies(req.headers.cookie), settings, user, phoneLanguage(req));
    const dict = dictionaries(lang);
    const appName = config.branding.appName || 'Scholaryx';
    let docTitle = '';
    if (page.legal) {
      const found = await legalDoc(page.legal, url.searchParams.get('audience'));
      const zone = privacyFor(apiCtx).timezone();
      html = legalHtml(html.replace('<body class="pn-page">', `<body class="pn-page" data-legal="${page.legal}">`), {
        found, lang, dict, contact: page.legal !== 'terms', formatDate: (iso) => languages.formatDate(iso, { lang, timeZone: zone }),
      });
      if (found) docTitle = (found.notice.title && (found.notice.title[lang] || found.notice.title.en || found.notice.title.th)) || '';
    }
    const title = docTitle ? `${docTitle} · ${appName}` : page.title && dict[page.title] ? `${dict[page.title]} · ${appName}` : appName;
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    // "Forgot password" may show the bot check (when set up): its script and frame are allowed there.
    if (turnstile.enabled && BOT_VIEWS.has(page.view)) res.setHeader('Content-Security-Policy', cspWith({ frames: [turnstile.origin], scripts: [turnstile.origin] }));
    // The sign-in screens' logo leads to the university website, or the public front page when only that is on;
    // with neither, it is not a link at all.
    const inApp = isAppClient(req);
    if (html.includes('data-site-home')) {
      const site = siteSettings();
      const home = inApp ? '' : site.enabled ? `/${site.folder}/` : publicView(settings.get().landing).enabled ? '/' : '';
      html = home
        ? html.replace(/(<a class="(?:auth__home|pn-brand|ap-back)" )href="[^"]*" data-site-home/, `$1href="${esc(home)}"`)
        : html.replace(/<a class="auth__home"[^>]*>(<img [^>]*>)<\/a>/, '$1').replace(/\s*<a class="ap-back"[^>]*>[^<]*<\/a>/, '').replace(/ data-site-home/, '');
    }
    if (dict['langpolish.loginDescription']) html = html.replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${esc(dict['langpolish.loginDescription'])}">`);
    html = firstPaint.withModules(firstPaint.withFonts(firstPaint.withText(html, dict), lang), publicDir);
    if (!inApp && !page.auth) html = firstPaint.withOldBrowserNote(html, dict);
    html = firstPaint.withHold(firstPaint.withLoadingSheet(firstPaint.withInstitution(html, publicBranding(config.branding), lang)), page.view);
    if (page.view === 'login') {
      html = firstPaint.loginParts(html, {
        passkey: isPasskeyReady(db, settings),
        passwordReset: Boolean(mail && mail.passwordResetReady()) && typeof db.updateUser === 'function',
        notice: await privacyNoticeLive().catch(() => false),
        demo: Boolean(demoGuard && demoGuard.quickTryRoles().length),
      });
    }
    html = firstPaint.withEarlyData(html, { text: pageText.addressOf(page.view, lang), fetches: inApp ? [] : ['/api/branding', ...(page.auth ? ['/api/me', ...firstPaint.pageData(page.view)] : [])] });
    if (page.view === 'hub') {
      const categories = await db.listCategories().catch(() => null);
      if (categories) html = firstPaint.hubParts(html, { categories, dict, lang, defaultLang: languages.defaultLang(settings), query: url.searchParams });
    }
    html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`).replace(/<html lang="[a-z]{2}"/, `<html lang="${lang}"${inApp ? ' data-app' : ''}${inApp && config.app.androidApp ? ' data-app-links' : ''} data-langs="${languages.enabled(settings).join(' ')}"`);
    html = inApp ? withAppLook(html, publicDir) : withHomeScreen(html);
    html = withCreditYears(banner(html, lang, user));
    if (page.camera) res.setHeader('Permissions-Policy', permissionsPolicy(['camera']));
    if (page.siteMode) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (page.noReferrer) {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    return await sendText(req, res, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Language': lang,
    }, inApp ? appFiles.pin(withAssetVersions(html, publicDir)) : withAssetVersions(html, publicDir));
  }

  const allowedOn = (page, user) => {
    const needs = typeof page.needs === 'function' ? page.needs(features.on) : page.needs;
    return !needs || [].concat(needs).some((p) => access.can(user, p));
  };
  apiCtx.mayOpen = (user, href) => {
    const page = PAGES[String(href).split(/[?#]/)[0]];
    return !page || allowedOn(page, user);
  };

  /** Sends a server-made public page in the visitor's language (and remembers a language picked with ?lang=). */
  async function sendPublic(req, res, url, build, { frames = [], status = 200, bot = false, preview = false } = {}) {
    // Only a page that shows a map (a faculty page) may hold frames, and only from these origins; a page with a
    // bot check (a contact form, when Turnstile is set up) may also run its script and show its frame.
    const withBot = bot && turnstile.enabled;
    const allFrames = withBot ? [...frames, turnstile.origin] : frames;
    if (allFrames.length) res.setHeader('Content-Security-Policy', cspWith({ frames: allFrames, scripts: withBot ? [turnstile.origin] : [] }));
    const s = settings.get();
    const defaultLang = languages.defaultLang(settings);
    const { lang, fromQuery } = landingPage.pickLang(url, parseCookies(req.headers.cookie), settings);
    const built = await build({
      view: publicView(s.landing),
      branding: publicBranding(config.branding),
      lang,
      dict: dictionaries(lang),
      origin: originAt(req, 'website'),
      defaultLang,
      langs: languages.enabled(settings),
      year: new Date().getFullYear(),
      query: url.searchParams, // the language links keep a search, a category or a page number
      linkLive, // a button to a page that is off is left out
      legal: await legalPages(),
      demo,
    });
    const html = withAssetVersions(banner(built, lang), publicDir);
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Language': lang,
      'Cache-Control': preview ? 'private, no-store' : 'no-cache',
      Vary: 'Cookie, User-Agent',
    };
    // The app pages read the same choice, so this cookie is not HttpOnly (it only holds "th" or "en").
    if (fromQuery) languages.rememberChoice(res, lang, secureCookies());
    return await sendText(req, res, status, headers, html);
  }

  /**
   * One of the contact pages, with its form in `form` ({ values, errors, wait }) after a failed send, or empty
   * (with "thank you" after ?sent=1). Each showing gets a fresh signed time stamp for its form.
   */
  async function sendContactPage(req, res, url, kind, form = null, status = 200) {
    const site = siteSettings();
    const { contact } = site;
    const state = { values: {}, errors: {}, wait: 0, ...(form || {}), sent: !form && url.searchParams.get('sent') === '1', token: messages.formToken(kind), turnstile: turnstile.siteKey, demo: Boolean(demoGuard) };
    if (kind === 'contact') {
      const units = facultySites.list().filter((f) => f.published).map((f) => contactPages.unitOf(site, f));
      return await sendPublic(req, res, url, (options) => contactPages.renderContact({ ...options, site, contact, units, form: state }),
        { frames: contact.map ? ['https://www.google.com'] : [], status, bot: true });
    }
    if (kind === 'qa') {
      const total = (await db.countMessages({ kind: 'qa', published: true })).total;
      const pages = Math.max(1, Math.ceil(total / contactPages.QA_PER_PAGE));
      const asked = /^[1-9]\d{0,3}$/.test(url.searchParams.get('page') || '') ? Number(url.searchParams.get('page')) : 1;
      const page = Math.min(asked, pages);
      const published = (await db.listMessages({ kind: 'qa', published: true, limit: contactPages.QA_PER_PAGE, offset: (page - 1) * contactPages.QA_PER_PAGE })).map(forPublic);
      return await sendPublic(req, res, url, (options) => contactPages.renderQa({ ...options, site, contact, form: state, published, page, pages }), { status, bot: true });
    }
    return await sendPublic(req, res, url, (options) => contactPages.renderFeedback({ ...options, site, form: state }), { status, bot: true });
  }

  const noted = new WeakSet();
  async function noteRefusal(req, err) {
    const heldBack = isHeldBack(err);
    if (noted.has(err) || !(heldBack || isDenial(err))) return;
    noted.add(err);
    const who = await auth.currentUser(req).catch(() => null);
    if (heldBack && !who) {
      countHeldBack(`${err.status} ${codeShown(err)}`);
      return;
    }
    denials.record({
      ip: clientIp(req, Boolean(config.app.server.trustProxy)),
      method: req.method,
      path: req.url.split('?')[0],
      code: codeShown(err),
      by: who && who.id,
      byName: who && who.name,
    });
  }

  /**
   * A contact form sent without JavaScript: checked like the API's writes (this site only, see
   * assertSameSiteForm), then either "thank you" (303 to the page with ?sent=1) or the page again with what
   * the visitor typed and what to fix.
   */
  async function receiveContactForm(req, res, url, kind) {
    try {
      assertSameSiteForm(req, ownHosts.writeRules(req));
      if (demoGuard) {
        demoGuard.before({ method: req.method, pathname: url.pathname, user: await auth.currentUser(req) });
        demoGuard.takeWrite(req.method, url.pathname, clientIp(req, Boolean(config.app.server.trustProxy)));
      }
    } catch (err) {
      err.close = dropBody(req); // refused before reading: the body is dropped first, see dropBody
      throw err;
    }
    const input = await readFormBody(req);
    try {
      await messages.submit(kind, demoGuard ? demoGuard.sample(url.pathname, input).body : input, { ip: clientIp(req, Boolean(config.app.server.trustProxy)), typed: demoGuard ? input : null });
    } catch (err) {
      if (err instanceof HttpError) await noteRefusal(req, err);
      const values = Object.fromEntries(MESSAGE_FIELDS.filter((k) => typeof input[k] === 'string').map((k) => [k, input[k].slice(0, 4000)]));
      if (err.status === 400 && err.fields) return sendContactPage(req, res, url, kind, { values, errors: err.fields }, 400);
      if (err.status === 429) {
        res.setHeader('Retry-After', String(err.retryAfter));
        return sendContactPage(req, res, url, kind, { values, wait: err.retryAfter }, 429);
      }
      throw err;
    }
    const lang = languages.isEnabled(url.searchParams.get('lang'), settings) ? `lang=${url.searchParams.get('lang')}&` : '';
    return redirect(res, `${url.pathname}?${lang}sent=1#ct-${kind}-done`, 303);
  }

  const placeOptions = () => {
    const site = siteSettings();
    return { folder: site.enabled ? site.folder : '', isPage: (pathname) => Boolean(PAGES[pathname]) };
  };

  function addressAt(req, area, url) {
    const chosen = url.searchParams.has('lang') ? '' : languages.cookieOf(req.headers.cookie);
    const lang = chosen && languages.isEnabled(chosen, settings) ? `${url.search ? '&' : '?'}lang=${chosen}` : '';
    return `${ownHosts.originAt(area)}${url.pathname}${url.search}${lang}`;
  }

  async function elsewhere(req, url) {
    if (!ownHosts.split()) return null;
    const { pathname } = url;
    const reads = req.method === 'GET' || req.method === 'HEAD';
    const here = ownHosts.areaOf(req);
    if (pathname === '/' && reads) {
      const front = publicView(settings.get().landing).enabled;
      const site = siteSettings();
      if (here === 'apply' && !admissionsGate.gone(apiCtx)) return { to: '/apply' };
      if (here === 'website' && !front && site.enabled) return { to: `/${site.folder}/` };
      if (!front) return here === SYSTEM ? null : { to: addressAt(req, SYSTEM, url) };
    }
    const home = ownHosts.homeOf(req.method, pathname, placeOptions());
    if (home === SHARED || home === here) return null;
    if (pathname.startsWith('/api/') || !reads) return { refused: true };
    if (here === SYSTEM && home === 'website') {
      if (isAppClient(req)) return null;
      if (!linkLive(pathname) && (await auth.currentUser(req))) return null;
    }
    return { to: addressAt(req, home, url) };
  }

  async function editorOf(req) {
    const viewer = await auth.currentUser(req);
    if (!viewer || viewer.mustChangePassword || access.needsTwoFactorSetup(viewer)) return null;
    if (actsAsAdmin(access, viewer) && !network.adminAllowed(clientIp(req, Boolean(config.app.server.trustProxy)))) return null;
    return viewer;
  }

  const handle = (req, res) => serve(req, demo ? '' : clientIp(req, Boolean(config.app.server.trustProxy)), () => respond(req, res));

  const respond = async (req, res) => {
    settings.refresh();
    applySecurityHeaders(res, { secureCookies: secureCookies() });
    try {
      const url = URL.parse(req.url, 'http://localhost');
      if (!url) {
        const err = new HttpError(400, 'bad_request'); // an address that cannot be read (such as "//") is not a server error
        err.close = dropBody(req);
        throw err;
      }
      const { pathname } = url;
      if (!url.searchParams.has('lang') && wantsHtml(req, pathname)) languages.carryChoice(req, res, secureCookies());

      const httpsTarget = plainHttpTarget(req, url, ownHosts.split() ? ownHosts.originAt(ownHosts.areaOf(req)) : (settings.get().site || {}).publicUrl, config.app.server.trustProxy);
      if (httpsTarget) {
        if (dropBody(req)) res.setHeader('Connection', 'close');
        if (!isForPrograms(pathname) && (req.method === 'GET' || req.method === 'HEAD')) return redirect(res, httpsTarget, 308);
        throw new HttpError(403, 'use_https');
      }

      const other = await elsewhere(req, url);
      if (other) {
        if (dropBody(req)) res.setHeader('Connection', 'close');
        if (other.refused) throw new HttpError(404, 'not_found');
        return redirect(res, other.to);
      }

      if (pathname.startsWith('/api/')) {
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        return await api.handle(req, res, url);
      }

      if (pathname === CSP_REPORTS && req.method === 'POST') {
        await cspReports.take(req, { ip: clientIp(req, Boolean(config.app.server.trustProxy)), hosts: hostNames(req) });
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        return res.end();
      }

      if (isAppClient(req) && !features.on('app') && !/\.[a-z0-9]{1,8}$/i.test(pathname)) {
        if (dropBody(req)) res.setHeader('Connection', 'close');
        res.setHeader('Vary', 'User-Agent, X-Scholaryx-App');
        throw new HttpError(403, 'app_disabled');
      }

      const contactForm = req.method === 'POST' && CONTACT_PAGES[pathname] && publicPages().has(pathname);

      if (isAppClient(req) && isPublicPage(pathname, siteSettings().folder) && (req.method === 'GET' || req.method === 'HEAD' || contactForm)) {
        if (dropBody(req)) res.setHeader('Connection', 'close');
        const viewer = await auth.currentUser(req);
        res.setHeader('Vary', 'User-Agent, X-Scholaryx-App');
        return redirect(res, viewer ? access.homePath(viewer) : '/login');
      }

      // The contact pages' forms post to the page itself (they work without JavaScript).
      if (contactForm) return await receiveContactForm(req, res, url, CONTACT_PAGES[pathname]);

      // No other page reads a body: one sent anyway is dropped (only up to a limit, see dropBody), and one
      // declared past that limit closes the connection after the answer.
      if (dropBody(req)) res.setHeader('Connection', 'close');

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const notAllowed = new HttpError(405, 'method_not_allowed');
        notAllowed.allow = CONTACT_PAGES[pathname] && publicPages().has(pathname) ? 'GET, HEAD, POST' : 'GET, HEAD';
        throw notAllowed;
      }

      if (pathname === SIGN_PATH) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify(SIGN));
      }

      if (pathname === LINKS_PATH && config.app.androidApp) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify(linksOf(config.app.androidApp)));
      }

      if (pathname === '/brand.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': appFiles.isBrand(url.search) ? IMMUTABLE : 'no-cache' });
        return res.end(req.method === 'HEAD' ? undefined : brandCss);
      }

      const pinned = appFiles.script(pathname);
      if (pinned && (await sendFile(req, res, pinned.file, { headers: pinned.headers, seen: pinned.seen }))) return undefined;

      // Pictures and clips of the university pages: public, named by content.
      // /media/<file> is the university's; /media/<faculty code>/<file> is that faculty's own folder.
      if (pathname.startsWith('/media/')) {
        if (!features.on('website')) throw new HttpError(404, 'not_found');
        const [first, second, extra] = pathname.slice(7).split('/');
        const file = extra !== undefined || (second !== undefined && !features.on('facultySites')) ? null : second !== undefined ? facultySites.mediaPath(first, second) : sitePages.mediaPath(first);
        if (!file) throw new HttpError(404, 'not_found');
        const inUse = second !== undefined ? siteMedia.facultyUsed(first, second) : siteMedia.siteUsed(first);
        if (!inUse) {
          const viewer = await editorOf(req);
          const owner = second !== undefined ? facultySites.get(first) : null;
          const editor = Boolean(viewer) && (owner
            ? access.canEditSite(viewer, owner)
            : second === undefined && access.can(viewer, 'site.edit'));
          if (!editor) throw hiddenFrom(viewer);
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        }
        if (!(await sendMedia(req, res, file, { cache: inUse ? undefined : 'private, no-store' }))) throw new HttpError(404, 'not_found');
        return undefined;
      }

      // The public pages (front page, news, faculties), made here as finished HTML (no JavaScript needed,
      // good for search engines). When the admin turns the front page off, "/" goes straight to sign-in
      // or home as before, and the other two are there only while the university pages are on (publicPages).
      // With the university pages on, /news is their list of every post (the same page as "See all"),
      // twelve at a time, filtered by ?cat= (a category) or ?pinned=1.
      // The university's offices, institutes, divisions and school, each with its own website.
      if (pathname === '/units' && publicPages().has('/units')) {
        const site = siteSettings();
        const all = directory(site);
        const groups = ['institute', 'division', 'school'].map((kind) => ({ kind, sites: all.filter((x) => x.kind === kind) }));
        return await sendPublic(req, res, url, (options) => landingPage.renderUnits({ ...options, site, groups }));
      }

      if (pathname === '/sitemap' && publicPages().has('/sitemap')) return await sendSitemap(req, res, url);

      // Contact us, questions and answers, and suggestions/complaints: they need the university pages' frame.
      if (CONTACT_PAGES[pathname] && publicPages().has(pathname)) return await sendContactPage(req, res, url, CONTACT_PAGES[pathname]);

      if (pathname === '/news' && siteSettings().enabled) {
        const site = siteSettings();
        const page = /^[1-9]\d{0,3}$/.test(url.searchParams.get('page') || '') ? Number(url.searchParams.get('page')) : 1;
        const category = categoryList([url.searchParams.get('cat') || ''])[0] || '';
        return await sendPublic(req, res, url, (options) => landingPage.renderSitePosts({
          ...options, site, posts: sitePages.list({ publishedOnly: true }), page, pinnedOnly: url.searchParams.get('pinned') === '1', category,
        }));
      }

      if (landingPage.PUBLIC_PATHS.includes(pathname)) {
        const view = publicView(settings.get().landing);
        if (pathname === '/' && !view.enabled) { const viewer = await auth.currentUser(req); return redirect(res, viewer ? access.homePath(viewer) : '/login'); }
        // /programs is there while the front page or the university pages are on (their menus lead to it).
        if (pathname !== '/' && !publicPages().has(pathname)) throw new HttpError(404, 'not_found');
        // /news and /programs wear the university pages' header and menu when those pages are on.
        const siteNow = siteSettings();
        const site = siteNow.enabled ? siteNow : null;
        return await sendPublic(req, res, url, async (options) => {
          if (pathname === '/news' && !(features.on('announcements') && require('./lib/announcements').supported(db))) return landingPage.renderNews({ ...options, site, announcements: [] });
          if (pathname === '/news') return landingPage.renderNews({ ...options, site, announcements: await db.listAnnouncements({ limit: 30, publicOnly: true, today: require('./lib/announcements').todayOf(settings) }) });
          if (pathname === '/programs') {
            const facultyPages = site && features.on('facultySites') ? directory(site).filter((x) => x.kind === 'faculty') : [];
            return landingPage.renderPrograms({ ...options, site, facultyPages });
          }
          return landingPage.renderLanding({ ...options, banners: bannerInfo(settings.get().landing) });
        });
      }

      // The university's own pages: /<folder>/ (home and posts list), /<folder>/<post>, /<folder>/search.
      const site = siteSettings();
      if (site.enabled && (pathname === `/${site.folder}` || pathname.startsWith(`/${site.folder}/`))) {
        if (pathname === `/${site.folder}`) return redirect(res, `/${site.folder}/${url.search}`);
        const rest = pathname.slice(site.folder.length + 2);
        if (rest === '') {
          const home = sitePages.get('index');
          const homeDraft = Boolean(home) && !home.published;
          if (homeDraft) {
            const viewer = await editorOf(req);
            if (!viewer || !access.can(viewer, 'site.edit')) throw hiddenFrom(viewer);
          }
          const homeMap = Boolean(home) && home.blocks.some((b) => b.type === 'map' && b.map);
          return await sendPublic(req, res, url, (options) => landingPage.renderSiteHome({
            ...options, site, home, posts: sitePages.list({ publishedOnly: true }).slice(0, 30),
          }), { frames: homeMap ? ['https://www.google.com'] : [], preview: homeDraft });
        }
        if (rest === 'search') {
          const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
          const needle = q.toLowerCase();
          const results = needle ? sitePages.list({ publishedOnly: true })
            .filter((p) => `${everyText(p.title)} ${p.categories.join(' ')} ${everyText(p.summary)} ${blocksText(p.blocks)}`.toLowerCase().includes(needle)).slice(0, 50) : [];
          return await sendPublic(req, res, url, (options) => landingPage.renderSiteSearch({ ...options, site, q, results }));
        }
        if (rest === 'posts') return redirect(res, `/news${url.search}`, 301); // one list of news, at /news
        // A faculty's own website: /<folder>/<code>/ (its home) and /<folder>/<code>/<n> (its pages).
        // What is not published yet only that faculty's editors can open.
        const facultyAt = /^([a-z][a-z0-9-]{1,29})(?:(\/)([^/]*))?$/.exec(rest);
        const faculty = facultyAt && features.on('facultySites') ? facultySites.get(facultyAt[1]) : null;
        if (faculty) {
          const base = `/${site.folder}/${faculty.code}/`;
          const sub = facultyAt[3] || '';
          if (!facultyAt[2] || sub === 'index' || sub === 'index.html') return redirect(res, `${base}${url.search}`, 301);
          const page = sub ? faculty.pages.find((p) => p.id === sub) : null;
          if (sub && !page) throw new HttpError(404, 'not_found');
          const preview = !faculty.published || (page && !page.published);
          if (preview) {
            const viewer = await editorOf(req);
            if (!viewer || !access.canEditSite(viewer, faculty)) throw hiddenFrom(viewer);
          }
          const hasMap = (page ? page.blocks : faculty.blocks).some((x) => x.type === 'map' && x.map);
          return await sendPublic(req, res, url, (options) => landingPage.renderFacultySite({ ...options, site, faculty, page, preview }), { frames: hasMap ? ['https://www.google.com'] : [], preview });
        }
        const post = rest !== 'index' ? sitePages.get(rest) : null;
        if (!post) {
          // A post made before numbering, under its old name: send the visitor to its number.
          const moved = sitePages.movedTo(rest);
          if (moved) return redirect(res, `/${site.folder}/${moved}${url.search}`, 301);
        }
        if (!post || !post.published) throw new HttpError(404, 'not_found');
        const views = req.method === 'GET'
          ? sitePages.views.hit(post.slug, clientIp(req, Boolean(config.app.server.trustProxy)), req.headers['user-agent'])
          : sitePages.views.get(post.slug);
        const postMap = post.blocks.some((b) => b.type === 'map' && b.map);
        return await sendPublic(req, res, url, (options) => landingPage.renderSitePost({ ...options, site, page: post, views }), { frames: postMap ? ['https://www.google.com'] : [] });
      }

      if (pathname === '/robots.txt' || pathname === '/sitemap.xml') {
        const here = ownHosts.areaOf(req);
        const origin = originAt(req, here);
        const defaultLang = languages.defaultLang(settings);
        const view = publicView(settings.get().landing);
        const live = publicPages();
        const where = placeOptions();
        const isHere = (p) => !ownHosts.split() || ownHosts.homeOf('GET', p, where) === here;
        const pages = [...GATED_PAGES.filter((p) => live.has(p)), ...(await openPages())].filter(isHere);
        const paths = [...(view.enabled ? ['/'] : []), ...pages.filter((p) => !(PAGES[p] && (PAGES[p].noReferrer || PAGES[p].siteMode)))].filter(isHere);
        const siteNow = siteSettings();
        const siteHere = siteNow.enabled && isHere(`/${siteNow.folder}/`);
        if (siteHere) {
          const siteHome = sitePages.get('index');
          paths.push(...(siteHome && !siteHome.published ? [] : [`/${siteNow.folder}/`]), ...facultySites.list().filter((f) => f.published && features.on('facultySites')).flatMap((f) => [`/${siteNow.folder}/${f.code}/`, ...f.pages.filter((p) => p.published).map((p) => `/${siteNow.folder}/${f.code}/${p.id}`)]),
            ...sitePages.list({ publishedOnly: true }).map((p) => `/${siteNow.folder}/${p.slug}`));
        }
        const body = pathname === '/robots.txt' ? landingPage.robotsTxt(origin, { folder: siteHere ? siteNow.folder : '', pages }) : landingPage.sitemapXml(origin, defaultLang, paths, languages.enabled(settings), { signIn: here === SYSTEM });
        res.writeHead(200, { 'Content-Type': pathname === '/robots.txt' ? 'text/plain; charset=utf-8' : 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }

      if (admissionsGate.isAdmissionsPage(pathname) && admissionsGate.gone(apiCtx)) throw new HttpError(404, 'not_found');
      const page = PAGES[pathname] || PAGES[applyAccess.pageKeyOf(pathname)];
      // "Forgot password" needs email: without it the page is not there at all (and no link leads to it).
      if (page && page.view === 'forgot' && !(mail.passwordResetReady() && typeof db.updateUser === 'function')) {
        return redirect(res, '/login');
      }
      if (page && page.feature && !features.on(page.feature)) throw new HttpError(404, 'not_found');
      if (page && page.legal && page.legal !== 'privacy' && !(await legalLive(page.legal))) throw new HttpError(404, 'not_found');
      if (page && page.siteMode && (!siteHost || siteMode.lockedMode())) throw new HttpError(404, 'not_found');
      if (page) {
        const user = page.view === 'login' && url.searchParams.get('app') === '1' ? null : await auth.currentUser(req);
        if (await applyAccess.pageRefused(apiCtx, req, pathname, user)) throw new HttpError(404, 'not_found');
        if (page.auth && !user) {
          const query = new URLSearchParams(auth.wasIdle(req) ? { reason: 'idle' } : {});
          if (pathname !== '/home') {
            const whole = `${pathname}${url.search}`;
            query.set('next', encodeURIComponent(whole).length <= NEXT_MAX ? whole : pathname);
          }
          return redirect(res, query.size ? `/login?${query}` : '/login');
        }
        if (!page.auth && !page.open && user) return redirect(res, access.homePath(user));
        if (user && user.mustChangePassword && pathname !== '/profile') return redirect(res, '/profile');
        if (user && access.needsTwoFactorSetup(user) && pathname !== '/profile') return redirect(res, '/profile');
        const needs = typeof page.needs === 'function' ? page.needs(features.on) : page.needs;
        if (needs && !(Array.isArray(needs) ? needs.some((p) => access.can(user, p)) : access.can(user, needs))) return redirect(res, access.homePath(user));
        if (rolePages.refusesNonStudent(page, user, access)) throw new HttpError(403, 'students_only');
        // The student start page is not the start page of other roles: each has its own.
        if (pathname === '/home' && access.homePath(user) !== '/home') return redirect(res, access.homePath(user));
        await sendView(req, res, url, page, user);
        return;
      }

      if (pathname.startsWith('/i18n/page/') && pageText.send(req, res, url)) return;
      const file = safeJoin(publicDir, pathname);
      if (file && (await sendFile(req, res, file))) return;
      throw new HttpError(404, 'not_found');
    } catch (caught) {
      const err = isPoolBusy(caught) ? dbBusy(caught) : caught;
      if (res.headersSent) {
        if (!(res.destroyed && err && VISITOR_LEFT.has(err.code))) console.error(`[server] error after the answer had begun, so it was cut off: ${errorText(err)}`);
        res.destroy();
        return;
      }
      if (err && err.close) res.setHeader('Connection', 'close'); // the rest of a too-large body is not read
      if (err instanceof HttpError) {
        await noteRefusal(req, err);
        if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
        if (err.status === 405 && err.allow) res.setHeader('Allow', err.allow);
        if (wantsHtml(req, pathOf(req))) return await sendErrorPage(req, res, err.status, { code: err.code, retryAfter: err.retryAfter });
        return sendJson(res, err.status, {
          error: err.code,
          ...(err.fields ? { fields: err.fields } : {}),
          ...(err.detail ? { detail: err.detail } : {}),
        });
      }
      // A reference ties what the visitor sees to this line in the server log, without showing any detail.
      const ref = requestIdOf(req);
      console.error(`[server] unexpected error (ref ${ref}): ${logText(err)}`);
      if (wantsHtml(req, pathOf(req))) return await sendErrorPage(req, res, 500, { ref });
      return sendJson(res, 500, { error: 'server_error', ref });
    }
  };

  let busySaidAt = -Infinity;
  function dbBusy(err) {
    if (Date.now() - busySaidAt >= 60000) {
      busySaidAt = Date.now();
      console.error(`[db] no connection to the database came free in time, so requests are answered 503 (said once a minute): ${err.message}`);
    }
    return Object.assign(new HttpError(503, 'try_again'), { retryAfter: 5, cause: err });
  }

  const pathOf = (req) => (URL.parse(req.url, 'http://localhost') || { pathname: '/' }).pathname;

  /** An error page for a person's browser, in their language (API calls keep getting JSON). */
  async function sendErrorPage(req, res, status, { code = '', retryAfter = 0, ref = '' } = {}) {
    const url = URL.parse(req.url, 'http://localhost') || new URL('http://localhost/');
    const viewer = await auth.currentUser(req).catch(() => null);
    const defaultLang = languages.defaultLang(settings);
    const langs = languages.enabled(settings);
    const { lang } = landingPage.pickLang(url, parseCookies(req.headers.cookie), settings, viewer, phoneLanguage(req));
    const signedIn = Boolean(viewer);
    const inApp = isAppClient(req);
    const site = inApp ? { enabled: false } : siteSettings();
    const s = settings.get();
    const words = dictionaries(lang);
    const dict = code === 'app_disabled'
      ? { ...words, 'error.403.title': words['features.appOff.title'], 'error.code.app_disabled': words['features.appOff.text'] }
      : words;
    const html = banner(renderErrorPage({
      status, code, lang, langs, dict, branding: publicBranding(config.branding), path: url.pathname, retryAfter, ref, signedIn,
      home: inApp ? (viewer ? access.homePath(viewer) : '/login') : viewer && code === 'students_only' ? access.homePath(viewer) : site.enabled ? `/${site.folder}/` : '/',
      // With the university pages on, the error wears their header and footer.
      site: site.enabled ? site : null,
      posts: site.enabled && status < 500 ? sitePages.list({ publishedOnly: true }).slice(0, 5) : [],
      pageOptions: {
        view: publicView(s.landing), origin: originAt(req, 'website'), defaultLang, langs, year: new Date().getFullYear(),
        legal: status < 500 ? await legalPages().catch(() => []) : [],
      },
    }), lang, viewer);
    return await sendText(req, res, status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Language': lang,
    }, withAssetVersions(html, publicDir));
  }

  const other = runningServer(jsonFile);
  if (other) console.warn(`[warning] Another Scholaryx server (process ${other.pid}, port ${other.port}) uses the same json database. Each overwrites the other's changes: stop one of them.`);
  if (siteHost) markRunning(jsonFile, { port: config.app.server.port });
  const flush = () => {
    sitePages.views.flush();
    denials.flush();
    api.flush();
  };
  const upgrade = startSealUpgrade({ db, settings, uploads });
  return {
    mode,
    db,
    settings,
    access,
    handle,
    flush,
    close() {
      return closeSiteParts({ jobs: apiCtx.jobs, flush, sessions, siteSync, privateDir: settings.privateDir, db, admissionsDb, unnotice, upgrade, unmark: () => unmarkRunning(jsonFile) });
    },
  };
}

function startLogCopy() {
  const to = logTarget();
  if (!to) return null;
  const copy = createLogForward(to);
  copyServerLog((level, line) => copy.send('server', level, line));
  copyHistory((line) => copy.send('history', 'info', line));
  return copy;
}

async function main() {
  const logCopy = startLogCopy();
  const config = loadConfig();
  const host = createSiteHost({ open: openSite, config, envState });
  host.markNote(config.app.server.port);
  // Ctrl+C, or a service manager stopping the server (SIGTERM): take no new requests, let the ones under way
  // finish (10 seconds at most), write the post view counts kept in memory, then stop. Before, the process
  // ended at once: an upload half saved, and the last views lost. A second Ctrl+C stops at once.
  let server = null;
  let stopping = false;
  const stop = (reason, { code = 0, requestsMs = 10000, closeMs = 60000 } = {}) => {
    if (stopping) process.exit(1);
    stopping = true;
    process.exitCode = code;
    console.log(`[server] ${reason}: finishing the requests under way, then stopping`);
    let ending = null;
    const done = () => {
      if (!ending) {
        ending = Promise.race([host.close(), new Promise((r) => setTimeout(r, closeMs).unref())])
          .catch((err) => console.error(`[server] closing the data set: ${err.message}`))
          .finally(async () => {
            host.flush();
            if (logCopy) await logCopy.close();
            process.exit(code);
          });
      }
      return ending;
    };
    if (!server) {
      done();
      return;
    }
    server.close(done);
    server.closeIdleConnections();
    setTimeout(() => {
      server.closeAllConnections();
      done();
    }, requestsMs).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  let crashes = 0;
  process.on('uncaughtException', (err) => {
    crashes += 1;
    console.error(`[crash] an error nobody caught: ${errorText(err)}`);
    if (!server || crashes >= CRASH.most) process.exit(1);
    if (crashes > 1) return;
    setTimeout(() => process.exit(1), CRASH.allMs).unref();
    stop('the state of the program is no longer certain, so it ends with code 1 for the service manager to start it again', { code: 1, ...CRASH });
  });
  const secure = listenTls();
  await host.start();
  if (stopping) return;
  const answer = (req, res) => {
    host.handle(req, res).catch((err) => {
      console.error(`[server] ${logText(err)}`);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500, { ...BARE_HEADERS, ...bareHeaders(), 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'server_error' }));
    });
  };
  server = secure ? https.createServer(secure, answer) : http.createServer(answer);
  if (secure) renewListener(server);
  server.on('clientError', clientErrorHandler());
  const { host: address, port } = config.app.server;
  server.once('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `[startup] Port ${port} is already in use (another Scholaryx still running?). Stop it, or start with another PORT.` : `[startup] ${err.message}`);
    process.exit(1);
  });
  server.listen(port, address, () => {
    const shown = address === '0.0.0.0' || address === '127.0.0.1' ? 'localhost' : address;
    const site = host.current();
    console.log(`Scholaryx is running on ${secure ? 'https' : 'http'}://${shown}:${port}  (database: ${site ? site.db.name : '-'}, data set: ${host.mode()})`);
    console.log(`Private settings and secrets: ${siteMode.privateRoot()}`);
  });

  // Last line of defence: a promise nobody waited for must not stop the whole server for everyone (Node ends the
  // process on an unhandled rejection by default). It is logged loudly so it gets fixed where it starts.
  process.on('unhandledRejection', (err) => {
    console.error(`[unhandled] ${logText(err)}`);
  });
}

main().catch((err) => {
  console.error(`[startup] ${err.message}`);
  process.exit(1);
});
