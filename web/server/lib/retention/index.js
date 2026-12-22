'use strict';

const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const { createBase } = require('../exams/common');
const { createApprover } = require('../graduation/approver');
const K = require('./kinds');

const FEATURE = 'retention';
const RIGHT = 'privacy.manage';
const TYPE = 'privacy.retention';
const DB_METHODS = ['getRetentionRule', 'listRetentionRules', 'saveRetentionRule', 'addRetentionRun', 'listRetentionRuns', 'countRetentionRuns'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function createRetention({ db, settings, access, features = null, engine = () => null, ctx = null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: FEATURE, tag: 'retention' });
  const baseOn = svc.on;
  const approver = createApprover({ db, access });
  Object.assign(svc, { db, settings, access, log, kinds: K, FEATURE, RIGHT, TYPE, approver });
  svc.ctx = ctx || { db, settings, access, features };
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.mode = () => (svc.ctx.siteMode === 'demo' ? 'demo' : 'real');
  svc.modeNow = () => require('../site-mode').current();
  svc.zone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.zone());
  svc.hour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: svc.zone(), hour: '2-digit', hourCycle: 'h23' }).format(new Date(svc.clock())));
  svc.addDays = (day, n) => BR.addDays(day, n);
  svc.rootId = () => access.tree().rootId;
  svc.holds = (user) => approver.can(user, RIGHT, { unitId: svc.rootId() });

  svc.live = (kind) => Boolean(kind) && svc.featureOn(kind.feature) && kind.methods.every((m) => typeof db[m] === 'function') && (!kind.ready || kind.ready(svc.ctx) === true);
  svc.liveKinds = () => K.list().filter(svc.live);
  svc.kindOf = (key) => {
    const kind = K.get(key);
    return kind && svc.live(kind) ? kind : null;
  };

  svc.blank = (kind) => ({
    key: kind.key, days: kind.defaultDays, status: 'off', proposedDays: null, effectiveOn: null, caseId: null, heldReason: null, version: 0, updatedBy: '', updatedAt: null,
  });
  svc.ruleOf = async (kind) => (await db.getRetentionRule(kind.key)) || svc.blank(kind);
  svc.effective = (rule, today = svc.today()) => Boolean(rule) && rule.status === 'active' && (!rule.effectiveOn || rule.effectiveOn <= today);

  svc.cutoff = (days, today = svc.today()) => {
    if (!Number.isInteger(days) || days < 1 || !DATE.test(today)) throw new Error('retention: bad period');
    const day = svc.addDays(today, -days);
    const before = BR.instantOf(day, '00:00', svc.zone());
    if (!ISO.test(before) || Date.parse(before) >= svc.clock()) throw new Error('retention: bad cutoff');
    return { day, before };
  };

  svc.dryCount = async (kind, days, today = svc.today()) => {
    const { day, before } = svc.cutoff(days, today);
    const n = await kind.count({ db, before, day, ctx: svc.ctx });
    return Number.isInteger(n) && n >= 0 ? n : 0;
  };

  svc.ruleView = (rule) => ({
    status: rule.status, days: rule.days, proposedDays: rule.proposedDays, effectiveOn: rule.effectiveOn, caseId: rule.caseId, heldReason: rule.heldReason,
    version: rule.version, updatedAt: rule.updatedAt,
  });
  svc.kindView = (kind) => ({ key: kind.key, feature: kind.feature, name: kind.name, minDays: kind.minDays, maxDays: kind.maxDays, defaultDays: kind.defaultDays, action: kind.action });

  svc.publicKinds = async () => {
    const out = [];
    for (const kind of svc.liveKinds()) {
      const rule = await db.getRetentionRule(kind.key);
      if (!rule || !['active', 'held'].includes(rule.status)) continue;
      out.push({ key: kind.key, name: kind.name, action: kind.action, days: rule.days, held: rule.status === 'held', from: rule.effectiveOn && rule.effectiveOn > svc.today() ? rule.effectiveOn : null });
    }
    return out;
  };

  svc.session = (user) => ({ office: svc.mode() !== 'demo' && svc.holds(user) });

  require('./rules')(svc);
  require('./purge')(svc);
  require('./notices')(svc);
  return svc;
}

const byDb = new WeakMap();

function forCtx(ctx) {
  if (!byDb.has(ctx.db)) {
    byDb.set(ctx.db, createRetention({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine: () => ctx.workflow || null, ctx }));
  }
  return byDb.get(ctx.db);
}

module.exports = { createRetention, forCtx, supported, DB_METHODS, defineKind: K.defineKind, FEATURE, RIGHT, TYPE };
