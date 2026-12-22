'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/evaluation');
const { registerJobs } = require('../lib/evaluation/jobs');
require('../lib/evaluation/lock');

const opt = { feature: 'evaluation' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    answers: createRateLimiter({ max: 30, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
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
  const body = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});
  const prover = (req, user, given) => () => proof.prove(req, user, { password: given.password, code: given.code });
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('evaluation') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);
  if (ctx.db && typeof ctx.db.saveEvaluationForm === 'function' && settings && typeof settings.getOverrides === 'function') {
    forCtx(ctx).seed().catch((err) => console.warn(`[evaluation] could not add the standard form: ${err.message}`));
  }

  route('GET', '/api/evaluation/me', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/evaluation/me/:sectionId', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.formFor(user, str(params.sectionId, 100), query);
  }, opt);

  route('POST', '/api/evaluation/me/:sectionId', async ({ res, user, params, body: given }) => {
    const x = ready();
    take('answers', user, 'too_many_changes');
    const out = await x.answer(user, str(params.sectionId, 100), given);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/evaluation/teaching', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.teaching(user, query);
  }, opt);

  route('GET', '/api/evaluation/teaching/:sectionId', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.teachingResult(user, str(params.sectionId, 100), query);
  }, opt);

  route('GET', '/api/evaluation/results', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.results(user, query);
  }, opt);

  route('GET', '/api/evaluation/results/:roundId/:sectionId', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.resultFor(user, str(params.roundId, 60), str(params.sectionId, 100));
  }, opt);

  route('GET', '/api/evaluation/office', async ({ user }) => {
    const x = ready();
    take('reads', user);
    const out = { manage: x.rights.managesAny(user), view: x.rights.viewsAny(user), root: x.rights.managesRoot(user) };
    if (!out.manage && !out.view) throw new HttpError(404, 'not_found');
    return out;
  }, opt);

  route('GET', '/api/evaluation/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/evaluation/settings', async ({ req, user, body: given }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...rest } = body(given);
    const next = x.readSettings(rest);
    await proof.prove(req, user, { password, code });
    x.saveSettings('evaluation', next);
    settings.audit({ action: 'evaluation_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);

  route('GET', '/api/evaluation/forms', async ({ user }) => {
    const x = ready();
    take('reads', user);
    return x.listForms(user);
  }, opt);

  route('POST', '/api/evaluation/forms/:key', async ({ req, user, params, body: given }) => {
    const x = ready();
    take('settings', user, 'too_many_changes');
    return x.saveForm(user, str(params.key, 40), given, { prove: (p) => proof.prove(req, user, p) });
  }, opt);

  route('GET', '/api/evaluation/rounds', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.listRounds(user, query);
  }, opt);

  route('POST', '/api/evaluation/rounds', async ({ res, user, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.createRound(user, given);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/evaluation/rounds/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.roundView(user, str(params.id, 60));
  }, opt);

  route('PUT', '/api/evaluation/rounds/:id', async ({ user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.updateRound(user, str(params.id, 60), given);
  }, opt);

  route('POST', '/api/evaluation/rounds/:id/submit', async ({ req, res, user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.submitRound(user, str(params.id, 60), given, { prove: prover(req, user, body(given)) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/evaluation/rounds/:id/withdraw', async ({ user, params }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.withdrawRound(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/evaluation/rounds/:id/extend', async ({ req, user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.extendRound(user, str(params.id, 60), given, { prove: prover(req, user, body(given)) });
  }, opt);

  route('POST', '/api/evaluation/rounds/:id/cancel', async ({ req, user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancelRound(user, str(params.id, 60), given, { prove: prover(req, user, body(given)) });
  }, opt);

  route('GET', '/api/evaluation/rounds/:id/progress', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.progress(user, str(params.id, 60), query);
  }, opt);
}

module.exports = { register };
