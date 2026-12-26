'use strict';

const { HttpError } = require('../lib/http');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const { forCtx } = require('../lib/assignments');
const { registerJobs } = require('../lib/assignments/jobs');

const opt = { feature: 'assignments' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    submit: createRateLimiter({ max: 20, windowMinutes: 60 }),
    uploads: createRateLimiter({ max: 30, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    scores: createRateLimiter({ max: 60, windowMinutes: 1 }),
    grades: createRateLimiter({ max: 10, windowMinutes: 60 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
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
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('assignments') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/assignments/me', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/assignments/teaching', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.teachingList(user, query);
  }, opt);

  route('POST', '/api/assignments/uploads', async ({ req, res, user, body, query }) => {
    const x = ready();
    take('uploads', user, 'too_many_uploads');
    const out = await x.upload(user, str(query.get('sectionId') || '', 100), body, req.headers['x-file-name']);
    res.statusCode = 201;
    return out;
  }, { ...opt, upload: 'submission' });

  route('GET', '/api/assignments/sections/:sectionId', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.sectionView(user, str(params.sectionId, 100), query);
  }, opt);

  route('POST', '/api/assignments/sections/:sectionId', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.create(user, str(params.sectionId, 100), body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/assignments/sections/:sectionId/to-grades', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.gradePreview(user, str(params.sectionId, 100));
  }, opt);

  route('POST', '/api/assignments/sections/:sectionId/to-grades', async ({ user, params, body }) => {
    const x = ready();
    take('grades', user, 'too_many_changes');
    return x.sendToGrades(user, str(params.sectionId, 100), body);
  }, opt);

  route('GET', '/api/assignments/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.view(user, str(params.id, 60));
  }, opt);

  route('PUT', '/api/assignments/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.update(user, str(params.id, 60), body);
  }, opt);

  route('PUT', '/api/assignments/:id/me', async ({ user, params, body }) => {
    const x = ready();
    take('submit', user, 'too_many_changes');
    return x.submitWork(user, str(params.id, 60), body);
  }, opt);

  const action = (fn) => async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x[fn](user, str(params.id, 60), body);
  };
  route('POST', '/api/assignments/:id/publish', action('publish'), opt);
  route('POST', '/api/assignments/:id/close', action('closeAssignment'), opt);
  route('POST', '/api/assignments/:id/reopen', action('reopenAssignment'), opt);
  route('POST', '/api/assignments/:id/delete', action('remove'), opt);
  route('POST', '/api/assignments/:id/release', action('release'), opt);

  route('GET', '/api/assignments/:id/files/:fileId', async ({ res, user, params }) => {
    const x = ready();
    take('reads', user);
    const file = await x.download(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/assignments/:id/submissions', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.submissionsView(user, str(params.id, 60), query);
  }, opt);

  route('PUT', '/api/assignments/:id/scores', async ({ user, params, body }) => {
    const x = ready();
    take('scores', user, 'too_many_changes');
    return x.saveScores(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/assignments/:id/submissions/:userId/return', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.returnWork(user, str(params.id, 60), str(params.userId, 80), body);
  }, opt);
}

module.exports = { register };
