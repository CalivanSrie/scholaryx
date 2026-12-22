'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const vault = require('../vault');
const { createBase, isPlain } = require('../exams/common');
const { DEFAULTS, readSettings, fresh, CONTROL, LONG_CONTROL } = require('./settings');
const { createRights } = require('./rights');
const P = require('./purposes');

const DB_METHODS = ['getPrivacyNotice', 'listPrivacyNotices', 'countPrivacyNotices', 'savePrivacyNotice', 'publishPrivacyNotice', 'savePrivacyAck', 'getPrivacyAck', 'listPrivacyAcks',
  'countPrivacyAcks', 'unackedNotice', 'noticeAckCounts', 'getConsentPurpose', 'listConsentPurposes', 'countConsentPurposes', 'saveConsentPurpose', 'addConsent', 'listConsents',
  'countConsents', 'currentConsents', 'consentCounts', 'listConsentHolders', 'countConsentHolders', 'getPrivacyRequest', 'findPrivacyRequestByIdem', 'listPrivacyRequests',
  'countPrivacyRequests', 'savePrivacyRequest', 'findUserById', 'listUsers'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');

function ensureKinds() {
  try {
    const K = require('../access-log/kinds');
    if (!K.kindOf('privacy.consents')) K.defineKind({ what: 'privacy.consents', feature: 'privacy', name: { en: 'Consent list of the privacy office', th: 'รายชื่อผู้ให้ความยินยอม เปิดดูโดยงานคุ้มครองข้อมูลส่วนบุคคล' } });
    if (!K.kindOf('privacy.request')) K.defineKind({ what: 'privacy.request', feature: 'privacy', name: { en: 'Privacy request, opened by the privacy office', th: 'คำขอเกี่ยวกับข้อมูลส่วนบุคคล เปิดดูโดยงานคุ้มครองข้อมูลส่วนบุคคล' } });
  } catch {
    return false;
  }
  return true;
}
ensureKinds();

function createPrivacy({ db, settings, access, features = null, ctx = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'privacy', tag: 'privacy' });
  const baseOn = svc.on;
  Object.assign(svc, { db, settings, access, log, ctx, purposes: P });
  svc.rights = createRights({ access });
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.requestsOn = () => svc.on() && vault.hasKey('records');
  svc.clock = () => Date.now();
  svc.mode = () => (svc.ctx && svc.ctx.siteMode === 'demo' ? 'demo' : 'real');
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.dayStart = (date) => BR.instantOf(date, '00:00', svc.timezone());
  svc.plain = (v, max) => svc.text(typeof v === 'string' ? v.replace(CONTROL, ' ') : v, max);
  svc.long = (v, max) => svc.longText(typeof v === 'string' ? v.replace(LONG_CONTROL, '') : v, max);
  svc.newId = (prefix) => `${prefix}_${crypto.randomUUID()}`;
  svc.body = (body, allowed) => {
    const given = isPlain(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.versionOf = (given) => {
    const v = typeof given.version === 'number' || typeof given.version === 'string' ? Number(given.version) : NaN;
    if (!Number.isInteger(v) || v < 1) throw svc.invalid({ version: 'required' });
    return v;
  };
  svc.audiencesOf = (user) => ['everyone', svc.rights.student(user) ? 'students' : 'staff'];
  svc.inAudience = (user, audience) => svc.audiencesOf(user).includes(audience);

  svc.config = () => {
    const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).privacy : null;
    if (!isPlain(saved)) return fresh();
    try {
      return readSettings(saved);
    } catch {
      return fresh();
    }
  };
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.saveConfig = (value) => svc.saveSettings('privacy', value);

  svc.seal = (text) => {
    const { seal } = require('../records/store');
    return seal({ text });
  };
  svc.unseal = (sealed) => {
    if (!sealed) return '';
    const { unseal } = require('../records/store');
    const v = unseal(sealed);
    return typeof v.text === 'string' ? v.text : '';
  };

  require('./notices')(svc);
  require('./consents')(svc);
  require('./requests')(svc);
  require('./attention')(svc);
  require('./bell')(svc);

  svc.session = async (user) => {
    let notice = false;
    if (svc.rights.active(user)) notice = Boolean(await db.unackedNotice({ userId: user.id, audiences: svc.audiencesOf(user) }));
    const office = svc.rights.manages(user);
    return { notice, office, requests: svc.requestsOn(), settings: office && svc.mode() !== 'demo' };
  };

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createPrivacy({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx }));
  const svc = made.get(ctx.db);
  if (!svc.ctx) svc.ctx = ctx;
  return svc;
}

module.exports = { createPrivacy, forCtx, supported, DB_METHODS, DEFAULTS, readSettings, usePurpose: P.usePurpose, ensureKinds };
