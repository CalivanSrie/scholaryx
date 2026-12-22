'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const vault = require('../lib/vault');
const { forCtx } = require('../lib/data-export');
const { registerJobs } = require('../lib/data-export/jobs');

const opt = { feature: 'dataExport' };

function register(route, ctx) {
  const { settings, auth, features } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    asks: createRateLimiter({ max: 5, windowMinutes: 60 }),
    downloads: createRateLimiter({ max: 10, windowMinutes: 60 }),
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
  const person = (x, user) => {
    if (!x.active(user)) throw new HttpError(404, 'not_found');
    return x;
  };
  const noStore = (res) => {
    if (res && typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
  };
  if (features && typeof features.ready === 'function') features.ready('dataExport', () => vault.hasKey('files'));
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('dataExport') && forCtx(ctx).on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/data-export/me', async ({ res, user }) => {
    const x = person(ready(), user);
    take('me', user);
    noStore(res);
    return x.me(user);
  }, opt);

  route('POST', '/api/data-export/me', async ({ res, user, body }) => {
    const x = person(ready(), user);
    take('asks', user, 'too_many_changes');
    noStore(res);
    const out = await x.request(user, body);
    if (out.created) res.statusCode = 201;
    return { export: out.export };
  }, opt);

  route('POST', '/api/data-export/me/:id/download', async ({ req, res, user, params, body }) => {
    const x = person(ready(), user);
    take('downloads', user);
    const file = await x.download(user, params.id, { prove: () => proof.prove(req, user, body || {}) });
    res.writeHead(200, downloadHeaders({ mime: 'application/zip', size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
  }, { ...opt, download: true });
}

module.exports = { register };
