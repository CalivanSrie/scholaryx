'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { sendCsv } = require('../lib/csv');
const { forCtx } = require('../lib/privacy');

const opt = { feature: 'privacy' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const plainBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    acks: createRateLimiter({ max: 30, windowMinutes: 1 }),
    consents: createRateLimiter({ max: 20, windowMinutes: 60 }),
    requests: createRateLimiter({ max: 5, windowMinutes: 1440 }),
    withdraws: createRateLimiter({ max: 30, windowMinutes: 60 }),
    office: createRateLimiter({ max: 120, windowMinutes: 1 }),
    officeWrites: createRateLimiter({ max: 120, windowMinutes: 60 }),
    exports: createRateLimiter({ max: 10, windowMinutes: 60 }),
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
  const person = (x, user) => {
    if (!x.rights.active(user)) throw new HttpError(404, 'not_found');
  };
  const office = (x, user) => {
    if (!x.rights.manages(user)) throw new HttpError(403, 'forbidden');
    take('office', user);
  };
  const requestsReady = (x) => {
    if (!x.requestsOn()) throw new HttpError(404, 'not_found');
  };
  const proven = async (req, user, body) => {
    const { password, code, ...given } = plainBody(body);
    await proof.prove(req, user, { password, code });
    return given;
  };
  const on = () => ctx.features.on('privacy') && forCtx(ctx).on();
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (on() ? forCtx(ctx).noticesFor(user, since) : []));
  (ctx.attentionSources = ctx.attentionSources || []).push(async (user) => (on() ? forCtx(ctx).attentionFor(user) : []));

  route('GET', '/api/privacy/me', async ({ user }) => {
    const x = ready();
    person(x, user);
    take('me', user);
    const notices = await x.currentNotices(user);
    return {
      notice: notices[0] || null,
      notices,
      purposes: await x.myPurposes(user),
      history: await x.myHistory(user),
      requests: await x.myRequests(user),
      requestDays: x.config().requestDays,
      accessDays: x.daysToAnswer('access'),
      legal: await x.legalPublished(),
    };
  }, opt);

  route('POST', '/api/privacy/notices/:id/ack', async ({ user, params }) => {
    const x = ready();
    person(x, user);
    take('acks', user, 'too_many_changes');
    return x.ack(user, str(params.id, 80));
  }, opt);

  route('POST', '/api/privacy/consents', async ({ user, body }) => {
    const x = ready();
    person(x, user);
    take('consents', user, 'too_many_changes');
    return x.setConsent(user, body);
  }, opt);

  route('POST', '/api/privacy/requests', async ({ res, user, body }) => {
    const x = ready();
    requestsReady(x);
    person(x, user);
    take('requests', user, 'too_many_changes');
    const out = await x.fileRequest(user, body);
    res.statusCode = out.existing ? 200 : 201;
    return { request: out.request };
  }, opt);

  route('POST', '/api/privacy/requests/:id/withdraw', async ({ user, params, body }) => {
    const x = ready();
    requestsReady(x);
    person(x, user);
    take('withdraws', user, 'too_many_changes');
    return x.withdrawRequest(user, str(params.id, 80), body);
  }, opt);

  route('GET', '/api/privacy/notice', async ({ query }) => {
    const x = ready();
    return x.publicNotice(query.get('audience') || 'everyone', query.get('kind') || 'privacy');
  }, { ...opt, public: true });

  route('GET', '/api/privacy/office/notices', async ({ user }) => {
    const x = ready();
    office(x, user);
    return x.officeNotices();
  }, opt);

  route('POST', '/api/privacy/office/notices', async ({ res, user, body }) => {
    const x = ready();
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const out = await x.createNotice(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/privacy/office/notices/:id', async ({ user, params, body }) => {
    const x = ready();
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    return x.updateNotice(user, str(params.id, 80), body);
  }, opt);

  route('POST', '/api/privacy/office/notices/:id/publish', async ({ req, user, params, body }) => {
    const x = ready();
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const given = x.body(plainBody(body), ['version', 'password', 'code']);
    const version = x.versionOf(given);
    await x.noticeForOffice(str(params.id, 80));
    await proven(req, user, given);
    return x.publishNotice(user, str(params.id, 80), version);
  }, opt);

  route('GET', '/api/privacy/office/purposes', async ({ user, query }) => {
    const x = ready();
    office(x, user);
    return x.officePurposes(query);
  }, opt);

  route('POST', '/api/privacy/office/purposes', async ({ req, res, user, body }) => {
    const x = ready();
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const given = x.body(plainBody(body), ['key', 'name', 'description', 'audience', 'password', 'code']);
    const { password, code, ...rest } = given;
    x.readPurpose(rest, { create: true });
    await proven(req, user, { password, code });
    const out = await x.createPurpose(user, rest);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/privacy/office/purposes/:key', async ({ req, user, params, body }) => {
    const x = ready();
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const given = x.body(plainBody(body), ['version', 'name', 'description', 'audience', 'status', 'password', 'code']);
    const { password, code, ...rest } = given;
    x.versionOf(rest);
    x.readPurpose(rest, { create: false });
    await x.purposeForOffice(str(params.key, 80));
    await proven(req, user, { password, code });
    return x.updatePurpose(user, str(params.key, 80), rest);
  }, opt);

  route('GET', '/api/privacy/office/purposes/:key/holders', async ({ user, params, query }) => {
    const x = ready();
    office(x, user);
    return x.holders(user, str(params.key, 80), query);
  }, opt);

  route('GET', '/api/privacy/office/purposes/:key/holders.csv', async ({ res, user, params }) => {
    const x = ready();
    office(x, user);
    take('exports', user);
    const { purpose, rows } = await x.holdersExport(user, str(params.key, 80));
    settings.audit({ action: 'consent_holders_exported', name: `${purpose.key} rows=${rows.length}`, by: user.id, byName: user.name });
    sendCsv(res, `consent-holders-${purpose.key}-${x.today()}.csv`, ['account', 'name', 'unit', 'given_at'],
      rows.map((r) => [r.studentId, r.name, r.unitName ? r.unitName.en || r.unitName.th || '' : '', r.at]));
    return undefined;
  }, opt);

  route('GET', '/api/privacy/office/requests', async ({ user, query }) => {
    const x = ready();
    requestsReady(x);
    office(x, user);
    return x.officeRequests(user, query);
  }, opt);

  route('GET', '/api/privacy/office/requests/:id', async ({ user, params }) => {
    const x = ready();
    requestsReady(x);
    office(x, user);
    return x.officeRequest(user, str(params.id, 80));
  }, opt);

  route('POST', '/api/privacy/office/requests/:id/status', async ({ req, user, params, body }) => {
    const x = ready();
    requestsReady(x);
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const { password, code, ...given } = x.body(plainBody(body), ['version', 'status', 'password', 'code']);
    x.readStatus(given);
    await x.requestForOffice(str(params.id, 80));
    await proven(req, user, { password, code });
    return x.setRequestStatus(user, str(params.id, 80), given);
  }, opt);

  route('POST', '/api/privacy/office/requests/:id/answer', async ({ req, user, params, body }) => {
    const x = ready();
    requestsReady(x);
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    const given = x.body(plainBody(body), ['version', 'answer', 'refusedReason', 'password', 'code']);
    const { password, code, ...rest } = given;
    const v = x.readAnswer(rest);
    await x.requestForOffice(str(params.id, 80));
    await proven(req, user, { password, code });
    return x.answerRequest(user, str(params.id, 80), v);
  }, opt);

  route('POST', '/api/privacy/office/requests/:id/prepare-export', async ({ req, user, params, body }) => {
    const x = ready();
    requestsReady(x);
    office(x, user);
    take('officeWrites', user, 'too_many_changes');
    if (!x.exportReady()) throw new HttpError(404, 'not_found');
    const given = x.body(plainBody(body), ['version', 'password', 'code']);
    const version = x.versionOf(given);
    await x.requestForOffice(str(params.id, 80));
    await proven(req, user, given);
    return x.prepareExport(user, str(params.id, 80), version);
  }, opt);

  route('GET', '/api/privacy/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.manages(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/privacy/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.manages(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = plainBody(body);
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveConfig(next);
    settings.audit({ action: 'privacy_settings_changed', name: `requestDays=${next.requestDays}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
