'use strict';

const { HttpError } = require('../lib/http');
const { downloadHeaders } = require('../lib/uploads');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const enrol = require('../lib/admissions/enrol');
const exportsOf = require('../lib/admissions/exports');
const retention = require('../lib/admissions/retention');

const opt = { feature: 'admissions' };
const READS_PER_MINUTE = 120;
const REQUESTS_PER_HOUR = 60;
const APPLICANT_EXPORTS_PER_HOUR = 10;
const SUMMARY_EXPORTS_PER_HOUR = 30;

function register(route, ctx) {
  const { settings, auth } = ctx;
  const svc = enrol.forCtx(ctx);
  const out = exportsOf.forCtx(ctx);
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const requests = createRateLimiter({ max: REQUESTS_PER_HOUR, windowMinutes: 60 });
  const applicantExports = createRateLimiter({ max: APPLICANT_EXPORTS_PER_HOUR, windowMinutes: 60 });
  const summaryExports = createRateLimiter({ max: SUMMARY_EXPORTS_PER_HOUR, windowMinutes: 60 });
  const take = (limiter, user) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited('too_many_requests', wait);
  };
  const ready = () => {
    if (!svc.on()) throw new HttpError(404, 'not_found');
    return svc;
  };
  const send = (res, file) => {
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name }));
    res.end(file.buffer);
  };
  retention.forCtx(ctx).register(ctx.jobs);

  route('GET', '/api/admissions/enrol/rounds', async ({ user, query }) => {
    const x = ready();
    take(reads, user);
    return x.rounds(user, query);
  }, opt);

  route('GET', '/api/admissions/rounds/:id/enrol', async ({ user, params, query }) => {
    const x = ready();
    take(reads, user);
    return x.applications(user, params.id, query);
  }, opt);

  route('POST', '/api/admissions/rounds/:id/enrol', async ({ req, user, params, body }) => {
    const x = ready();
    if (!x.enrolReady() || !x.holds(user, x.RIGHT)) throw new HttpError(403, 'forbidden');
    if (x.mode() === 'demo') throw new HttpError(403, 'demo_locked');
    take(requests, user);
    return x.request(user, params.id, body, { prove: () => proof.prove(req, user, body || {}) });
  }, opt);

  route('GET', '/api/admissions/rounds/:id/summary', async ({ user, params }) => {
    ready();
    take(reads, user);
    return out.summary(user, params.id);
  }, opt);

  route('GET', '/api/admissions/rounds/:id/export.xlsx', async ({ user, params, query, res }) => {
    const x = ready();
    const kind = x.get(query, 'kind') || 'summary';
    if (!exportsOf.KINDS.includes(kind)) throw x.invalid({ kind: 'invalid' });
    const right = kind === 'summary' ? 'admissions.manage' : 'admissions.view';
    if (!x.holds(user, right)) throw new HttpError(403, 'forbidden');
    take(kind === 'summary' ? summaryExports : applicantExports, user);
    send(res, await out.exportXlsx(user, params.id, query));
    return undefined;
  }, { ...opt, download: true });
}

module.exports = { register };
