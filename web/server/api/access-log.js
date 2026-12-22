'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { sendCsv } = require('../lib/csv');
const { forCtx } = require('../lib/access-log');
const { registerJobs } = require('../lib/access-log/jobs');

const opt = { feature: 'accessLog' };

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    own: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 60, windowMinutes: 1 }),
    exports: createRateLimiter({ max: 10, windowMinutes: 60 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('accessLog') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/privacy/views', async ({ user, query }) => {
    const x = ready();
    take('own', user);
    return x.myViews(user, query);
  }, opt);

  route('GET', '/api/access-log', async ({ user, query }) => {
    const x = ready();
    if (!x.rights.audits(user)) throw new HttpError(403, 'forbidden');
    take('reads', user);
    return { ...(await x.office(user, query)), kinds: x.kindList() };
  }, opt);

  route('GET', '/api/access-log.csv', async ({ res, user, query }) => {
    const x = ready();
    if (!x.rights.audits(user)) throw new HttpError(403, 'forbidden');
    take('exports', user);
    const { rows, used } = await x.officeExport(user, query);
    settings.audit({ action: 'access_log_exported', name: `filters=${used.join(',') || 'none'} rows=${rows.length}`, by: user.id, byName: user.name });
    const roleText = (v) => (v.role ? v.role.en : '');
    sendCsv(res, `access-log-${x.today()}.csv`, ['at', 'what', 'kind', 'ref', 'subject_account', 'subject_name', 'viewer_kind', 'viewer_account', 'viewer_name', 'viewer_role'],
      rows.map((r) => [r.at, r.what, r.label.en, r.ref, r.subject.studentId, r.subject.name, r.viewer.kind, r.viewer.studentId || r.viewer.ref || '', r.viewer.name || '', roleText(r.viewer)]));
    return undefined;
  }, opt);

  route('GET', '/api/access-log/heavy', async ({ user, query }) => {
    const x = ready();
    if (!x.rights.audits(user)) throw new HttpError(403, 'forbidden');
    take('reads', user);
    return x.heavy(user, query);
  }, opt);

  route('GET', '/api/access-log/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.auditsRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/access-log/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.auditsRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings(next);
    settings.audit({ action: 'access_log_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
