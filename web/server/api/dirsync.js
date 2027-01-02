'use strict';

const { HttpError, str } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { createJobs } = require('../lib/jobs');
const { createRateLimiter } = require('../lib/rate-limit');
const { SettingsError } = require('../lib/settings');
const { ANY, rejectUnknown, assertHoldsEveryRight, assertRolesGrantable } = require('../lib/admin-guard');
const { createDirSync, newPreviewId, MS_SECRET, GOOGLE_KEY, DirSyncError } = require('../lib/dirsync');
const { mappingProblem } = require('../lib/dirsync/plan');
const { unitName } = require('../lib/org');
const { forgetResetLinks } = require('./reset');
const { stateOf, holdChangedSources } = require('../lib/protected-holds/sources');

const PREVIEW_MS = 10 * 60 * 1000;
const SAVE_SHAPE = {
  config: {
    provider: ANY, tenantId: ANY, clientId: ANY, googleAdmin: ANY, googleCustomer: ANY, domains: ANY,
    mappings: [{ scope: ANY, label: ANY, roleId: ANY, unitId: ANY }], schedule: { on: ANY, hours: ANY }, maxShare: ANY,
  },
  secret: ANY,
  forgetSecret: ANY,
};
const ERROR_STATUS = { not_configured: 409, busy: 409, plan_changed: 409, bad_secret: 400 };

function register(route, ctx) {
  const { db, auth, config, settings, access, features, mail = null } = ctx;
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const sync = createDirSync({
    db, settings, access, auth, forgetResetLinks: (id) => forgetResetLinks(settings, id), fetchImpl: ctx.dirSyncFetch || fetch,
    beforeEmailChange: (target, by) => (ctx.protectedHolds ? ctx.protectedHolds.hold(target.id, { reason: 'email_changed', by: by || { id: 'dirsync', name: 'Directory sync' }, before: target }) : null),
  });
  features.ready('dirSync', () => sync.configured());
  const limiter = createRateLimiter({ max: 30, windowMinutes: 10 });
  const previews = new Map();
  const audit = (entry) => settings.audit(entry);

  ctx.jobs = ctx.jobs || createJobs({ privateDir: settings.privateDir, features: () => ctx.features, start: process.env.SCX_JOBS !== '0', db: ctx.db, fresh: ctx.fresh });
  if (!ctx.jobs.has('dirsync.run')) ctx.jobs.every('dirsync.run', { minutes: 15, feature: 'dirSync' }, () => sync.scheduled(audit));

  const guard = (user) => {
    access.require(user, 'admin.settings');
    assertHoldsEveryRight(access, user);
  };
  const busy = (user) => {
    if (limiter.isBlocked(user.id)) throw new HttpError(429, 'dirsync_busy');
    limiter.hit(user.id);
  };
  const fail = (err) => {
    if (!(err instanceof DirSyncError)) throw err;
    const e = new HttpError(ERROR_STATUS[err.code] || 400, `dirsync_${err.code}`);
    e.detail = err.detail || err.code;
    throw e;
  };
  const who = (user, req) => ({ by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });

  function snapshot() {
    const c = sync.configOf();
    const tree = access.tree();
    return {
      config: c,
      secretSet: sync.secretSet(),
      configured: sync.configured(),
      roles: access.roles().filter((r) => !mappingProblem(access, { roleId: r.id, unitId: tree.rootId })).map((r) => ({ id: r.id, name: r.name })),
      units: tree.list.filter((u) => u.active !== false).map((u) => ({ id: u.id, kind: u.kind, name: u.name, depth: tree.ancestors(u.id).length - 1 }))
        .sort((a, b) => a.depth - b.depth || unitName(a, 'en').localeCompare(unitName(b, 'en'))),
      status: sync.status(),
      due: sync.due(),
    };
  }

  route('GET', '/api/admin/dirsync', async ({ user }) => {
    guard(user);
    return snapshot();
  }, { feature: 'dirSync' });

  route('POST', '/api/admin/dirsync', async ({ req, user, body }) => {
    guard(user);
    rejectUnknown(body, SAVE_SHAPE);
    const { value, errors } = sync.validate(body.config, user, { assertGrantable: (list) => assertRolesGrantable(access, user, list) });
    let secret = null;
    try {
      secret = sync.readSecret(value.provider, body.secret);
    } catch (err) {
      if (!(err instanceof DirSyncError)) throw err;
      errors.secret = 'bad_secret';
    }
    if (Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_settings');
      err.fields = errors;
      throw err;
    }
    await proof.prove(req, user, body);
    const name = value.provider === 'microsoft' ? MS_SECRET : GOOGLE_KEY;
    const nextEmail = value.provider === 'google' ? (secret ? secret.clientEmail : body.forgetSecret === true ? '' : value.googleClientEmail) : value.googleClientEmail;
    const nextSecrets = secret ? { [secret.name]: secret.value } : body.forgetSecret === true ? { [name]: '' } : {};
    const after = stateOf(settings, features, { settingsValue: { ...settings.get(), dirSync: { ...value, googleClientEmail: nextEmail } }, secrets: nextSecrets });
    if (ctx.secondAdmin) await ctx.secondAdmin.forSources(user, stateOf(settings, features), after, ['directory']);
    await holdChangedSources(ctx.protectedHolds, stateOf(settings, features), after, user, ['directory']);
    try {
      if (secret) settings.setSecret(secret.name, secret.value);
      else if (body.forgetSecret === true && settings.secret(name)) settings.deleteSecret(name);
    } catch (e) {
      if (e instanceof SettingsError) throw new HttpError(400, e.code);
      throw e;
    }
    if (value.provider === 'google') value.googleClientEmail = secret ? secret.clientEmail : body.forgetSecret === true ? '' : value.googleClientEmail;
    const before = sync.configOf();
    settings.saveOverrides({ ...settings.getOverrides(), dirSync: { ...value, savedBy: user.id } });
    previews.clear();
    const fields = Object.keys(value).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(value[k]));
    if (secret) fields.push('secret');
    else if (body.forgetSecret === true) fields.push('secret_removed');
    audit({ action: 'dirsync_saved', fields, name: `mappings ${value.mappings.length}`, ...who(user, req) });
    return snapshot();
  }, { feature: 'dirSync' });

  route('GET', '/api/admin/dirsync/scopes', async ({ user }) => {
    guard(user);
    busy(user);
    try {
      return { scopes: await sync.provider().listScopes() };
    } catch (err) {
      return fail(err);
    }
  }, { feature: 'dirSync' });

  route('POST', '/api/admin/dirsync/preview', async ({ req, user, body }) => {
    guard(user);
    rejectUnknown(body, {});
    busy(user);
    let p;
    try {
      p = await sync.preview({ by: user.id });
    } catch (err) {
      return fail(err);
    }
    const id = newPreviewId();
    for (const [k, v] of previews) if (v.expires < Date.now() || v.userId === user.id) previews.delete(k);
    previews.set(id, { userId: user.id, digest: p.digest, expires: Date.now() + PREVIEW_MS });
    audit({ action: 'dirsync_previewed', name: Object.entries(p.counts).map(([k, v]) => `${k} ${v}`).join(', '), ...who(user, req) });
    return { previewId: id, counts: p.counts, rows: p.rows, held: p.held };
  }, { feature: 'dirSync' });

  route('POST', '/api/admin/dirsync/commit', async ({ req, user, body }) => {
    guard(user);
    rejectUnknown(body, { previewId: ANY, allowLarge: ANY });
    const id = str(body.previewId, 64);
    const saved = previews.get(id);
    if (!saved || saved.userId !== user.id || saved.expires < Date.now()) throw new HttpError(409, 'dirsync_preview_expired');
    await proof.prove(req, user, body);
    busy(user);
    previews.delete(id);
    try {
      return await sync.run({ trigger: 'commit', by: user.id, expectDigest: saved.digest, allowLarge: body.allowLarge === true, audit: (entry) => audit({ ...entry, ...who(user, req) }) });
    } catch (err) {
      return fail(err);
    }
  }, { feature: 'dirSync' });

  route('POST', '/api/admin/dirsync/run', async ({ req, user, body }) => {
    guard(user);
    rejectUnknown(body, {});
    await proof.prove(req, user, body);
    busy(user);
    try {
      return await sync.run({ trigger: 'now', by: user.id, audit: (entry) => audit({ ...entry, ...who(user, req) }) });
    } catch (err) {
      return fail(err);
    }
  }, { feature: 'dirSync' });

  return { sync };
}

module.exports = { register };
