'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');

require('../lib/standing/imports');
require('../lib/standing/blocks');

const opt = { feature: 'academicStanding' };

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: 30, windowMinutes: 1 });
  const reads = createRateLimiter({ max: 120, windowMinutes: 1 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const standing = () => {
    const s = approvals.attach(ctx).standing;
    if (!s.on()) throw new HttpError(404, 'not_found');
    return s;
  };
  if (ctx.jobs && !ctx.jobs.has('standing.compute')) {
    ctx.jobs.every('standing.compute', { minutes: 1440, feature: 'academicStanding' }, () => {
      const s = approvals.attach(ctx).standing;
      return s.on() ? s.computeDue() : { skipped: 'off' };
    });
  }

  route('GET', '/api/standing/settings', async ({ user }) => standing().settingsView(user), opt);

  route('POST', '/api/standing/settings', async ({ req, user, body }) => {
    const s = standing();
    take(writes, user, 'too_many_changes');
    return s.settingsSave(user, body, { prove: () => proof.prove(req, user, body) });
  }, opt);

  route('GET', '/api/standing/me', async ({ user }) => {
    const s = standing();
    take(reads, user, 'too_many_requests');
    return s.me(user);
  }, opt);

  route('GET', '/api/standing/scope', async ({ user }) => {
    const s = standing();
    take(reads, user, 'too_many_requests');
    return s.scope(user);
  }, opt);

  route('GET', '/api/standing/office', async ({ user, query }) => {
    const s = standing();
    take(reads, user, 'too_many_requests');
    return s.office(user, query);
  }, opt);

  route('GET', '/api/standing/office/record-status', async ({ user, query }) => {
    const s = standing();
    take(reads, user, 'too_many_requests');
    return s.recordStatus(user, query);
  }, opt);

  route('POST', '/api/standing/batches', async ({ req, res, user, body }) => {
    const s = standing();
    take(writes, user, 'too_many_changes');
    const out = await s.submit(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/standing/batches/:id/withdraw', async ({ user, params }) => {
    const s = standing();
    take(writes, user, 'too_many_changes');
    return s.withdraw(user, params.id);
  }, opt);

  route('GET', '/api/standing/honours', async ({ user, query }) => {
    const s = standing();
    take(reads, user, 'too_many_requests');
    return s.honours(user, query);
  }, opt);
}

module.exports = { register };
