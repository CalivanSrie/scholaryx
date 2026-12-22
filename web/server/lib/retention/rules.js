'use strict';

const crypto = require('node:crypto');
const K = require('./kinds');

const REASON_MAX = 200;
const WAIT_DAYS = 7;
const PROPOSE_KEYS = ['days', 'version', 'password', 'code'];
const CHANGE_KEYS = ['version', 'reason', 'password', 'code'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

module.exports = function rules(svc) {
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

  const nowIso = () => new Date(svc.clock()).toISOString();
  const bodyOf = (body, keys) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!keys.includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(body.version) || body.version < 0) throw svc.invalid({ version: 'invalid' });
    return body;
  };
  const kindOr404 = (key) => {
    const kind = svc.kindOf(key);
    if (!kind) throw svc.fail(404, 'not_found');
    return kind;
  };
  const requireOffice = (user) => {
    if (!svc.holds(user)) throw svc.fail(403, 'forbidden');
  };
  const inRange = (kind, days) => Number.isInteger(days) && days >= kind.minDays && days <= kind.maxDays;
  const note = (action, kind, extra, user) => svc.audit({ action, name: `${kind.key}${extra ? ` ${extra}` : ''}` }, user);
  const save = (next, cur, user) => db.saveRetentionRule({ ...next, key: cur.key, updatedBy: user ? user.id : 'system', updatedAt: nowIso() }, { expectedVersion: cur.version });
  svc.requireOffice = requireOffice;

  async function cancelCase(caseId, user) {
    const e = svc.flow();
    const c = e && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    if (!c || c.status !== 'pending') return;
    try {
      await e.cancel(c.id, user, { authorised: true });
    } catch (err) {
      svc.log.warn(`[retention] could not cancel the open proposal: ${err.code || err.message}`);
    }
  }

  async function dropCase(cur, next, user) {
    const saved = await save({ ...cur, ...next, proposedDays: null, caseId: null }, cur, user);
    if (cur.caseId) await cancelCase(cur.caseId, user);
    return saved;
  }

  svc.office = async (user, query) => {
    requireOffice(user);
    const today = svc.today();
    const askKey = svc.get(query, 'key');
    const askDays = svc.get(query, 'days');
    let dryRun = null;
    if (askKey || askDays) {
      const kind = kindOr404(askKey.slice(0, 40));
      const days = Number(askDays);
      if (!inRange(kind, days)) throw svc.fail(400, 'out_of_range');
      dryRun = { key: kind.key, days, count: await svc.dryCount(kind, days, today) };
    }
    const kinds = [];
    for (const kind of svc.liveKinds()) {
      const rule = await svc.ruleOf(kind);
      kinds.push({
        ...svc.kindView(kind), rule: svc.ruleView(rule), count: await svc.dryCount(kind, rule.days, today),
        proposedCount: Number.isInteger(rule.proposedDays) ? await svc.dryCount(kind, rule.proposedDays, today) : null,
      });
    }
    return { today, waitDays: WAIT_DAYS, kinds, dryRun };
  };

  svc.propose = async (user, key, body, { prove }) => {
    requireOffice(user);
    const kind = kindOr404(key);
    bodyOf(body, PROPOSE_KEYS);
    if (!inRange(kind, body.days)) throw svc.fail(400, 'out_of_range');
    const days = body.days;
    return serial(kind.key, async () => {
      const cur = await svc.ruleOf(kind);
      if (cur.version !== body.version) throw svc.fail(409, 'rule_changed');
      if (cur.caseId) throw svc.fail(409, 'case_open');
      if (cur.status === 'held') throw svc.fail(409, 'rule_held');
      const active = cur.status === 'active';
      if (active && days === cur.days) return { rule: svc.ruleView(cur) };
      if (active && days > cur.days) {
        await prove();
        const saved = await save({ ...cur, days }, cur, user);
        note('retention_changed', kind, `days=${days}`, user);
        return { rule: svc.ruleView(saved) };
      }
      const e = svc.requireEngine();
      const count = await svc.dryCount(kind, days);
      await prove();
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      const saved = await save({ ...cur, status: active ? 'active' : 'proposed', proposedDays: days, caseId }, cur, user);
      try {
        await e.start({
          id: caseId, type: svc.TYPE, subjectUserId: user.id, createdBy: user.id, unitId: svc.rootId(),
          title: { en: `Data retention: ${kind.name.en}, ${days} days`, th: `ระยะเวลาเก็บข้อมูล: ${kind.name.th} ${days} วัน` },
          payload: { key: kind.key, days, version: saved.version, count },
        });
      } catch (err) {
        const now = await db.getRetentionRule(kind.key);
        if (now && now.caseId === caseId) await save({ ...now, status: active ? 'active' : 'off', proposedDays: null, caseId: null }, now, user).catch(() => {});
        throw err;
      }
      note('retention_proposed', kind, `days=${days} count=${count}`, user);
      return { rule: svc.ruleView(await svc.ruleOf(kind)), caseId };
    });
  };

  svc.hold = async (user, key, body, { prove }) => {
    requireOffice(user);
    const kind = kindOr404(key);
    bodyOf(body, CHANGE_KEYS);
    const reason = svc.text(typeof body.reason === 'string' ? body.reason.replace(CONTROL, ' ') : '', REASON_MAX);
    if (!reason) throw svc.invalid({ reason: 'required' });
    return serial(kind.key, async () => {
      const cur = await svc.ruleOf(kind);
      if (cur.version !== body.version) throw svc.fail(409, 'rule_changed');
      if (cur.status !== 'active') throw svc.fail(409, 'not_active');
      await prove();
      const saved = await dropCase(cur, { status: 'held', heldReason: reason }, user);
      note('retention_held', kind, '', user);
      return { rule: svc.ruleView(saved) };
    });
  };

  svc.release = async (user, key, body, { prove }) => {
    requireOffice(user);
    const kind = kindOr404(key);
    bodyOf(body, CHANGE_KEYS);
    return serial(kind.key, async () => {
      const cur = await svc.ruleOf(kind);
      if (cur.version !== body.version) throw svc.fail(409, 'rule_changed');
      if (cur.status !== 'held') throw svc.fail(409, 'not_held');
      await prove();
      const saved = await save({ ...cur, status: 'active', heldReason: null }, cur, user);
      note('retention_released', kind, '', user);
      return { rule: svc.ruleView(saved) };
    });
  };

  svc.turnOff = async (user, key, body, { prove }) => {
    requireOffice(user);
    const kind = kindOr404(key);
    bodyOf(body, CHANGE_KEYS);
    return serial(kind.key, async () => {
      const cur = await svc.ruleOf(kind);
      if (cur.version !== body.version) throw svc.fail(409, 'rule_changed');
      if (cur.status === 'off' && !cur.caseId) return { rule: svc.ruleView(cur) };
      await prove();
      const saved = await dropCase(cur, { status: 'off', effectiveOn: null, heldReason: null }, user);
      note('retention_off', kind, '', user);
      return { rule: svc.ruleView(saved) };
    });
  };

  svc.runs = async (user, query) => {
    requireOffice(user);
    const keys = svc.liveKinds().map((k) => k.key);
    const asked = svc.get(query, 'key');
    if (asked && !keys.includes(asked)) throw svc.invalid({ key: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { keys: asked ? [asked] : keys };
    if (!filter.keys.length) return { runs: [], total: 0, limit, offset };
    const [list, total] = await Promise.all([db.listRetentionRuns({ ...filter, limit, offset }), db.countRetentionRuns(filter)]);
    return {
      runs: list.map((r) => ({ id: r.id, key: r.key, name: K.get(r.key).name, before: r.before, removed: r.removed, ok: r.ok, error: r.error, at: r.at })),
      total, limit, offset,
    };
  };

  async function ruleFor(c) {
    const p = c.payload || {};
    return typeof p.key === 'string' && K.get(p.key) ? db.getRetentionRule(p.key) : null;
  }

  svc.guard = async (c, { action }) => {
    if (action === 'cancel') return;
    const p = c.payload || {};
    const cur = await ruleFor(c);
    if (!cur || cur.caseId !== c.id || cur.proposedDays !== p.days || !svc.kindOf(p.key)) throw svc.fail(409, 'rule_changed');
  };

  svc.eligible = async (c, user, step) => {
    const cur = await ruleFor(c);
    if (!cur || cur.caseId !== c.id || !svc.holds(user)) return false;
    return svc.approver.eligible(c, user, step);
  };

  svc.cancellable = (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending';

  svc.onDecided = async (c) => {
    const cur = await ruleFor(c);
    if (!cur || cur.caseId !== c.id) return;
    const kind = K.get(cur.key);
    if (c.status === 'approved' && Number.isInteger(cur.proposedDays)) {
      const effectiveOn = svc.addDays(svc.today(), WAIT_DAYS);
      await save({ ...cur, status: 'active', days: cur.proposedDays, proposedDays: null, caseId: null, effectiveOn, heldReason: null }, cur, null);
      note('retention_activated', kind, `days=${cur.proposedDays} from=${effectiveOn}`, null);
    } else if (['rejected', 'cancelled', 'returned'].includes(c.status)) {
      await save({ ...cur, status: cur.status === 'proposed' ? 'off' : cur.status, proposedDays: null, caseId: null }, cur, null);
    }
  };
};

module.exports.WAIT_DAYS = WAIT_DAYS;
