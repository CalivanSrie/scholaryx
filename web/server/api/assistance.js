'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const approvals = require('../lib/approvals');

const opt = { feature: 'assistance' };
const WRITES_PER_HOUR = 30;
const READS_PER_MINUTE = 120;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_HOUR, windowMinutes: 60 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const assist = () => {
    const x = approvals.attach(ctx).assistance;
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  if (ctx.jobs && !ctx.jobs.has('assist.expire')) {
    ctx.jobs.every('assist.expire', { minutes: 1440, feature: 'assistance' }, () => {
      const x = approvals.attach(ctx).assistance;
      return x.on() ? x.expireDue() : { skipped: 'off' };
    });
  }

  route('GET', '/api/assistance/me', async ({ user }) => assist().me(user), opt);

  route('GET', '/api/assistance/me/views', async ({ user }) => assist().myViews(user), opt);

  route('POST', '/api/assistance/me/evidence', async ({ user, body }) => {
    const x = assist();
    take(writes, user, 'too_many_changes');
    return x.saveEvidence(user, body);
  }, { ...opt, upload: 'student' });

  route('POST', '/api/assistance/me/requests', async ({ req, res, user, body }) => {
    const x = assist();
    take(writes, user, 'too_many_changes');
    const out = await x.create(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/assistance/requests/:id/withdraw', async ({ user, params }) => {
    const x = assist();
    take(writes, user, 'too_many_changes');
    return x.withdraw(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/assistance/office', async ({ user, query }) => {
    const x = assist();
    take(reads, user, 'too_many_requests');
    return x.office(user, query);
  }, opt);

  route('GET', '/api/assistance/teaching', async ({ user }) => {
    const x = assist();
    take(reads, user, 'too_many_requests');
    return x.mySections(user);
  }, opt);

  route('GET', '/api/assistance/requests/:id', async ({ user, params }) => {
    const x = assist();
    take(reads, user, 'too_many_requests');
    const out = await x.view(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'assistance.request', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/assistance/requests/:id/evidence/:fileId', async ({ res, user, params }) => {
    const x = assist();
    take(reads, user, 'too_many_requests');
    const file = await x.evidence(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/assistance/sections/:sectionId', async ({ user, params }) => {
    const x = assist();
    take(reads, user, 'too_many_requests');
    return x.sectionView(user, str(params.sectionId, 80));
  }, opt);

  route('POST', '/api/assistance/requests/:id/end', async ({ req, user, params, body }) => {
    const x = assist();
    take(writes, user, 'too_many_changes');
    return x.end(user, str(params.id, 60), body, { prove: () => proof.prove(req, user, body) });
  }, opt);
}

module.exports = { register };
