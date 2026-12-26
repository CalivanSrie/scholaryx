'use strict';

const { HttpError, str } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');

const opt = { feature: 'integrity' };
const WRITES_PER_MINUTE = 20;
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
  const integrity = () => {
    const i = approvals.attach(ctx).integrity;
    if (!i.on()) throw new HttpError(404, 'not_found');
    return i;
  };
  if (ctx.jobs && !ctx.jobs.has('integrity.statements')) {
    ctx.jobs.every('integrity.statements', { minutes: 1440, feature: 'integrity' }, () => {
      const i = approvals.attach(ctx).integrity;
      return i.on() ? i.remindDue() : { skipped: 'off' };
    });
  }

  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => {
    const i = approvals.attach(ctx).integrity;
    return i.on() ? i.noticesFor(user, since) : [];
  });

  route('POST', '/api/integrity/files', async ({ user, body }) => {
    const i = integrity();
    take(writes, user, 'too_many_changes');
    return i.saveFile(user, body);
  }, { ...opt, upload: 'student' });

  route('POST', '/api/integrity/reports', async ({ req, res, user, body }) => {
    const i = integrity();
    take(writes, user, 'too_many_changes');
    const out = await i.report(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('GET', '/api/integrity/reports/mine', async ({ user }) => {
    const i = integrity();
    take(reads, user);
    return i.myReports(user);
  }, opt);

  route('GET', '/api/integrity/me', async ({ user }) => integrity().me(user), opt);

  route('POST', '/api/integrity/me/:id/statement', async ({ user, params, body }) => {
    const i = integrity();
    take(writes, user, 'too_many_changes');
    return i.statement(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/integrity/office', async ({ user, query }) => {
    const i = integrity();
    take(reads, user);
    return i.office(user, query);
  }, opt);

  route('GET', '/api/integrity/cases/:id', async ({ user, params }) => {
    const i = integrity();
    take(reads, user);
    const out = await i.view(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'integrity.case', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/integrity/cases/:id/evidence/:fileId', async ({ user, params, res }) => {
    const i = integrity();
    take(reads, user);
    const file = await i.evidence(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('POST', '/api/integrity/cases/:id/outcome', async ({ user, params, body }) => {
    const i = integrity();
    take(writes, user, 'too_many_changes');
    return i.propose(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/integrity/settings', async ({ user }) => {
    const i = integrity();
    if (!i.rootManager(user)) throw new HttpError(403, 'forbidden');
    return { settings: i.settings() };
  }, opt);

  route('POST', '/api/integrity/settings', async ({ req, user, body }) => {
    const i = integrity();
    take(writes, user, 'too_many_changes');
    return i.saveSettings(user, body, { prove: (p) => proof.prove(req, user, p) });
  }, opt);
}

module.exports = { register };
