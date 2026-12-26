'use strict';

const crypto = require('node:crypto');

const JOB = /^[a-z][a-z0-9_.-]{0,99}$/;
const DAY = 864e5;

const msOf = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new TypeError('time must be milliseconds');
  return Math.floor(n);
};
const nameOf = (name) => {
  if (typeof name !== 'string' || !JOB.test(name)) throw new TypeError('bad job name');
  return name;
};
const keyOf = (key) => {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(key)) throw new TypeError('bad session key');
  return key;
};
const holderOf = (holder) => {
  if (typeof holder !== 'string' || !holder || holder.length > 100) throw new TypeError('bad holder');
  return holder;
};

module.exports = function opsJson({ data, persist }) {
  const runs = new Map();
  const steps = () => (Array.isArray(data.signInSteps) ? data.signInSteps : []);
  const stepAt = (kind, key) => {
    const k = nameOf(kind);
    const id = keyOf(key);
    return steps().find((r) => r.kind === k && r.key === id) || null;
  };
  const stepOf = (r) => ({ key: r.key, kind: r.kind, userId: r.userId, data: JSON.parse(JSON.stringify(r.data)), expiresAt: r.expiresAt });

  return {
    async claimJobRun(name, { holder, leaseMs, gapMs = 0, now = Date.now() } = {}) {
      const key = nameOf(name);
      const who = holderOf(holder);
      const t = msOf(now);
      const lease = msOf(leaseMs);
      const gap = msOf(gapMs);
      const row = runs.get(key);
      if (row && row.leaseUntil > t) return false;
      if (row && gap > 0 && row.lastOkAt !== null && row.lastOkAt > t - gap) return false;
      runs.set(key, { holder: who, leaseUntil: t + lease, startedAt: t, lastOkAt: row ? row.lastOkAt : null });
      return true;
    },

    async renewJobRun(name, { holder, leaseMs, now = Date.now() } = {}) {
      const row = runs.get(nameOf(name));
      if (!row || row.holder !== holderOf(holder)) return false;
      row.leaseUntil = msOf(now) + msOf(leaseMs);
      return true;
    },

    async endJobRun(name, { holder, ok = false, now = Date.now() } = {}) {
      const row = runs.get(nameOf(name));
      if (!row || row.holder !== holderOf(holder)) return false;
      row.leaseUntil = msOf(now);
      if (ok === true) row.lastOkAt = row.startedAt;
      return true;
    },

    async claimOnce(key, { days = 60, now = Date.now() } = {}) {
      if (typeof key !== 'string' || !key || key.length > 500) throw new TypeError('bad key');
      key = crypto.createHash('sha256').update(key).digest('hex');
      const t = msOf(now);
      const keep = Math.max(1, Math.min(3650, Math.floor(Number(days) || 60)));
      const list = Array.isArray(data.sentOnce) ? data.sentOnce : [];
      const fresh = list.filter((r) => r && typeof r.key === 'string' && Date.parse(r.keepUntil) > t);
      if (fresh.some((r) => r.key === key)) return false;
      fresh.push({ key, at: new Date(t).toISOString(), keepUntil: new Date(t + keep * DAY).toISOString() });
      data.sentOnce = fresh;
      await persist();
      return true;
    },

    async createWebSession({ key, userId, expiresAt, lastSeen, device = '', createdAt }, { maxPerUser = 10 } = {}) {
      const list = Array.isArray(data.webSessions) ? data.webSessions : [];
      const row = { key: keyOf(key), userId: String(userId), expiresAt: msOf(expiresAt), lastSeen: msOf(lastSeen), device: String(device || '').slice(0, 80), createdAt: msOf(createdAt) };
      const kept = list.filter((r) => r.key !== row.key);
      kept.push(row);
      const mine = kept.filter((r) => r.userId === row.userId).sort((a, b) => a.createdAt - b.createdAt || (a.key < b.key ? -1 : 1));
      const drop = new Set(mine.slice(0, Math.max(0, mine.length - Math.max(1, Math.floor(Number(maxPerUser) || 10)))).map((r) => r.key));
      data.webSessions = kept.filter((r) => !drop.has(r.key));
      await persist();
      return true;
    },

    async getWebSession(key, { now = Date.now() } = {}) {
      const k = keyOf(key);
      const r = (data.webSessions || []).find((x) => x.key === k);
      return r && r.expiresAt > msOf(now) ? { ...r } : null;
    },

    async touchWebSession(key, lastSeen) {
      const k = keyOf(key);
      const r = (data.webSessions || []).find((x) => x.key === k);
      if (!r) return false;
      r.lastSeen = Math.max(r.lastSeen, msOf(lastSeen));
      await persist();
      return true;
    },

    async listWebSessions(userId, { now = Date.now() } = {}) {
      const t = msOf(now);
      return (data.webSessions || []).filter((r) => r.userId === String(userId) && r.expiresAt > t).sort((a, b) => a.createdAt - b.createdAt).map((r) => ({ ...r }));
    },

    async deleteWebSessions({ key, userId, createdBefore, expiredBy } = {}) {
      const list = Array.isArray(data.webSessions) ? data.webSessions : [];
      const k = key === undefined ? null : keyOf(key);
      const gone = (r) => (k !== null && r.key === k) || (userId !== undefined && r.userId === String(userId))
        || (createdBefore !== undefined && r.createdAt < msOf(createdBefore)) || (expiredBy !== undefined && r.expiresAt <= msOf(expiredBy));
      const kept = list.filter((r) => !gone(r));
      const n = list.length - kept.length;
      if (n) {
        data.webSessions = kept;
        await persist();
      }
      return n;
    },

    async saveSignInStep({ key, kind, userId, data: value = {}, expiresAt }, { now = Date.now() } = {}) {
      const row = { key: keyOf(key), kind: nameOf(kind), userId: String(userId), data: JSON.parse(JSON.stringify(value)), taken: false, expiresAt: msOf(expiresAt) };
      const t = msOf(now);
      const kept = steps().filter((r) => r.expiresAt > t);
      const free = !kept.some((r) => r.kind === row.kind && r.key === row.key);
      data.signInSteps = free ? [...kept, row] : kept;
      await persist();
      return free;
    },

    async takeSignInStep(kind, key, { now = Date.now() } = {}) {
      const t = msOf(now);
      const r = stepAt(kind, key);
      if (!r || r.taken || r.expiresAt <= t) return null;
      r.taken = true;
      await persist();
      return stepOf(r);
    },

    async returnSignInStep(kind, key) {
      const r = stepAt(kind, key);
      if (!r || !r.taken) return false;
      r.taken = false;
      await persist();
      return true;
    },

    async finishSignInStep(kind, key) {
      const r = stepAt(kind, key);
      if (!r || !r.taken) return false;
      data.signInSteps = steps().filter((x) => x !== r);
      await persist();
      return true;
    },

    async listSignInSteps(kind, userId, { now = Date.now() } = {}) {
      const k = nameOf(kind);
      const t = msOf(now);
      return steps().filter((r) => r.kind === k && r.userId === String(userId) && r.expiresAt > t)
        .sort((a, b) => a.expiresAt - b.expiresAt || (a.key < b.key ? -1 : 1)).map(stepOf);
    },

    async endSignInSteps(kind, userId, { exceptKey = '', exceptData = null } = {}) {
      const k = nameOf(kind);
      const spared = (r) => r.key === String(exceptKey) || (exceptData && Object.entries(exceptData).every(([name, v]) => r.data[name] === v));
      const list = steps();
      const kept = list.filter((r) => r.kind !== k || r.userId !== String(userId) || spared(r));
      const n = list.length - kept.length;
      if (n) {
        data.signInSteps = kept;
        await persist();
      }
      return n;
    },

    async existingCaseIds(ids) {
      const want = new Set((Array.isArray(ids) ? ids : []).map(String));
      if (!want.size) return [];
      return (data.cases || []).filter((c) => c && want.has(c.id)).map((c) => c.id);
    },
  };
};
