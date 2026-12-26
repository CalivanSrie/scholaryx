'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { sendCsv } = require('../lib/csv');
const { forCtx } = require('../lib/metrics');
const { registerJobs } = require('../lib/metrics/jobs');

const opt = { feature: 'execDashboard' };
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 60, windowMinutes: 1 }),
    custom: createRateLimiter({ max: 20, windowMinutes: 60 }),
    exports: createRateLimiter({ max: 20, windowMinutes: 60 }),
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
  registerJobs(ctx);

  route('GET', '/api/dashboard', async ({ user, query }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user);
    return x.overview(user, query, { charted: true });
  }, opt);

  route('GET', '/api/dashboard/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/dashboard/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = plain(body);
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveConfig(next);
    settings.audit({ action: 'dashboard_settings_changed', name: `minCell=${next.minCell} retentionAfter=${next.retentionAfter.join(',')}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);

  route('GET', '/api/dashboard/metrics/:key.csv', async ({ user, params, query, res }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user);
    const p = await x.prepare(user, str(params.key, 80), query);
    take('exports', user);
    if (p.custom) take('custom', user, 'too_many_breakdowns');
    const answer = await x.detail(p);
    const { header, rows } = x.csvOf(answer);
    settings.audit({ action: 'dashboard_exported', name: `metric=${p.def.key} unit=${p.unitId} rows=${rows.length}`, by: user.id, byName: user.name });
    sendCsv(res, `${p.def.key.replace(/\./g, '-')}-${x.today()}.csv`, header, rows);
  }, opt);

  route('GET', '/api/dashboard/metrics/:key', async ({ user, params, query }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user);
    const p = await x.prepare(user, str(params.key, 80), query);
    if (p.custom) take('custom', user, 'too_many_breakdowns');
    return x.detail(p);
  }, opt);
}

module.exports = { register };
