'use strict';

const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const { createBase } = require('../exams/common');
const { createApprover } = require('../graduation/approver');
const { createRights, RIGHT } = require('./rights');
const S = require('./settings');
const E = require('./egress');

const FEATURE = 'integrations';
const TYPE = 'integrations.key';
const DB_METHODS = [
  'getApiKey', 'getApiKeyByPrefix', 'listApiKeys', 'countApiKeys', 'saveApiKey', 'addApiCall', 'listApiCalls', 'countApiCalls', 'apiCallStats',
  'countApiCallsBefore', 'deleteApiCallsBefore', 'getWebhook', 'listWebhooks', 'countWebhooks', 'saveWebhook', 'addWebhookDeliveries', 'getWebhookDelivery',
  'listWebhookDeliveries', 'countWebhookDeliveries', 'dueWebhookDeliveries', 'updateWebhookDelivery', 'countWebhookDeliveriesBefore', 'deleteWebhookDeliveriesBefore',
  'listApiPeople', 'touchApiKey',
];
const SCOPES = Object.freeze({
  'org.read': Object.freeze({ personal: false }),
  'academics.read': Object.freeze({ personal: false }),
  'announcements.read': Object.freeze({ personal: false }),
  'documents.verify': Object.freeze({ personal: false }),
  'people.read': Object.freeze({ personal: true }),
  'enrolments.read': Object.freeze({ personal: true }),
});
const SCOPE_FEATURES = Object.freeze({
  'academics.read': 'academics', 'announcements.read': 'announcements', 'documents.verify': 'verify', 'enrolments.read': 'academics',
});
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');

function createIntegrations({ db, settings, access, features = null, engine = () => null, ctx = null, log = console, env = process.env }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: FEATURE, tag: 'integrations' });
  const baseOn = svc.on;
  const rights = createRights({ access });
  const approver = createApprover({ db, access });
  Object.assign(svc, { db, settings, access, log, rights, approver, FEATURE, TYPE, RIGHT, SCOPES, egress: E });
  svc.ctx = ctx || { db, settings, access, features };
  svc.env = env;
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.mode = () => (svc.ctx.siteMode === 'demo' ? 'demo' : 'real');
  svc.modeNow = () => require('../site-mode').current();
  svc.zone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.zone());
  svc.addDays = (day, n) => BR.addDays(day, n);
  svc.config = () => S.current(settings);
  svc.rootId = () => rights.rootId();
  svc.holds = (user) => rights.manages(user);
  svc.requireManager = (user) => {
    if (svc.mode() === 'demo') throw svc.fail(403, 'demo_locked');
    if (!svc.holds(user)) throw svc.fail(403, 'forbidden');
  };
  svc.hosts = () => E.parseHosts(svc.env && svc.env.SCX_WEBHOOK_HOSTS);
  svc.hasFilesKey = () => require('../vault').hasKey('files');
  svc.webhooksOn = () => svc.on() && svc.hosts().length > 0 && svc.hasFilesKey();
  svc.scopeLive = (scope) => Boolean(SCOPES[scope]) && svc.featureOn(SCOPE_FEATURES[scope] || null);
  svc.liveScopes = () => Object.keys(SCOPES).filter(svc.scopeLive);
  svc.personal = (scopes) => scopes.some((s) => SCOPES[s] && SCOPES[s].personal);
  svc.subtree = (unitId) => {
    if (!unitId) return null;
    const tree = access.tree();
    if (!tree.byId.has(unitId)) return [];
    if (unitId === tree.rootId) return null;
    return [...tree.descendants(unitId)];
  };
  svc.unitView = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? { id: u.id, code: u.code || '', name: u.name || {} } : null;
  };
  svc.session = (user) => ({ manage: svc.mode() !== 'demo' && svc.holds(user), webhooks: svc.mode() !== 'demo' && svc.holds(user) && svc.webhooksOn() });

  require('./keys')(svc);
  require('./auth')(svc);
  require('./api')(svc);
  require('./webhooks')(svc);
  require('./deliver')(svc);
  require('./notices')(svc);
  return svc;
}

const byDb = new WeakMap();

function forCtx(ctx) {
  if (!byDb.has(ctx.db)) {
    byDb.set(ctx.db, createIntegrations({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine: () => ctx.workflow || null, ctx }));
  }
  return byDb.get(ctx.db);
}

const forDb = (db) => (db ? byDb.get(db) || null : null);

module.exports = { createIntegrations, forCtx, forDb, supported, DB_METHODS, SCOPES, FEATURE, TYPE, RIGHT };
