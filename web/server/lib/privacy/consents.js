'use strict';

const { KEY, AUDIENCES } = require('./purposes');

const NAME_MAX = 120;
const DESC_MAX = 2000;
const HISTORY = 50;
const EXPORT_MAX = 20000;
const CHUNK = 500;

module.exports = function consents(svc) {
  const { db } = svc;

  svc.purposeKey = (key) => (typeof key === 'string' && KEY.test(key) ? key : null);

  const pair = (v, max, path, fields, long = false) => {
    if (v !== undefined && (v === null || typeof v !== 'object' || Array.isArray(v))) {
      fields[path] = 'invalid';
      return { en: '', th: '' };
    }
    const src = v || {};
    for (const k of Object.keys(src)) if (k !== 'en' && k !== 'th') fields[`${path}.${k}`] = 'unknown_field';
    const out = {};
    for (const lang of ['en', 'th']) {
      if (src[lang] !== undefined && src[lang] !== null && typeof src[lang] !== 'string') fields[`${path}.${lang}`] = 'invalid';
      out[lang] = long ? svc.long(src[lang], max) : svc.plain(src[lang], max);
    }
    return out;
  };

  svc.readPurpose = (given, { create }) => {
    const fields = {};
    const out = {};
    if (create) {
      if (!svc.purposeKey(given.key)) fields.key = 'invalid';
      out.key = given.key;
    }
    out.name = pair(given.name, NAME_MAX, 'name', fields);
    out.description = pair(given.description, DESC_MAX, 'description', fields, true);
    if (!AUDIENCES.includes(given.audience)) fields.audience = 'invalid';
    out.audience = given.audience;
    if (!create) {
      if (given.status !== 'active' && given.status !== 'retired') fields.status = 'invalid';
      out.status = given.status;
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (!out.name.en || !out.description.en) throw svc.fail(400, 'english_required');
    return out;
  };

  const systemFor = (user) => svc.purposes.systemPurposes().filter((p) => svc.featureOn(p.feature) && svc.inAudience(user, p.audience));

  const customItem = (p, cur) => {
    const given = Boolean(cur && cur.given && cur.textVersion === p.textVersion);
    return {
      key: p.key, source: 'custom', name: p.name, description: p.description, given, at: cur ? cur.at : null, href: null,
      outdated: Boolean(cur && cur.given && cur.textVersion !== p.textVersion), status: p.status,
    };
  };

  svc.myPurposes = async (user) => {
    const out = [];
    for (const p of systemFor(user)) {
      let state = null;
      try {
        state = await p.given(svc.ctx, user);
      } catch {
        state = null;
      }
      if (state === null || state === undefined) continue;
      const given = typeof state === 'object' ? state.given === true : state === true;
      out.push({ key: p.key, source: 'system', name: p.name, description: p.description, given, at: typeof state === 'object' ? state.at || null : null, href: p.href, outdated: false, status: 'active' });
    }
    const current = new Map((await db.currentConsents({ userId: user.id })).map((c) => [c.purposeKey, c]));
    const list = await db.listConsentPurposes({ status: 'active', audience: svc.audiencesOf(user), limit: 200 });
    for (const p of list) out.push(customItem(p, current.get(p.key)));
    return out;
  };

  svc.myHistory = async (user) => {
    const rows = await db.listConsents({ userId: user.id, limit: HISTORY });
    const keys = [...new Set(rows.map((r) => r.purposeKey))];
    const names = new Map();
    for (const k of keys) {
      const p = await db.getConsentPurpose(k);
      if (p) names.set(k, p.name);
    }
    return rows.map((r) => ({ purposeKey: r.purposeKey, name: names.get(r.purposeKey) || null, given: r.given, at: r.at }));
  };

  svc.setConsent = async (user, body) => {
    const given = svc.body(body, ['purposeKey', 'given']);
    const key = svc.purposeKey(given.purposeKey);
    if (typeof given.given !== 'boolean') throw svc.invalid({ given: 'invalid' });
    const p = key ? await db.getConsentPurpose(key) : null;
    if (!p || p.source !== 'custom' || !svc.inAudience(user, p.audience)) throw svc.fail(404, 'not_found');
    if (p.status !== 'active') throw svc.fail(409, 'purpose_retired');
    const row = await db.addConsent({ id: svc.newId('cn'), userId: user.id, purposeKey: p.key, textVersion: p.textVersion, given: given.given, at: svc.nowIso() });
    return { purpose: customItem(p, row) };
  };

  const officeItem = (p, counts) => ({
    key: p.key, source: 'custom', name: p.name, description: p.description, audience: p.audience, textVersion: p.textVersion, status: p.status, updatedAt: p.updatedAt, version: p.version,
    given: counts ? counts.given : 0, notGiven: counts ? counts.notGiven : 0,
  });

  svc.officePurposes = async (query) => {
    const { limit, offset } = svc.pageOf(query);
    const list = await db.listConsentPurposes({ limit, offset });
    const counts = new Map(list.length ? (await db.consentCounts({ purposeKeys: list.map((p) => p.key) })).map((c) => [c.purposeKey, c]) : []);
    const system = svc.purposes.systemPurposes().filter((p) => svc.featureOn(p.feature)).map((p) => ({ key: p.key, source: 'system', name: p.name, description: p.description, audience: p.audience, href: p.href }));
    return { items: list.map((p) => officeItem(p, counts.get(p.key))), total: await db.countConsentPurposes({}), system };
  };

  svc.purposeForOffice = async (key) => {
    const k = svc.purposeKey(key);
    const p = k ? await db.getConsentPurpose(k) : null;
    if (!p || p.source !== 'custom') throw svc.fail(404, 'not_found');
    return p;
  };

  svc.createPurpose = async (user, given) => {
    const v = svc.readPurpose(given, { create: true });
    if (svc.purposes.systemPurpose(v.key)) throw svc.fail(409, 'purpose_exists');
    try {
      const p = await db.saveConsentPurpose({ key: v.key, source: 'custom', feature: null, name: v.name, description: v.description, audience: v.audience, textVersion: 1,
        status: 'active', createdBy: user.id, updatedAt: svc.nowIso() }, { expectedVersion: 0 });
      svc.audit({ action: 'consent_purpose_saved', name: `${p.key} text=${p.textVersion} status=${p.status}` }, user);
      return { purpose: officeItem(p) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'purpose_exists');
      throw err;
    }
  };

  svc.updatePurpose = async (user, key, given) => {
    const version = svc.versionOf(given);
    const cur = await svc.purposeForOffice(key);
    if (cur.version !== version) throw svc.fail(409, 'purpose_changed');
    const v = svc.readPurpose(given, { create: false });
    const changed = JSON.stringify([cur.name, cur.description]) !== JSON.stringify([v.name, v.description]);
    try {
      const p = await db.saveConsentPurpose({ ...cur, name: v.name, description: v.description, audience: v.audience, status: v.status,
        textVersion: changed ? cur.textVersion + 1 : cur.textVersion, updatedAt: svc.nowIso() }, { expectedVersion: version });
      svc.audit({ action: 'consent_purpose_saved', name: `${p.key} text=${p.textVersion} status=${p.status}` }, user);
      return { purpose: officeItem(p) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'purpose_changed');
      throw err;
    }
  };

  const unitName = (id) => {
    const tree = svc.access.tree();
    const u = id && tree && tree.byId ? tree.byId.get(id) : null;
    return u && u.name ? u.name : null;
  };

  svc.logHolders = async (user, key, list) => {
    const AL = require('../access-log');
    for (let i = 0; i < list.length; i += CHUNK) {
      await AL.log(svc.ctx, { viewer: user, what: 'privacy.consents', ref: key, subjects: list.slice(i, i + CHUNK).map((h) => ({ id: h.userId, unitId: h.unitId || null })) });
    }
  };

  const holderItem = (h) => ({ userId: h.userId, name: h.name, studentId: h.studentId, unitId: h.unitId, unitName: unitName(h.unitId), at: h.at });

  svc.holders = async (user, key, query) => {
    const p = await svc.purposeForOffice(key);
    const { limit, offset } = svc.pageOf(query);
    const list = await db.listConsentHolders({ purposeKey: p.key, limit, offset });
    await svc.logHolders(user, p.key, list);
    return { items: list.map(holderItem), total: await db.countConsentHolders({ purposeKey: p.key }) };
  };

  svc.holdersExport = async (user, key) => {
    const p = await svc.purposeForOffice(key);
    const out = [];
    for (let offset = 0; offset < EXPORT_MAX; offset += 1000) {
      const list = await db.listConsentHolders({ purposeKey: p.key, limit: 1000, offset });
      out.push(...list);
      if (list.length < 1000) break;
    }
    await svc.logHolders(user, p.key, out);
    return { purpose: p, rows: out.map(holderItem) };
  };
};
