'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/stats');
const { negotiate } = require('../lib/languages');

const opt = { feature: 'statsExport' };

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 60, windowMinutes: 1 }),
    previews: createRateLimiter({ max: 60, windowMinutes: 60 }),
    exports: createRateLimiter({ max: 10, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 30, windowMinutes: 60 }),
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
  const prover = (req, user, body) => () => proof.prove(req, user, { password: body && body.password, code: body && body.code });
  const send = (res, { body, mime, name }) => {
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': body.length,
      'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  };
  if (ctx.db && typeof ctx.db.saveStatsTemplate === 'function' && settings && typeof settings.getOverrides === 'function') {
    forCtx(ctx).ensureSeeded();
  }

  route('GET', '/api/stats/templates', async ({ user, query }) => {
    const x = ready();
    x.requireUser(user);
    take('reads', user);
    return x.list(user, query);
  }, opt);

  route('POST', '/api/stats/templates', async ({ req, user, body }) => {
    const x = ready();
    x.requireManager(user);
    take('writes', user, 'too_many_changes');
    return x.create(user, body, { prove: prover(req, user, body) });
  }, opt);

  route('POST', '/api/stats/templates/import', async ({ req, user, body }) => {
    const x = ready();
    x.requireManager(user);
    take('writes', user, 'too_many_changes');
    return x.importFile(user, body, { prove: prover(req, user, body) });
  }, opt);

  route('GET', '/api/stats/templates/:id/file', async ({ user, params, res }) => {
    const x = ready();
    x.requireUser(user);
    take('reads', user);
    const f = await x.file(user, params.id);
    send(res, { body: f.body, mime: 'application/json; charset=utf-8', name: f.name });
  }, opt);

  route('POST', '/api/stats/templates/:id/preview', async ({ user, params, body }) => {
    const x = ready();
    x.requireExporter(user);
    take('reads', user);
    const p = await x.prepare(user, params.id, body);
    take('previews', user, 'too_many_previews');
    return x.preview(p);
  }, opt);

  route('POST', '/api/stats/templates/:id/export', async ({ req, user, params, body, res }) => {
    const x = ready();
    x.requireExporter(user);
    const p = await x.prepare(user, params.id, body);
    take('exports', user, 'too_many_exports');
    const f = await x.produce(user, p, negotiate(req, settings, user));
    send(res, f);
  }, opt);

  route('GET', '/api/stats/templates/:id', async ({ user, params }) => {
    const x = ready();
    x.requireUser(user);
    take('reads', user);
    return x.one(user, params.id);
  }, opt);

  route('PUT', '/api/stats/templates/:id', async ({ req, user, params, body }) => {
    const x = ready();
    x.requireManager(user);
    take('writes', user, 'too_many_changes');
    return x.update(user, params.id, body, { prove: prover(req, user, body) });
  }, opt);

  route('GET', '/api/stats/runs', async ({ user, query }) => {
    const x = ready();
    x.requireExporter(user);
    take('reads', user);
    return x.runs(user, query);
  }, opt);
}

module.exports = { register };
