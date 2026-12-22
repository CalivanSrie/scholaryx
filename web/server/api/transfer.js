'use strict';

const { HttpError, str } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');

require('../lib/transfer/imports');

const opt = { feature: 'creditTransfer' };
const WRITES_PER_MINUTE = 30;
const READS_PER_MINUTE = 120;
const SUBMITS_PER_HOUR = 10;

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_MINUTE, windowMinutes: 1 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const submits = createRateLimiter({ max: SUBMITS_PER_HOUR, windowMinutes: 60 });
  const take = (limiter, user, code = 'too_many_requests') => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const transfer = () => {
    const t = approvals.attach(ctx).transfer;
    if (!t.on()) throw new HttpError(404, 'not_found');
    return t;
  };

  route('GET', '/api/transfer/me', async ({ user }) => transfer().me(user), opt);

  route('PUT', '/api/transfer/me/draft', async ({ user, body }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.saveDraft(user, body);
  }, opt);

  route('POST', '/api/transfer/me/evidence', async ({ user, body }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.saveEvidence(user, body);
  }, { ...opt, upload: 'student' });

  route('POST', '/api/transfer/me/submit', async ({ req, res, user, body }) => {
    const t = transfer();
    take(submits, user, 'too_many_changes');
    const out = await t.submit(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/transfer/requests/:id/withdraw', async ({ user, params }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.withdraw(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/transfer/cases/:caseId', async ({ user, params }) => {
    const t = transfer();
    take(reads, user);
    return t.byCase(user, str(params.caseId, 60));
  }, opt);

  route('GET', '/api/transfer/requests/:id', async ({ user, params }) => {
    const t = transfer();
    take(reads, user);
    const out = await t.view(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'transfer.request', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/transfer/requests/:id/evidence/:fileId', async ({ user, params, res }) => {
    const t = transfer();
    take(reads, user);
    const file = await t.evidence(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('PUT', '/api/transfer/requests/:id/decisions', async ({ user, params, body }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.decideItems(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/transfer/office', async ({ user, query }) => {
    const t = transfer();
    take(reads, user);
    return t.office(user, query);
  }, opt);

  route('GET', '/api/transfer/students/:userId/credits', async ({ user, params }) => {
    const t = transfer();
    take(reads, user);
    return t.credits(user, str(params.userId, 80));
  }, opt);

  route('POST', '/api/transfer/credits/:id/void', async ({ req, user, params, body }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.voidCredit(user, str(params.id, 120), body, { prove: () => proof.prove(req, user, body) });
  }, opt);

  route('GET', '/api/transfer/settings', async ({ user }) => {
    const t = transfer();
    if (!t.rootApprover(user)) throw new HttpError(403, 'forbidden');
    return { settings: t.settings() };
  }, opt);

  route('POST', '/api/transfer/settings', async ({ req, user, body }) => {
    const t = transfer();
    take(writes, user, 'too_many_changes');
    return t.saveSettings(user, body, { prove: (p) => proof.prove(req, user, p) });
  }, opt);
}

module.exports = { register };
