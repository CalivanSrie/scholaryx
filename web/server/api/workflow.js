'use strict';

const { HttpError, str } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createJobs } = require('../lib/jobs');
const workflow = require('../lib/workflow');
const { createWorkflowMail } = require('../lib/workflow/mail');
const { cleanSteps, KINDS, MODES, MAX_STEPS, MAX_APPROVERS, MAX_SLA_HOURS } = require('../lib/workflow/flows');
const demo = require('../lib/workflow/demo-leave');
const P = require('../lib/permissions');
const languages = require('../lib/languages');

const FEATURE = { feature: 'workflow' };
const CASE_ID = /^wf_[A-Za-z0-9_-]{1,40}$/;

function register(route, ctx) {
  const { db, auth, settings, access } = ctx;
  const featureOn = (key) => !ctx.features || typeof ctx.features.on !== 'function' || ctx.features.on(key) !== false;
  const engine = workflow.bind(workflow.createEngine({
    db, access, settings, mail: createWorkflowMail(ctx.mail), features: () => ctx.features,
    opens: (user, href) => typeof ctx.mayOpen !== 'function' || ctx.mayOpen(user, href),
  }));
  ctx.workflow = engine;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const demoOn = demo.enabled();
  if (demoOn) demo.registerDemoLeave(workflow);

  ctx.jobs = ctx.jobs || createJobs({ privateDir: settings.privateDir, features: () => ctx.features, start: process.env.SCX_JOBS !== '0', db: ctx.db, fresh: ctx.fresh });
  if (!ctx.jobs.has('workflow.sla')) ctx.jobs.every('workflow.sla', { minutes: 15, feature: 'workflow' }, () => engine.runSla());
  if (!ctx.jobs.has('workflow.effects')) ctx.jobs.every('workflow.effects', { minutes: 5, feature: 'workflow' }, () => engine.runEffects());
  if (!ctx.jobs.has('workflow.delegations')) ctx.jobs.every('workflow.delegations', { minutes: 60, feature: 'workflow' }, () => engine.cleanDelegations());

  const on = (handler) => async (args) => {
    if (!featureOn('workflow') || !engine.ready()) throw new HttpError(404, 'not_found');
    return handler(args);
  };
  const lang = (query) => languages.askedOr(query.get('lang'), settings);
  const caseId = (params) => {
    if (!CASE_ID.test(params.id || '')) throw new HttpError(404, 'not_found');
    return params.id;
  };
  const paging = (query) => ({ limit: query.get('limit'), offset: query.get('offset') });
  const canManage = (user) => access.can(user, 'workflow.manage');
  const managesAll = (user) => access.can(user, 'workflow.manage', { unitId: access.tree().rootId });
  const prove = (req, user, body) => () => proof.prove(req, user, body || {});
  const summaryOf = (c) => ({ id: c.id, reference: c.reference, type: c.type, status: c.status, version: c.version });
  const viewAfter = async (id, user, query, saved) => {
    try {
      return await engine.view(id, user, lang(query));
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 404) throw err;
      const left = saved || await db.getCase(id);
      if (!left) throw err;
      return summaryOf(left);
    }
  };

  route('GET', '/api/workflow/summary', on(async ({ user }) => ({
    ...(await engine.summary(user)),
    canDelegate: engine.canDelegate(user),
    demo: demoOn ? demo.TYPE : null,
  })), FEATURE);

  route('GET', '/api/workflow/inbox', on(async ({ user, query }) => engine.inbox(user, { type: str(query.get('type'), 70), ...paging(query) })), FEATURE);

  route('GET', '/api/workflow/mine', on(async ({ user, query }) => engine.mine(user, paging(query))), FEATURE);

  route('GET', '/api/workflow/cases/:id', on(async ({ user, params, query }) => ({ case: await engine.view(caseId(params), user, lang(query)) })), FEATURE);

  route('POST', '/api/workflow/cases/:id/decide', on(async ({ req, user, params, body, query }) => {
    const id = caseId(params);
    const saved = await engine.decide(id, user, body, { prove: prove(req, user, body) });
    return { case: await viewAfter(id, user, query, saved) };
  }), FEATURE);

  route('POST', '/api/workflow/cases/:id/cancel', on(async ({ user, params, query }) => {
    const id = caseId(params);
    await engine.cancel(id, user);
    return { case: await engine.view(id, user, lang(query)) };
  }), FEATURE);

  route('POST', '/api/workflow/cases/:id/retry', on(async ({ user, params, query }) => {
    const id = caseId(params);
    const effect = await engine.retryEffect(id, user);
    return { effect, case: await viewAfter(id, user, query) };
  }), FEATURE);

  route('POST', '/api/workflow/bulk', on(async ({ req, user, body }) => {
    const action = typeof body.action === 'string' ? body.action : 'approve';
    const results = await engine.bulk(user, body.items, { action, prove: prove(req, user, body) });
    return { results, approved: results.filter((r) => r.ok).length };
  }), FEATURE);

  route('POST', '/api/workflow/demo/leave', on(async ({ res, user, body, query }) => {
    if (!demoOn) throw new HttpError(404, 'not_found');
    const leave = demo.readLeave(body);
    const open = (await engine.mine(user, { limit: 50 })).items.filter((c) => c.type === demo.TYPE && (c.status === 'pending' || c.status === 'returned'));
    if (open.length >= demo.MAX_OPEN) throw new HttpError(409, 'too_many_open');
    const made = await workflow.start({
      type: demo.TYPE, subjectUserId: user.id, createdBy: user.id, unitId: user.orgUnitId || null,
      title: { en: `Leave of absence ${leave.from} – ${leave.to}`, th: `ลาเรียน ${leave.from} – ${leave.to}` }, payload: leave,
    });
    res.statusCode = 201;
    return { case: await engine.view(made.id, user, lang(query)) };
  }), FEATURE);

  route('POST', '/api/workflow/demo/leave/:id', on(async ({ user, params, body, query }) => {
    if (!demoOn) throw new HttpError(404, 'not_found');
    const id = caseId(params);
    const current = await engine.view(id, user, lang(query));
    if (current.type !== demo.TYPE) throw new HttpError(404, 'not_found');
    await workflow.changePayload(id, demo.readLeave(body), user);
    return { case: await engine.view(id, user, lang(query)) };
  }), FEATURE);

  route('GET', '/api/me/delegations', on(async ({ user }) => engine.delegationsOf(user)), FEATURE);

  route('POST', '/api/me/delegations', on(async ({ req, res, user, body }) => {
    if (!engine.canDelegate(user)) throw new HttpError(403, 'not_allowed');
    const login = str(body.to, 200);
    const to = login ? await db.findUserByLogin(login) : null;
    if (!to || to.active === false || to.id === user.id || !engine.canDelegate(to)) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { to: !login ? 'required' : to && to.id === user.id ? 'self' : 'not_allowed' };
      throw err;
    }
    if (!(await engine.handsOn(user, to))) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { to: 'no_shared_duty' };
      throw err;
    }
    await proof.prove(req, user, body);
    const delegation = await engine.delegate(user, { toUserId: to.id, startsAt: body.startsAt, endsAt: body.endsAt, note: body.note });
    res.statusCode = 201;
    return { delegation: { ...delegation, to: { id: to.id, name: to.name } } };
  }), FEATURE);

  route('POST', '/api/me/delegations/:id/delete', on(async ({ user, params }) => {
    await engine.revoke(user, str(params.id, 80));
    return { ok: true };
  }), FEATURE);

  const options = () => ({
    kinds: KINDS,
    modes: MODES,
    limits: { steps: MAX_STEPS, approvers: MAX_APPROVERS, slaHours: MAX_SLA_HOURS },
    roles: access.roles().map((r) => ({ id: r.id, name: r.name })),
    permissions: P.PERMISSIONS.filter((p) => p.feature === 'core' || featureOn(p.feature)).map((p) => ({ key: p.key, name: p.name })),
  });

  route('GET', '/api/admin/workflow/types', on(async ({ user }) => {
    if (!canManage(user)) throw new HttpError(403, 'not_allowed');
    return { types: await engine.typeList(), canEdit: managesAll(user), ...options() };
  }), FEATURE);

  route('POST', '/api/admin/workflow/flows/:type', on(async ({ req, user, params, body }) => {
    if (!canManage(user)) throw new HttpError(403, 'not_allowed');
    if (!managesAll(user)) throw new HttpError(403, 'all_units_only');
    const type = str(params.type, 70);
    const def = workflow.types.get(type);
    if (!def || !featureOn(def.feature)) throw new HttpError(404, 'not_found');
    const reset = body.reset === true;
    const steps = reset ? null : cleanSteps(body.steps, { roleExists: (id) => Boolean(access.role(id)), settings });
    await proof.prove(req, user, body);
    return { flow: await engine.saveFlow(type, steps, user) };
  }), FEATURE);

  return { flush: () => ctx.jobs.stop() };
}

module.exports = { register };
