'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const languages = require('../lib/languages');
const approvals = require('../lib/approvals');

require('../lib/competency/imports');
require('../lib/competency/docgen');

const opt = { feature: 'competency' };
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

function register(route, ctx) {
  const { db, settings, auth, config } = ctx;
  const server = (config && config.app && config.app.server) || {};
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: 60, windowMinutes: 1 });
  const reads = createRateLimiter({ max: 120, windowMinutes: 1 });
  const pdfs = createRateLimiter({ max: 10, windowMinutes: 60 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const competency = () => {
    const c = approvals.attach(ctx).competency;
    if (!c.on()) throw new HttpError(404, 'not_found');
    return c;
  };
  if (db && typeof db.saveCompetencyType === 'function' && settings && typeof settings.getOverrides === 'function') {
    approvals.attach(ctx).competency.seed().catch((err) => console.warn(`[competency] could not add the test types: ${err.message}`));
  }

  function originOf(req) {
    const publicUrl = (((settings.get() || {}).site || {}).publicUrl || '').replace(/\/+$/, '');
    if (publicUrl) return publicUrl;
    const proto = (server.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (server.trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  }

  route('GET', '/api/competency/me', async ({ user }) => {
    const c = competency();
    take(reads, user, 'too_many_requests');
    return c.me(user);
  }, opt);

  route('GET', '/api/competency/me/:resultId/report.pdf', async ({ req, res, user, params, query }) => {
    const c = competency();
    if (!ctx.features.on('docgen') || !ctx.docgen) throw new HttpError(404, 'not_found');
    const { result } = await c.printable(user, params.resultId);
    take(pdfs, user, 'too_many_requests');
    const lang = languages.known(query.get('lang')) ? query.get('lang') : '';
    const made = await ctx.docgen.issue({ templateKey: 'competency_report', subjectUserId: user.id, lang, fields: { result_id: result.id }, issuedBy: user, source: 'competency', origin: originOf(req) });
    settings.audit({ action: 'competency_report_issued', name: `${made.document.code} ${result.typeKey}`, by: user.id, byName: user.name });
    const pdf = made.pdf || await ctx.docgen.pdfOf(made.document);
    res.writeHead(200, downloadHeaders({ mime: 'application/pdf', size: pdf.length, name: `competency-${result.typeKey}-${result.takenOn}.pdf`, inline: query.get('inline') === '1' }));
    res.end(pdf);
  }, { ...opt, download: true });

  route('GET', '/api/competency/scope', async ({ user }) => {
    const c = competency();
    take(reads, user, 'too_many_requests');
    return c.scope(user);
  }, opt);

  route('GET', '/api/competency/types', async ({ user }) => competency().types(user), opt);

  route('POST', '/api/competency/types', async ({ req, user, body }) => {
    const c = competency();
    take(writes, user, 'too_many_changes');
    return c.saveType(user, body, { prove: () => proof.prove(req, user, body) });
  }, opt);

  route('GET', '/api/competency/batches', async ({ user, query }) => {
    const c = competency();
    take(reads, user, 'too_many_requests');
    return c.batches(user, query);
  }, opt);

  route('POST', '/api/competency/batches', async ({ res, user, body }) => {
    const c = competency();
    take(writes, user, 'too_many_changes');
    const out = await c.createBatch(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/competency/batches/:id', async ({ user, params }) => {
    const c = competency();
    take(reads, user, 'too_many_requests');
    return c.batch(user, params.id);
  }, opt);

  route('PUT', '/api/competency/batches/:id/results', async ({ user, params, body }) => {
    const c = competency();
    take(writes, user, 'too_many_changes');
    return c.saveResults(user, params.id, body);
  }, opt);

  route('POST', '/api/competency/batches/:id/submit', async ({ req, res, user, params, body }) => {
    const c = competency();
    take(writes, user, 'too_many_changes');
    const out = await c.submit(user, params.id, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/competency/batches/:id/withdraw', async ({ user, params }) => {
    const c = competency();
    take(writes, user, 'too_many_changes');
    return c.withdraw(user, params.id);
  }, opt);

  route('GET', '/api/competency/students/:userId', async ({ user, params }) => {
    const c = competency();
    take(reads, user, 'too_many_requests');
    return c.studentFor(user, params.userId);
  }, opt);
}

module.exports = { register };
