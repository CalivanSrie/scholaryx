'use strict';

const crypto = require('node:crypto');
const { parseEntry, entryText } = require('../network');

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KEY_TEXT = /^scx_([0-9A-HJKMNP-TV-Z]{8})_([A-Za-z0-9_-]{43})$/;
const ID = /^ak_[0-9a-f-]{36}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REVEAL_MS = 24 * 3600 * 1000;
const WARN_DAYS = 14;
const MAX_ALLOW = 20;
const CREATE_KEYS = ['name', 'note', 'scopes', 'unitId', 'allowFrom', 'ratePerMinute', 'expiresOn', 'password', 'code'];
const CHANGE_KEYS = ['version', 'password', 'code'];
const PROOF_KEYS = ['password', 'code'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const hashOf = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

function newPrefix() {
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => CROCKFORD[b & 31]).join('');
}

const newSecret = () => crypto.randomBytes(32).toString('base64url');

module.exports = function keys(svc) {
  const { db } = svc;
  const locks = new Map();
  const serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };
  const clean = (v, max) => svc.text(typeof v === 'string' ? v.replace(CONTROL, ' ') : '', max);
  const bodyOf = (body, allowed) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!allowed.includes(k)) fields[k] = 'unknown_setting';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return body;
  };
  const versionOf = (body) => {
    if (!Number.isInteger(body.version) || body.version < 1) throw svc.invalid({ version: 'invalid' });
    return body.version;
  };
  const idOf = (id) => {
    if (typeof id !== 'string' || !ID.test(id)) throw svc.fail(404, 'not_found');
    return id;
  };
  const note = (action, k, user, extra = '') => svc.audit({ action, name: `${k.id} scopes=${k.scopes.join('+')}${extra}` }, user);

  svc.keyText = (prefix, secret) => `scx_${prefix}_${secret}`;
  svc.parseKey = (text) => {
    const m = KEY_TEXT.exec(String(text || ''));
    return m ? { prefix: m[1], secret: m[2], text: m[0] } : null;
  };
  svc.hashOf = hashOf;
  svc.REVEAL_MS = REVEAL_MS;
  svc.WARN_DAYS = WARN_DAYS;

  svc.effectiveStatus = (k, today = svc.today()) => (k.status === 'active' && k.expiresOn && k.expiresOn < today ? 'expired' : k.status);

  svc.keyView = (k, user = null) => {
    const status = svc.effectiveStatus(k);
    return {
      id: k.id, name: k.name, note: k.note, prefix: k.prefix, scopes: [...k.scopes], unit: svc.unitView(k.unitId), allowFrom: [...k.allowFrom], ratePerMinute: k.ratePerMinute,
      expiresOn: k.expiresOn, status, personal: svc.personal(k.scopes), caseId: k.caseId, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, version: k.version,
      mine: Boolean(user) && k.createdBy === user.id,
      canReveal: Boolean(user) && k.createdBy === user.id && status === 'active' && Boolean(k.revealUntil) && Date.parse(k.revealUntil) > svc.clock(),
      revealUntil: Boolean(user) && k.createdBy === user.id && status === 'active' && k.revealUntil ? k.revealUntil : null,
    };
  };

  async function keyOr404(id) {
    const k = await db.getApiKey(idOf(id));
    if (!k) throw svc.fail(404, 'not_found');
    return k;
  }

  async function freshPrefix() {
    for (let i = 0; i < 8; i += 1) {
      const p = newPrefix();
      if (!(await db.getApiKeyByPrefix(p))) return p;
    }
    throw svc.fail(409, 'try_again');
  }

  function readKey(body) {
    const cfg = svc.config();
    const fields = {};
    const name = clean(body.name, 61);
    if (!name || Array.from(name).length > 60) fields.name = name ? 'too_long' : 'required';
    const noteText = clean(body.note, 201);
    if (Array.from(noteText).length > 200) fields.note = 'too_long';
    const live = svc.liveScopes();
    let scopes = [];
    if (!Array.isArray(body.scopes) || !body.scopes.length || body.scopes.length > 10) fields.scopes = 'required';
    else {
      scopes = [...new Set(body.scopes.filter((s) => typeof s === 'string'))];
      if (scopes.length !== body.scopes.length || scopes.some((s) => !live.includes(s))) fields.scopes = 'invalid';
      scopes = Object.keys(svc.SCOPES).filter((s) => scopes.includes(s));
    }
    const tree = svc.access.tree();
    let unitId = typeof body.unitId === 'string' && body.unitId ? body.unitId : tree.rootId;
    if (!tree.byId.has(unitId)) {
      fields.unitId = 'invalid';
      unitId = tree.rootId;
    }
    const allowFrom = [];
    if (body.allowFrom !== undefined && body.allowFrom !== null) {
      if (!Array.isArray(body.allowFrom) || body.allowFrom.length > MAX_ALLOW) fields.allowFrom = 'invalid';
      else {
        for (const a of body.allowFrom) {
          const e = parseEntry(typeof a === 'string' ? a : '');
          if (e.error) {
            fields.allowFrom = e.error;
            break;
          }
          const t = entryText(e);
          if (!allowFrom.includes(t)) allowFrom.push(t);
        }
      }
    }
    let rate = cfg.defaultRate;
    if (body.ratePerMinute !== undefined && body.ratePerMinute !== null) {
      if (!Number.isInteger(body.ratePerMinute) || body.ratePerMinute < 1 || body.ratePerMinute > 600) fields.ratePerMinute = 'out_of_range';
      else rate = body.ratePerMinute;
    }
    const today = svc.today();
    const last = svc.addDays(today, cfg.maxDays);
    let expiresOn = last;
    if (body.expiresOn !== undefined && body.expiresOn !== null && body.expiresOn !== '') {
      if (typeof body.expiresOn !== 'string' || !DATE.test(body.expiresOn) || Number.isNaN(Date.parse(`${body.expiresOn}T00:00:00Z`))) fields.expiresOn = 'invalid';
      else if (body.expiresOn <= today || body.expiresOn > last) fields.expiresOn = 'out_of_range';
      else expiresOn = body.expiresOn;
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { name, note: noteText, scopes, unitId, allowFrom, ratePerMinute: rate, expiresOn };
  }

  svc.listKeys = async (user, query) => {
    svc.requireManager(user);
    const asked = svc.get(query, 'status');
    if (asked && !['pending', 'active', 'revoked', 'expired'].includes(asked)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = asked ? { statuses: [asked] } : {};
    const [list, total] = await Promise.all([db.listApiKeys({ ...filter, limit, offset }), db.countApiKeys(filter)]);
    const tree = svc.access.tree();
    return {
      keys: list.map((k) => svc.keyView(k, user)), total, limit, offset, today: svc.today(), settings: svc.config(),
      scopes: svc.liveScopes().map((key) => ({ key, personal: svc.SCOPES[key].personal })),
      units: tree.list.filter((u) => u.active !== false).slice(0, 2000).map((u) => ({ id: u.id, kind: u.kind, code: u.code || '', name: u.name || {}, root: u.id === tree.rootId })),
    };
  };

  svc.getKey = async (user, id) => {
    svc.requireManager(user);
    const k = await keyOr404(id);
    return { key: svc.keyView(k, user) };
  };

  svc.createKey = async (user, body, { prove }) => {
    svc.requireManager(user);
    bodyOf(body, CREATE_KEYS);
    const given = readKey(body);
    const cfg = svc.config();
    return serial('create', async () => {
      const open = await db.countApiKeys({ statuses: ['active', 'pending'] });
      if (open >= cfg.maxKeys) throw svc.fail(409, 'too_many_keys');
      await prove();
      const personal = svc.personal(given.scopes);
      if (personal) svc.requireEngine();
      const prefix = await freshPrefix();
      const secret = newSecret();
      const text = svc.keyText(prefix, secret);
      const id = `ak_${crypto.randomUUID()}`;
      const caseId = personal ? `wf_${crypto.randomBytes(12).toString('base64url')}` : null;
      const saved = await db.saveApiKey({
        id, ...given, prefix, secretHash: personal ? hashOf(svc.keyText(prefix, newSecret())) : hashOf(text), status: personal ? 'pending' : 'active', caseId,
        revealUntil: null, createdBy: user.id, approvedBy: null, createdAt: svc.nowIso(), lastUsedAt: null,
      }, { expectedVersion: 0 });
      if (personal) {
        try {
          await svc.requireEngine().start({
            id: caseId, type: svc.TYPE, subjectUserId: user.id, createdBy: user.id, unitId: svc.rootId(),
            title: { en: `API key with personal data: ${given.name}`, th: `คีย์ API ที่อ่านข้อมูลส่วนบุคคล: ${given.name}` },
            payload: { keyId: id, scopes: given.scopes, version: saved.version },
          });
        } catch (err) {
          const now = await db.getApiKey(id);
          if (now && now.status === 'pending') await db.saveApiKey({ ...now, status: 'revoked', caseId: null }, { expectedVersion: now.version }).catch(() => {});
          throw err;
        }
        note('api_key_created', saved, user, ' pending');
        return { key: svc.keyView(await db.getApiKey(id), user), caseId };
      }
      note('api_key_created', saved, user);
      return { key: svc.keyView(saved, user), secret: text };
    });
  };

  svc.revealKey = async (user, id, body, { prove }) => {
    svc.requireManager(user);
    bodyOf(body || {}, PROOF_KEYS);
    const k0 = await keyOr404(id);
    return serial(k0.id, async () => {
      const k = await keyOr404(id);
      const ok = k.createdBy === user.id && svc.effectiveStatus(k) === 'active' && k.revealUntil && Date.parse(k.revealUntil) > svc.clock();
      if (!ok) throw svc.fail(409, 'reveal_unavailable');
      await prove();
      const secret = newSecret();
      const text = svc.keyText(k.prefix, secret);
      const saved = await db.saveApiKey({ ...k, secretHash: hashOf(text), revealUntil: null }, { expectedVersion: k.version });
      note('api_key_revealed', saved, user);
      return { key: svc.keyView(saved, user), secret: text };
    });
  };

  svc.rotateKey = async (user, id, body, { prove }) => {
    svc.requireManager(user);
    bodyOf(body, CHANGE_KEYS);
    const version = versionOf(body);
    const k0 = await keyOr404(id);
    return serial(k0.id, async () => {
      const k = await keyOr404(id);
      if (k.version !== version) throw svc.fail(409, 'key_changed');
      if (svc.effectiveStatus(k) !== 'active') throw svc.fail(409, 'key_not_active');
      await prove();
      const text = svc.keyText(k.prefix, newSecret());
      const saved = await db.saveApiKey({ ...k, secretHash: hashOf(text), revealUntil: null }, { expectedVersion: k.version });
      note('api_key_rotated', saved, user);
      return { key: svc.keyView(saved, user), secret: text };
    });
  };

  svc.revokeKey = async (user, id, body, { prove }) => {
    svc.requireManager(user);
    bodyOf(body, CHANGE_KEYS);
    const version = versionOf(body);
    const k0 = await keyOr404(id);
    return serial(k0.id, async () => {
      const k = await keyOr404(id);
      if (k.version !== version) throw svc.fail(409, 'key_changed');
      if (k.status === 'revoked') return { key: svc.keyView(k, user) };
      await prove();
      const saved = await db.saveApiKey({ ...k, status: 'revoked', revealUntil: null, caseId: null }, { expectedVersion: k.version });
      if (k.caseId) await svc.cancelCase(k.caseId, user);
      note('api_key_revoked', saved, user);
      return { key: svc.keyView(saved, user) };
    });
  };

  svc.cancelCase = async (caseId, user) => {
    const e = svc.flow();
    const c = e && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    if (!c || c.status !== 'pending') return;
    try {
      await e.cancel(c.id, user || c.createdBy, { authorised: true });
    } catch (err) {
      svc.log.warn(`[integrations] could not cancel the open approval: ${err.code || 'failed'}`);
    }
  };

  const dayStart = (day) => (day ? `${day}T00:00:00.000Z` : '');
  function rangeOf(query) {
    const read = (k) => {
      const v = svc.get(query, k);
      if (!v) return '';
      if (DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return k === 'to' ? dayStart(svc.addDays(v, 1)) : dayStart(v);
      throw svc.invalid({ [k]: 'invalid' });
    };
    return { from: read('from'), to: read('to') };
  }

  svc.keyCalls = async (user, id, query) => {
    svc.requireManager(user);
    const k = await keyOr404(id);
    const { from, to } = rangeOf(query);
    const { limit, offset } = svc.pageOf(query);
    const filter = { keyId: k.id, from: from || undefined, to: to || undefined };
    const [list, total, byRoute] = await Promise.all([db.listApiCalls({ ...filter, limit, offset }), db.countApiCalls(filter), db.apiCallStats(filter)]);
    return {
      calls: list.map((c) => ({ id: c.id, method: c.method, route: c.route, status: c.status, ms: c.ms, ip: c.ip, rows: c.rows, at: c.at })),
      total, limit, offset, byRoute,
    };
  };

  async function keyFor(c) {
    const p = c.payload || {};
    return typeof p.keyId === 'string' && ID.test(p.keyId) ? db.getApiKey(p.keyId) : null;
  }

  svc.guard = async (c, { action }) => {
    if (action === 'cancel') return;
    const k = await keyFor(c);
    if (!k || k.caseId !== c.id || k.status !== 'pending' || !svc.on()) throw svc.fail(409, 'key_changed');
  };

  svc.eligible = async (c, user, step) => {
    const k = await keyFor(c);
    if (!k || k.caseId !== c.id || k.status !== 'pending' || !svc.holds(user) || user.id === k.createdBy) return false;
    return svc.approver.eligible(c, user, step);
  };

  svc.onDecided = async (c) => {
    const k = await keyFor(c);
    if (!k || k.caseId !== c.id || k.status !== 'pending') return;
    if (c.status === 'approved') {
      const last = [...(c.history || [])].reverse().find((h) => h && h.action === 'approve' && h.by);
      const saved = await db.saveApiKey({
        ...k, status: 'active', caseId: null, approvedBy: last ? last.by : null, revealUntil: new Date(svc.clock() + REVEAL_MS).toISOString(),
      }, { expectedVersion: k.version });
      note('api_key_approved', saved, null);
    } else if (['rejected', 'cancelled', 'returned'].includes(c.status)) {
      const saved = await db.saveApiKey({ ...k, status: 'revoked', caseId: null }, { expectedVersion: k.version });
      note('api_key_revoked', saved, null, ` case=${c.status}`);
    }
  };

  svc.runExpire = async () => {
    if (!svc.on()) return { skipped: 'off' };
    if (svc.mode() === 'demo' || svc.modeNow() === 'demo') return { skipped: 'mode' };
    const today = svc.today();
    let expired = 0;
    const list = await db.listApiKeys({ statuses: ['active', 'pending'], limit: 200 });
    for (const k of list) {
      if (!k.expiresOn || k.expiresOn >= today) continue;
      try {
        const saved = await db.saveApiKey({ ...k, status: 'expired', revealUntil: null, caseId: null }, { expectedVersion: k.version });
        if (k.caseId) await svc.cancelCase(k.caseId, null);
        note('api_key_expired', saved, null);
        expired += 1;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    return { expired };
  };
};

module.exports.KEY_TEXT = KEY_TEXT;
module.exports.hashOf = hashOf;
