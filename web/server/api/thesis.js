'use strict';

const { HttpError, str } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');

const opt = { feature: 'thesis' };
const WRITES_PER_MINUTE = 30;
const READS_PER_MINUTE = 120;

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_MINUTE, windowMinutes: 1 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const take = (limiter, user, code = 'too_many_requests') => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const thesis = () => {
    const t = approvals.attach(ctx).thesis;
    if (!t.on()) throw new HttpError(404, 'not_found');
    return t;
  };

  route('GET', '/api/thesis/me', async ({ user }) => thesis().me(user), opt);

  route('GET', '/api/thesis/me/events', async ({ user }) => thesis().myEvents(user), opt);

  route('POST', '/api/thesis/me', async ({ res, user, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    const out = await t.propose(user, body);
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/thesis/me/files', async ({ user, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    return t.saveFile(user, body);
  }, { ...opt, upload: 'thesisFile' });

  route('GET', '/api/thesis/supervising', async ({ user }) => {
    const t = thesis();
    take(reads, user);
    return t.supervising(user);
  }, opt);

  route('GET', '/api/thesis/office', async ({ user, query }) => {
    const t = thesis();
    take(reads, user);
    return t.office(user, query);
  }, opt);

  route('GET', '/api/thesis/cases/:caseId', async ({ user, params }) => {
    const t = thesis();
    take(reads, user);
    return t.byCase(user, str(params.caseId, 60));
  }, opt);

  route('GET', '/api/thesis/:id', async ({ user, params }) => {
    const t = thesis();
    take(reads, user);
    const out = await t.view(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'thesis.project', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('PUT', '/api/thesis/:id', async ({ user, params, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    return t.update(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/thesis/:id/events', async ({ res, user, params, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    const out = await t.addEvent(user, str(params.id, 60), body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/thesis/events/:id', async ({ user, params, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    return t.updateEvent(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/thesis/events/:id/result', async ({ req, res, user, params, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    const out = await t.recordResult(user, str(params.id, 60), body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/thesis/:id/submissions', async ({ res, user, params, body }) => {
    const t = thesis();
    take(writes, user, 'too_many_changes');
    const out = await t.submit(user, str(params.id, 60), body);
    res.statusCode = 202;
    return out;
  }, opt);

  route('GET', '/api/thesis/:id/submissions/:submissionId/file', async ({ user, params, res }) => {
    const t = thesis();
    take(reads, user);
    const file = await t.file(user, str(params.id, 60), str(params.submissionId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });
}

module.exports = { register };
