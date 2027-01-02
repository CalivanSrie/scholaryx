'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { createPrivateStore } = require('../private-store');
const { teachingFrom } = require('../teaching');
const { DirSyncError } = require('./http');
const { createMicrosoft, GROUP_ID: MS_GROUP } = require('./microsoft');
const { createGoogle, readServiceKey, GROUP_ID: G_GROUP, OU_PATH } = require('./google');
const { serial } = require('../records/self-grant');
const { makePlan, movesIntoReach, isPrivileged, mappingProblem, DEFAULT_SHARE } = require('./plan');
const { unsafe } = require('../plain-text');
const { allAccounts, byName } = require('../account-facts');
const appEvents = require('../events');

const MS_SECRET = 'SCX_DIRSYNC_MS_SECRET';
const GOOGLE_KEY = 'SCX_DIRSYNC_GOOGLE_KEY';
const PROVIDERS = ['microsoft', 'google'];
const SHARED_TENANTS = new Set(['common', 'organizations', 'consumers']);
const TENANT = /^[A-Za-z0-9.-]{1,100}$/;
const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CUSTOMER = /^(my_customer|C[0-9a-z]{5,20})$/i;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_MAPPINGS = 50;
const MAX_DOMAINS = 20;
const MAX_IDS = 1000;
const BATCH = 25;

const text = (v, max = 300) => (typeof v === 'string' ? v.normalize('NFC').trim().slice(0, max) : '');

function scopeValid(provider, scope) {
  const i = scope.indexOf(':');
  if (i < 0) return false;
  const kind = scope.slice(0, i);
  const id = scope.slice(i + 1);
  if (provider === 'microsoft') return kind === 'group' && MS_GROUP.test(id);
  return (kind === 'group' && G_GROUP.test(id)) || (kind === 'ou' && OU_PATH.test(id));
}

function configOf(settings) {
  const s = (settings.get() || {}).dirSync || {};
  const provider = PROVIDERS.includes(s.provider) ? s.provider : 'microsoft';
  const hours = Number.isInteger(s.schedule && s.schedule.hours) ? s.schedule.hours : 24;
  return {
    provider,
    tenantId: text(s.tenantId, 100),
    clientId: text(s.clientId, 100),
    googleClientEmail: text(s.googleClientEmail, 254),
    googleAdmin: text(s.googleAdmin, 254),
    googleCustomer: text(s.googleCustomer, 40) || 'my_customer',
    domains: Array.isArray(s.domains) ? s.domains.filter((d) => typeof d === 'string').slice(0, MAX_DOMAINS) : [],
    mappings: (Array.isArray(s.mappings) ? s.mappings : []).slice(0, MAX_MAPPINGS)
      .filter((m) => m && typeof m.scope === 'string' && typeof m.roleId === 'string' && typeof m.unitId === 'string')
      .map((m) => ({ scope: m.scope, label: text(m.label, 200), roleId: m.roleId, unitId: m.unitId })),
    schedule: { on: Boolean(s.schedule && s.schedule.on === true), hours: Math.min(168, Math.max(1, hours)) },
    maxShare: Number.isInteger(s.maxShare) && s.maxShare >= 1 && s.maxShare <= 50 ? s.maxShare : DEFAULT_SHARE,
  };
}

function createDirSync({ db, settings, access, auth, forgetResetLinks = () => {}, beforeEmailChange = null, fetchImpl = fetch, now = Date.now, log = console }) {
  const store = createPrivateStore(settings.privateDir ? path.join(settings.privateDir, 'dirsync.json') : '', { saveDelayMs: 200 });
  let running = null;

  const secretSet = () => ({ microsoft: Boolean(settings.secret(MS_SECRET)), google: Boolean(settings.secret(GOOGLE_KEY)) });

  function credentialsReady(c) {
    if (c.provider === 'microsoft') return Boolean(c.tenantId && c.clientId && settings.secret(MS_SECRET));
    return Boolean(c.googleClientEmail && c.googleAdmin && settings.secret(GOOGLE_KEY));
  }
  const configured = () => {
    const c = configOf(settings);
    return credentialsReady(c) && c.domains.length > 0 && c.mappings.length > 0;
  };

  function provider(c = configOf(settings)) {
    if (!credentialsReady(c)) throw new DirSyncError('not_configured');
    if (c.provider === 'microsoft') return createMicrosoft({ tenantId: c.tenantId, clientId: c.clientId, secret: settings.secret(MS_SECRET), fetchImpl });
    return createGoogle({ clientEmail: c.googleClientEmail, keyDer: settings.secret(GOOGLE_KEY), adminEmail: c.googleAdmin, customer: c.googleCustomer, fetchImpl, now });
  }

  function validate(input, user, { assertGrantable }) {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const errors = {};
    const before = configOf(settings);
    const provider = PROVIDERS.includes(src.provider) ? src.provider : before.provider;
    const value = {
      provider,
      tenantId: text(src.tenantId, 100),
      clientId: text(src.clientId, 100),
      googleAdmin: text(src.googleAdmin, 254).toLowerCase(),
      googleCustomer: text(src.googleCustomer, 40) || 'my_customer',
      googleClientEmail: before.googleClientEmail,
      domains: [...new Set((Array.isArray(src.domains) ? src.domains : []).map((d) => text(d, 253).toLowerCase().replace(/^@/, '')).filter(Boolean))],
      mappings: [],
      schedule: { on: src.schedule && src.schedule.on === true, hours: Number(src.schedule && src.schedule.hours) },
      maxShare: Number(src.maxShare),
    };
    if (provider === 'microsoft') {
      if (value.tenantId && (!TENANT.test(value.tenantId) || SHARED_TENANTS.has(value.tenantId.toLowerCase()))) errors.tenantId = 'bad_format';
      if (value.clientId && !CLIENT_ID.test(value.clientId)) errors.clientId = 'bad_format';
    } else {
      if (value.googleAdmin && !EMAIL.test(value.googleAdmin)) errors.googleAdmin = 'bad_format';
      if (!CUSTOMER.test(value.googleCustomer)) errors.googleCustomer = 'bad_format';
    }
    if (value.domains.length > MAX_DOMAINS) errors.domains = 'too_many';
    else if (value.domains.some((d) => !DOMAIN.test(d))) errors.domains = 'bad_domain';
    if (!Number.isInteger(value.schedule.hours) || value.schedule.hours < 1 || value.schedule.hours > 168) errors['schedule.hours'] = 'bad_number';
    if (!Number.isInteger(value.maxShare) || value.maxShare < 1 || value.maxShare > 50) errors.maxShare = 'bad_number';
    const list = Array.isArray(src.mappings) ? src.mappings : [];
    if (list.length > MAX_MAPPINGS) errors.mappings = 'too_many';
    const scopes = new Set();
    list.slice(0, MAX_MAPPINGS).forEach((m, i) => {
      const row = { scope: text(m && m.scope, 420), label: text(m && m.label, 200), roleId: text(m && m.roleId, 40), unitId: text(m && m.unitId, 64) };
      if (!scopeValid(provider, row.scope)) errors[`mappings.${i}.scope`] = 'bad_scope';
      else if (scopes.has(row.scope)) errors[`mappings.${i}.scope`] = 'duplicate';
      scopes.add(row.scope);
      const problem = mappingProblem(access, row);
      if (problem === 'unit_missing') errors[`mappings.${i}.unitId`] = problem;
      else if (problem) errors[`mappings.${i}.roleId`] = problem;
      else {
        try {
          assertGrantable([{ roleId: row.roleId, scopeUnitId: row.unitId }]);
        } catch {
          errors[`mappings.${i}.roleId`] = 'cannot_grant';
        }
      }
      value.mappings.push(row);
    });
    if (value.schedule.on && !value.mappings.length) errors['schedule.on'] = 'needs_mappings';
    if (value.mappings.length && !value.domains.length) errors.domains = 'required';
    return { value, errors };
  }

  function readSecret(provider, input) {
    if (typeof input !== 'string' || !input.trim()) return null;
    if (provider === 'microsoft') {
      const v = input.trim();
      if (v.length > 400 || /[\r\n\0]/.test(v)) throw new DirSyncError('bad_secret');
      return { name: MS_SECRET, value: v };
    }
    const key = readServiceKey(input);
    if (!key) throw new DirSyncError('bad_secret');
    return { name: GOOGLE_KEY, value: key.keyDer, clientEmail: key.clientEmail };
  }

  const status = () => store.get('last') || null;

  function plainRows(plan) {
    const cap = (list) => list.slice(0, 200);
    return {
      create: cap(plan.create).map((c) => ({ studentId: c.studentId, name: c.name, email: c.email, roleId: c.roles[0].roleId, unitId: c.unitId })),
      update: cap(plan.update).map((u) => ({ studentId: u.studentId, name: u.name, email: u.email, changes: u.changes })),
      deactivate: cap(plan.deactivate).map((d) => ({ studentId: d.studentId, name: d.name, email: d.email })),
      conflicts: cap(plan.conflicts).map((c) => ({ reason: c.reason, name: c.name, email: c.email, studentId: c.studentId })),
    };
  }
  const countsOf = (plan) => ({
    create: plan.create.length, update: plan.update.length, deactivate: plan.deactivate.length,
    conflicts: plan.conflicts.length, unchanged: plan.unchanged, inScope: plan.inScope,
  });

  async function actorsFor(by) {
    const savedBy = ((settings.get() || {}).dirSync || {}).savedBy;
    const out = [];
    for (const id of new Set([by, savedBy].filter((x) => typeof x === 'string' && x))) {
      const u = await db.findUserById(id);
      if (u) out.push(u);
    }
    return out;
  }

  async function buildPlan(by = null) {
    const c = configOf(settings);
    if (!configured()) throw new DirSyncError('not_configured');
    const answer = await provider(c).fetchScopes(c.mappings.map((m) => m.scope));
    if (typeof db.listUsers !== 'function') throw new DirSyncError('not_available');
    const users = (await allAccounts(db)).sort(byName);
    return makePlan({ answer, users, mappings: c.mappings, access, domains: c.domains, maxShare: c.maxShare, actors: await actorsFor(by) });
  }

  async function applyPlan(plan, by = null) {
    const done = { created: [], updated: [], deactivated: [], failed: 0 };
    for (let i = 0; i < plan.create.length; i += BATCH) {
      await access.reload(db);
      for (const c of plan.create.slice(i, i + BATCH)) {
        if (unsafe(c.name) || isPrivileged(access, { role: c.role, orgUnitId: c.orgUnitId, roles: c.roles })) {
          done.failed += 1;
          continue;
        }
        let teaching = null;
        if (c.role === 'teacher') {
          try {
            teaching = teachingFrom(null, { faculty: c.faculty });
          } catch {
            teaching = null;
          }
        }
        try {
          const made = await db.createUser({
            studentId: c.studentId, email: c.email, name: c.name, faculty: c.faculty, role: c.role, passwordHash: '', mustChangePassword: false,
            teaching, orgUnitId: c.orgUnitId, roles: c.roles, directoryId: c.directoryId,
          });
          done.created.push(made.id);
          appEvents.emit('account.created', { userId: made.id, kind: appEvents.accountKind(made) });
        } catch (err) {
          if (err.code !== 'SCX_CONFLICT') throw err;
          done.failed += 1;
        }
      }
    }
    for (const u of plan.update) {
      const fresh = await db.findUserById(u.userId);
      const linking = u.changes.includes('link');
      if (!fresh || unsafe(u.patch.name) || isPrivileged(access, fresh) || fresh.active === false || (linking ? Boolean(fresh.directoryId) : !fresh.directoryId)) {
        done.failed += 1;
        continue;
      }
      try {
        const saved = await serial(db, async () => {
          await access.reload(db);
          const current = await db.findUserById(fresh.id);
          if (!current || isPrivileged(access, current) || current.active === false) return false;
          if (u.patch.roles !== undefined && isPrivileged(access, { ...current, roles: u.patch.roles })) return false;
          if (movesIntoReach(access, await actorsFor(by), current, u.patch)) return false;
          if (beforeEmailChange && u.patch.email !== undefined && u.patch.email !== current.email) {
            const actor = by ? await db.findUserById(by) : null;
            await beforeEmailChange(current, actor);
          }
          await db.updateUser(fresh.id, u.patch);
          return true;
        });
        if (!saved) {
          done.failed += 1;
          continue;
        }
        done.updated.push(fresh.id);
      } catch (err) {
        if (err.code !== 'SCX_CONFLICT') throw err;
        done.failed += 1;
        continue;
      }
      if (u.changes.includes('roles') || u.changes.includes('email')) {
        await auth.endAllSessions(fresh.id);
        await forgetResetLinks(fresh.id);
      }
    }
    for (const d of plan.deactivate) {
      const fresh = await db.findUserById(d.userId);
      if (!fresh || fresh.directoryId !== d.directoryId || fresh.active === false || isPrivileged(access, fresh)) {
        done.failed += 1;
        continue;
      }
      await db.updateUser(fresh.id, { active: false });
      await auth.endAllSessions(fresh.id);
      await forgetResetLinks(fresh.id);
      done.deactivated.push(fresh.id);
      appEvents.emit('account.deactivated', { userId: fresh.id, kind: appEvents.accountKind(fresh) });
    }
    return done;
  }

  function record(entry) {
    store.set('last', { at: new Date(now()).toISOString(), ...entry });
    store.flush();
  }

  async function exclusive(fn) {
    if (running) throw new DirSyncError('busy');
    running = fn();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  async function preview({ by = null } = {}) {
    return exclusive(async () => {
      const plan = await buildPlan(by);
      return { plan, counts: countsOf(plan), rows: plainRows(plan), held: plan.held, digest: plan.digest };
    });
  }

  async function run({ trigger, by = null, expectDigest = '', allowLarge = false, audit }) {
    return exclusive(async () => {
      let plan;
      try {
        plan = await buildPlan(by);
      } catch (err) {
        if (!(err instanceof DirSyncError)) throw err;
        record({ trigger, ok: false, error: err.code, held: [], counts: null });
        audit({ action: 'dirsync_failed', name: err.code, trigger });
        throw err;
      }
      const counts = countsOf(plan);
      if (expectDigest && expectDigest !== plan.digest) throw new DirSyncError('plan_changed');
      const held = plan.held.filter((h) => !(allowLarge && h === 'too_many_leaving'));
      if (held.length) {
        record({ trigger, ok: false, held: plan.held, counts, error: '' });
        audit({ action: 'dirsync_held', name: plan.held.join(', '), counts, trigger });
        if (log && trigger === 'schedule') log.warn(`[dirsync] the scheduled run stopped and waits for a person: ${plan.held.join(', ')}`);
        return { applied: false, held: plan.held, counts };
      }
      const done = await applyPlan(plan, by);
      const cut = (list) => list.slice(0, MAX_IDS);
      record({ trigger, ok: true, held: [], counts: { ...counts, failed: done.failed }, error: '' });
      audit({
        action: 'dirsync_applied',
        name: `created ${done.created.length}, updated ${done.updated.length}, turned off ${done.deactivated.length}, conflicts ${counts.conflicts}, failed ${done.failed}`,
        trigger,
        counts: { created: done.created.length, updated: done.updated.length, deactivated: done.deactivated.length, conflicts: counts.conflicts, failed: done.failed },
        ids: { created: cut(done.created), updated: cut(done.updated), deactivated: cut(done.deactivated) },
        ...(by ? {} : { by: 'dirsync', byName: 'Directory sync' }),
      });
      return { applied: true, held: [], counts, done: { created: done.created.length, updated: done.updated.length, deactivated: done.deactivated.length, failed: done.failed } };
    });
  }

  function due() {
    const c = configOf(settings);
    if (!c.schedule.on || !configured()) return false;
    const last = Date.parse((status() || {}).at || '');
    return !Number.isFinite(last) || now() - last >= c.schedule.hours * 3600e3;
  }

  async function scheduled(audit) {
    if (!due()) return { skipped: 'not_due' };
    try {
      const r = await run({ trigger: 'schedule', audit });
      return { applied: r.applied, held: r.held, counts: r.counts };
    } catch (err) {
      if (err instanceof DirSyncError) return { error: err.code };
      throw err;
    }
  }

  return { configOf: () => configOf(settings), configured, secretSet, validate, readSecret, provider, preview, run, scheduled, status, due, countsOf, applyPlan };
}

const newPreviewId = () => crypto.randomBytes(18).toString('base64url');

module.exports = { createDirSync, configOf, scopeValid, newPreviewId, MS_SECRET, GOOGLE_KEY, PROVIDERS, DirSyncError };
