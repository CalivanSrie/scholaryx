'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');

require('../lib/graduation/imports');

const opt = { feature: 'graduation' };

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: 30, windowMinutes: 1 });
  const reads = createRateLimiter({ max: 120, windowMinutes: 1 });
  const searches = createRateLimiter({ max: 60, windowMinutes: 1 });
  const applies = createRateLimiter({ max: 10, windowMinutes: 60 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const graduation = () => {
    const g = approvals.attach(ctx).graduation;
    if (!g.on()) throw new HttpError(404, 'not_found');
    return g;
  };

  route('GET', '/api/graduation/me', async ({ user, query }) => {
    const g = graduation();
    take(reads, user, 'too_many_requests');
    return g.me(user, query);
  }, opt);

  route('GET', '/api/graduation/curricula', async ({ user }) => {
    graduation();
    take(reads, user, 'too_many_requests');
    const list = await db.listCurricula();
    return { items: list.filter((c) => c.active !== false).map((c) => ({ id: c.id, code: c.code, name: c.name })) };
  }, opt);

  route('POST', '/api/graduation/me/apply', async ({ req, res, user, body }) => {
    const g = graduation();
    if (!g.isStudent(user)) throw new HttpError(403, 'forbidden');
    take(applies, user, 'too_many_requests');
    const out = await g.apply(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/graduation/applications/:id/withdraw', async ({ user, params }) => {
    const g = graduation();
    take(writes, user, 'too_many_changes');
    return g.withdraw(user, params.id);
  }, opt);

  route('GET', '/api/graduation/students', async ({ user, query }) => {
    const g = graduation();
    take(searches, user, 'too_many_requests');
    return g.findStudents(user, query);
  }, opt);

  route('GET', '/api/graduation/students/:userId', async ({ user, params, query }) => {
    const g = graduation();
    take(reads, user, 'too_many_requests');
    return g.studentFor(user, params.userId, query);
  }, opt);

  route('GET', '/api/graduation/office', async ({ user, query }) => {
    const g = graduation();
    take(reads, user, 'too_many_requests');
    return g.office(user, query);
  }, opt);

  route('GET', '/api/graduation/office/record-status', async ({ user, query }) => {
    const g = graduation();
    take(reads, user, 'too_many_requests');
    return g.recordStatus(user, query);
  }, opt);

  route('GET', '/api/graduation/rules/:curriculumId', async ({ user, params }) => {
    const g = graduation();
    take(reads, user, 'too_many_requests');
    return g.rulesView(user, params.curriculumId);
  }, opt);

  route('POST', '/api/graduation/rules/:curriculumId', async ({ req, user, params, body }) => {
    const g = graduation();
    take(writes, user, 'too_many_changes');
    return g.rulesSave(user, params.curriculumId, body, { prove: () => proof.prove(req, user, body) });
  }, opt);
}

module.exports = { register };
