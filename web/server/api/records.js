'use strict';

const { HttpError, str } = require('../lib/http');
const { createProof, registerProofPurpose } = require('../lib/proof');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { ANY, rejectUnknown } = require('../lib/admin-guard');
const approvals = require('../lib/approvals');
const F = require('../lib/records/fields');
const { EXPORT_PURPOSE } = require('../lib/records/imports');
const { readList, saveList, adminView, prepareSave } = require('../lib/records/lists');

require('../lib/records/docgen');

const opt = { feature: 'studentRecords' };
const CHANGES_PER_HOUR = 30;
const VIEWS_PER_MINUTE = 60;
const REPORTS_PER_MINUTE = 10;

registerProofPurpose(EXPORT_PURPOSE, { permission: 'records.manage', feature: 'studentRecords' });

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const changes = createRateLimiter({ max: CHANGES_PER_HOUR, windowMinutes: 60 });
  const opens = createRateLimiter({ max: VIEWS_PER_MINUTE, windowMinutes: 1 });
  const reports = createRateLimiter({ max: REPORTS_PER_MINUTE, windowMinutes: 1 });
  const records = () => {
    const r = approvals.attach(ctx).records;
    if (!r.on()) throw new HttpError(404, 'not_found');
    return r;
  };
  if (ctx.jobs && !ctx.jobs.has('records.sweep')) ctx.jobs.every('records.sweep', { minutes: 30, feature: 'studentRecords' }, () => approvals.attach(ctx).records.sweep());
  const limit = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };

  route('GET', '/api/records/lists', async () => {
    return { ...records().listsView(), fields: F.registryView() };
  }, opt);

  route('GET', '/api/records/quality', async ({ user, query }) => {
    const r = records();
    if (!ctx.access.can(user, 'records.manage')) throw new HttpError(404, 'not_found');
    limit(reports, user, 'too_many_requests');
    return r.quality(user, { limit: query.get('limit'), offset: query.get('offset') });
  }, opt);

  route('GET', '/api/admin/records/lists', async ({ user }) => {
    records();
    ctx.access.require(user, 'admin.settings');
    limit(reports, user, 'too_many_requests');
    return { lists: await adminView({ db, settings }) };
  }, opt);

  route('POST', '/api/admin/records/lists', async ({ req, user, body }) => {
    const r = records();
    ctx.access.require(user, 'admin.settings');
    rejectUnknown(body, { list: ANY, items: ANY }, { code: 'invalid_fields' });
    limit(changes, user, 'too_many_changes');
    const value = await prepareSave({ db, settings }, readList(body, settings));
    await proof.prove(req, user, body);
    saveList(settings, value);
    settings.audit({ action: 'record_list_saved', name: `${value.list}: ${value.items.map((x) => x.key).join(', ')}`, by: user.id, byName: user.name });
    return r.listsView();
  }, opt);

  route('POST', '/api/records/me/consent', async ({ user, body }) => {
    const r = records();
    rejectUnknown(body, { given: ANY }, { code: 'invalid_fields', proof: false });
    await r.studentOr404(user.id);
    limit(changes, user, 'too_many_changes');
    return r.setConsent(user, body.given);
  }, opt);

  route('POST', '/api/records/changes/:id/confirm', async ({ user, params, body }) => {
    const r = records();
    rejectUnknown(body, { token: ANY }, { code: 'invalid_fields', proof: false });
    limit(changes, user, 'too_many_changes');
    return r.confirmEmail(user, str(params.id, 40), str(body.token, 100));
  }, opt);

  route('GET', '/api/records/me', async ({ user }) => records().view(user, user), opt);

  route('GET', '/api/records/me/changes', async ({ user }) => {
    const r = records();
    await r.studentOr404(user.id);
    return r.changesOf(user);
  }, opt);

  route('GET', '/api/records/me/views', async ({ user }) => {
    const r = records();
    return r.viewsOf(await r.studentOr404(user.id));
  }, opt);

  route('POST', '/api/records/me/changes', async ({ user, body }) => {
    const r = records();
    rejectUnknown(body, { group: ANY, values: ANY, evidenceFileId: ANY, consent: ANY }, { code: 'invalid_fields', proof: false });
    limit(changes, user, 'too_many_changes');
    return r.submit(user, { group: body.group, values: body.values, evidenceFileId: body.evidenceFileId, consent: body.consent });
  }, opt);

  route('POST', '/api/records/me/evidence', async ({ user, body }) => {
    const r = records();
    await r.studentOr404(user.id);
    limit(changes, user, 'too_many_changes');
    return r.saveEvidence(user, body);
  }, { ...opt, upload: 'student' });

  route('POST', '/api/records/changes/:id/withdraw', async ({ user, params }) => {
    const r = records();
    limit(changes, user, 'too_many_changes');
    return r.withdraw(user, str(params.id, 40));
  }, opt);

  route('GET', '/api/records/changes/:id', async ({ user, params, query }) => {
    const r = records();
    limit(opens, user, 'too_many_requests');
    return r.changeView(user, str(params.id, 40), { offset: query.get('offset') });
  }, opt);

  route('GET', '/api/records/changes/:id/evidence', async ({ user, params, res }) => {
    const r = records();
    limit(opens, user, 'too_many_requests');
    const file = await r.evidenceOf(user, str(params.id, 40));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: true }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/records/:userId', async ({ user, params }) => {
    const r = records();
    limit(opens, user, 'too_many_requests');
    return r.view(user, await r.studentOr404(str(params.userId, 80)));
  }, opt);

  route('GET', '/api/records/:userId/history', async ({ user, params }) => {
    const r = records();
    return r.historyOf(user, await r.studentOr404(str(params.userId, 80)));
  }, opt);

  route('POST', '/api/records/:userId/registry', async ({ req, user, params, body }) => {
    const r = records();
    rejectUnknown(body, { values: ANY }, { code: 'invalid_fields' });
    const student = await r.studentOr404(str(params.userId, 80));
    if (!ctx.access.can(user, 'records.manage', { orgUnitId: student.orgUnitId || '' })) throw new HttpError(404, 'not_found');
    limit(changes, user, 'too_many_changes');
    await proof.prove(req, user, body);
    return r.registry(user, student, body.values);
  }, opt);
}

module.exports = { register };
