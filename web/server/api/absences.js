'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const approvals = require('../lib/approvals');
const { downloadHeaders } = require('../lib/uploads');

const opt = { feature: 'absences' };
const WRITES_PER_HOUR = 30;
const READS_PER_MINUTE = 120;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { db, settings, auth, access } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_HOUR, windowMinutes: 60 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const absences = () => {
    const x = approvals.attach(ctx).absences;
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };

  route('GET', '/api/absences/me', async ({ user }) => absences().me(user), opt);

  route('POST', '/api/absences/me/evidence', async ({ user, body }) => {
    const x = absences();
    take(writes, user, 'too_many_changes');
    return x.saveEvidence(user, body);
  }, { ...opt, upload: 'student' });

  route('POST', '/api/absences/me/requests', async ({ res, user, body }) => {
    const x = absences();
    take(writes, user, 'too_many_changes');
    const out = await x.create(user, body);
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/absences/requests/:id/withdraw', async ({ user, params }) => {
    const x = absences();
    take(writes, user, 'too_many_changes');
    return x.withdraw(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/absences/requests/:id', async ({ user, params }) => {
    const x = absences();
    take(reads, user, 'too_many_requests');
    const out = await x.view(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'absences.request', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/absences/requests/:id/evidence/:fileId', async ({ res, user, params }) => {
    const x = absences();
    take(reads, user, 'too_many_requests');
    const file = await x.evidence(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('POST', '/api/absences/requests/:id/record-status', async ({ user, params }) => {
    const x = absences();
    take(writes, user, 'too_many_changes');
    return x.askRecordStatus(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/absences/office', async ({ user, query }) => {
    const x = absences();
    take(reads, user, 'too_many_requests');
    return x.office(user, query);
  }, opt);

  route('GET', '/api/absences/teaching', async ({ user, query }) => {
    const x = absences();
    take(reads, user, 'too_many_requests');
    return x.teaching(user, query);
  }, opt);

  const rootManager = (user) => access.can(user, 'absences.manage', { unitId: access.tree().rootId }) && !(typeof access.isHeld === 'function' && access.isHeld(user));

  route('GET', '/api/absences/settings', async ({ user }) => {
    const x = absences();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/absences/settings', async ({ req, user, body }) => {
    const x = absences();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    take(writes, user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('absences', next);
    settings.audit({ action: 'absence_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
