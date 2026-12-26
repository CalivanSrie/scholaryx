'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');
const S = require('../lib/grades/scale');

require('../lib/grades/imports');

const opt = { feature: 'grades' };
const WRITES_PER_MINUTE = 60;
const APPEALS_PER_HOUR = 10;
const READS_PER_MINUTE = 120;
const SEARCHES_PER_MINUTE = 60;

function register(route, ctx) {
  const { db, settings, auth, access } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_MINUTE, windowMinutes: 1 });
  const appeals = createRateLimiter({ max: APPEALS_PER_HOUR, windowMinutes: 60 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const searches = createRateLimiter({ max: SEARCHES_PER_MINUTE, windowMinutes: 1 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const grades = () => {
    const g = approvals.attach(ctx).grades;
    if (!g.on()) throw new HttpError(404, 'not_found');
    return g;
  };
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('grades') ? approvals.attach(ctx).grades.noticesFor(user, since) : []));
  const JOBS = [['grades.release', 15, 'releaseDue'], ['grades.remind', 1440, 'remindDue'], ['grades.incomplete', 1440, 'incompleteJob']];
  for (const [name, minutes, fn] of JOBS) {
    if (!ctx.jobs || ctx.jobs.has(name)) continue;
    ctx.jobs.every(name, { minutes, feature: 'grades' }, () => {
      const g = approvals.attach(ctx).grades;
      return g.on() ? g[fn]() : { skipped: 'off' };
    });
  }

  route('GET', '/api/grades/me', async ({ user }) => grades().me(user), opt);

  route('GET', '/api/grades/me/scores', async ({ user, query }) => grades().myScores(user, query), opt);

  route('GET', '/api/grades/me/plan', async ({ user }) => grades().myPlan(user), opt);

  route('GET', '/api/grades/me/views', async ({ user }) => grades().myViews(user), opt);

  route('POST', '/api/grades/me/appeals', async ({ res, user, body }) => {
    const g = grades();
    if (!g.isStudent(user)) throw new HttpError(403, 'forbidden');
    take(appeals, user, 'too_many_requests');
    const out = await g.appeal(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/grades/sections', async ({ user, query }) => grades().mySections(user, query), opt);

  route('GET', '/api/grades/sheets/:sectionId', async ({ user, params }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.view(user, params.sectionId);
  }, opt);

  route('PUT', '/api/grades/sheets/:sectionId', async ({ user, params, body }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    return g.update(user, params.sectionId, body);
  }, opt);

  route('PUT', '/api/grades/sheets/:sectionId/entries', async ({ user, params, body }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    return g.saveEntries(user, params.sectionId, body);
  }, opt);

  route('POST', '/api/grades/sheets/:sectionId/submit', async ({ req, res, user, params, body }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    const out = await g.submit(user, params.sectionId, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/grades/sheets/:sectionId/withdraw', async ({ user, params }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    return g.withdraw(user, params.sectionId);
  }, opt);

  route('POST', '/api/grades/changes', async ({ req, res, user, body }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    const out = await g.createChange(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('GET', '/api/grades/changes', async ({ user, query }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.listChanges(user, query);
  }, opt);

  route('GET', '/api/grades/changes/:id', async ({ user, params }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.changeView(user, params.id);
  }, opt);

  route('POST', '/api/grades/changes/:id/withdraw', async ({ user, params }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    return g.withdrawChange(user, params.id);
  }, opt);

  route('GET', '/api/grades/tracker', async ({ user, query }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.tracker(user, query);
  }, opt);

  route('POST', '/api/grades/tracker/remind', async ({ user, body }) => {
    const g = grades();
    take(writes, user, 'too_many_changes');
    return g.remind(user, body);
  }, opt);

  route('GET', '/api/grades/reports/distribution', async ({ user, query }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.distribution(user, query);
  }, opt);

  route('GET', '/api/grades/students', async ({ user, query }) => {
    const g = grades();
    take(searches, user, 'too_many_requests');
    return g.findStudents(user, query);
  }, opt);

  route('GET', '/api/grades/students/:userId', async ({ user, params }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.studentFor(user, params.userId);
  }, opt);

  route('GET', '/api/grades/audit', async ({ user, query }) => {
    const g = grades();
    take(reads, user, 'too_many_requests');
    return g.auditList(user, query);
  }, opt);

  const rootManager = (user) => access.can(user, 'grades.manage', { unitId: access.tree().rootId });

  route('GET', '/api/admin/grades/settings', async ({ user }) => {
    grades();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    return { settings: S.settingsOf(settings) };
  }, opt);

  route('POST', '/api/admin/grades/settings', async ({ req, user, body }) => {
    grades();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    take(writes, user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const current = S.settingsOf(settings);
    const next = S.readSettings(given, { current });
    await proof.prove(req, user, { password, code });
    S.saveSettings(settings, next);
    settings.audit({ action: 'grade_settings_changed', name: `scale ${next.scaleVersion}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
