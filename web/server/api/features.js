'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { GROUPS, FeatureError } = require('../lib/features');
const { isSsoConfigured, testConnection, forgetSsoHealth, pinIssuer } = require('./sso');
const { holdsEveryRight, assertHoldsEveryRight } = require('../lib/admin-guard');
const { stateOf, holdChangedSources } = require('../lib/protected-holds/sources');
const admissionsGate = require('../lib/admissions');
const { migrateAdmissionsAtStart } = require('../lib/admissions/migrate');

const SIGN_IN_SYSTEMS = new Set(['sso', 'passkey', 'dirSync']);

function register(route, ctx) {
  const { db, auth, config, settings, access, features, mail = null, protectedHolds = null } = ctx;
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const requireSwitch = (user, changed) => {
    if (changed.some((key) => SIGN_IN_SYSTEMS.has(key))) assertHoldsEveryRight(access, user);
  };
  const snapshot = (user) => ({ groups: GROUPS, features: features.state(), signInSystems: [...SIGN_IN_SYSTEMS], canSwitchSignIn: holdsEveryRight(access, user) });

  route('GET', '/api/admin/features', async ({ user }) => {
    access.require(user, 'admin.settings');
    return snapshot(user);
  }, { feature: 'admin' });

  route('POST', '/api/admin/features', async ({ req, user, body }) => {
    access.require(user, 'admin.settings');
    let plan;
    try {
      plan = features.plan(body.changes);
    } catch (err) {
      if (!(err instanceof FeatureError)) throw err;
      const e = new HttpError(err.code === 'feature_locked' ? 409 : 400, err.code);
      if (err.field) e.fields = { [err.field]: err.code === 'feature_locked' ? 'locked' : 'invalid' };
      throw e;
    }
    requireSwitch(user, plan.changed);
    await proof.prove(req, user, body);
    let issuer = '';
    if (plan.turnedOn.includes('sso') && isSsoConfigured(settings)) {
      try {
        ({ issuer } = await testConnection(settings.get().auth.sso, settings));
      } catch (e) {
        const err = new HttpError(400, 'sso_unreachable');
        err.fields = { sso: 'sso_unreachable' };
        err.detail = String(e.message || e).slice(0, 300);
        throw err;
      }
    }
    if (!plan.changed.length) return snapshot(user);
    requireSwitch(user, features.plan(body.changes).changed);
    const turned = Object.fromEntries([...plan.turnedOn.map((k) => [k, true]), ...plan.turnedOff.map((k) => [k, false])]);
    const planned = features.view({ ...structuredClone(settings.get() || {}), features: plan.features });
    const after = stateOf(settings, features, { settingsValue: planned, on: turned });
    if (ctx.secondAdmin) await ctx.secondAdmin.forSources(user, stateOf(settings, features), after, ['sso', 'directory']);
    await holdChangedSources(protectedHolds, stateOf(settings, features), after, user, ['sso', 'directory']);
    features.save(body.changes);
    if (issuer) pinIssuer(settings, issuer);
    if (plan.changed.includes('sso')) forgetSsoHealth();
    settings.audit({
      action: 'features_changed',
      name: [...plan.turnedOn.map((k) => `${k} on`), ...plan.turnedOff.map((k) => `${k} off`)].join(', ') || plan.switched.map((k) => `${k} ${body.changes[k] ? 'on' : 'off'}`).join(', '),
      fields: plan.switched,
      by: user.id,
      byName: user.name,
      ip: clientIp(req, trustProxy),
    });
    if (plan.turnedOn.includes(admissionsGate.FEATURE)) await migrateAdmissionsAtStart({ db, settings, access, on: () => admissionsGate.forCtx(ctx).on() });
    return snapshot(user);
  }, { feature: 'admin' });
}

module.exports = { register };
