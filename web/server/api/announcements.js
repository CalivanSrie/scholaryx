'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { sendCsv } = require('../lib/csv');
const { forCtx } = require('../lib/announcements');
const { registerJobs } = require('../lib/announcements/jobs');
const attention = require('../lib/attention');

const opt = { feature: 'announcements' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    list: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    posts: createRateLimiter({ max: 30, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    office: createRateLimiter({ max: 120, windowMinutes: 1 }),
    options: createRateLimiter({ max: 30, windowMinutes: 1 }),
    exports: createRateLimiter({ max: 10, windowMinutes: 10 }),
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
  const on = () => ctx.features.on('announcements') && forCtx(ctx).on();
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (on() ? forCtx(ctx).noticesFor(user, since) : []));
  (ctx.attentionSources = ctx.attentionSources || []).push(async (user) => (on() ? forCtx(ctx).attentionFor(user) : []));
  registerJobs(ctx);

  route('GET', '/api/announcements', async ({ user, query }) => {
    const x = ready();
    take('list', user);
    return x.mine(user, query);
  }, opt);

  route('GET', '/api/announcements/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.root(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/announcements/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.root(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('announcements', next);
    settings.audit({ action: 'announcements_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);

  route('GET', '/api/announcements/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.detail(user, str(params.id, 80));
  }, opt);

  route('POST', '/api/announcements/:id/read', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.markRead(user, str(params.id, 80));
  }, opt);

  route('POST', '/api/announcements/:id/ack', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    const out = await x.acknowledge(user, str(params.id, 80));
    attention.forCtx(ctx).forget(user.id);
    return out;
  }, opt);

  route('GET', '/api/staff/announcements', async ({ user, query }) => {
    const x = ready();
    take('office', user);
    return x.sentList(user, query);
  }, opt);

  route('GET', '/api/staff/announcements/audience-options', async ({ user, query }) => {
    const x = ready();
    take('options', user);
    return x.audienceOptions(user, query);
  }, opt);

  route('POST', '/api/staff/announcements/audience-count', async ({ user, body }) => {
    const x = ready();
    take('options', user);
    return x.audienceCount(user, body);
  }, opt);

  route('POST', '/api/staff/announcements', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.poster(user)) throw new HttpError(403, 'forbidden');
    take('posts', user, 'too_many_changes');
    const out = await x.createAnnouncement(user, body);
    res.statusCode = out.existing ? 200 : 201;
    return { announcement: out.announcement };
  }, opt);

  route('POST', '/api/staff/announcements/:id/withdraw', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.withdrawAnnouncement(user, str(params.id, 80), body);
  }, opt);

  route('POST', '/api/staff/announcements/:id/delete', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.deleteAnnouncement(user, str(params.id, 80), body);
  }, opt);

  route('GET', '/api/staff/announcements/:id/people', async ({ user, params, query }) => {
    const x = ready();
    take('office', user);
    return x.people(user, str(params.id, 80), query);
  }, opt);

  route('GET', '/api/staff/announcements/:id/people.csv', async ({ res, user, params, query }) => {
    const x = ready();
    take('exports', user);
    const { announcement, rows } = await x.peopleCsv(user, str(params.id, 80), query);
    sendCsv(res, `announcement-${announcement.id.replace(/[^\w-]/g, '').slice(0, 48)}.csv`, ['account_number', 'name', 'unit', 'read_at', 'acknowledged_at'],
      rows.map((p) => [p.studentId, p.name, p.unit, p.readAt || '', p.ackAt || '']));
    return undefined;
  }, { ...opt, download: true });

  route('POST', '/api/staff/announcements/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.updateAnnouncement(user, str(params.id, 80), body);
  }, opt);
}

module.exports = { register };
