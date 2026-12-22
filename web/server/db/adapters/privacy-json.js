'use strict';

const { newestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const OPEN = new Set(['open', 'in_progress']);
const CLOSED = new Set(['answered', 'refused', 'withdrawn']);
const NOTICE_FIELDS = ['kind', 'audience', 'number', 'title', 'blocks', 'status', 'template', 'publishedAt', 'publishedBy', 'createdBy', 'createdAt', 'updatedAt'];
const kindOf = (n) => (n && n.kind) || 'privacy';
const PURPOSE_FIELDS = ['source', 'feature', 'name', 'description', 'audience', 'textVersion', 'status', 'createdBy', 'updatedAt'];
const REQUEST_FIELDS = ['ref', 'userId', 'kind', 'sealed', 'status', 'dueOn', 'answerSealed', 'refusedReason', 'handledBy', 'idemKey', 'idemHash', 'createdAt', 'updatedAt', 'closedAt'];
const lim = (n, max = LIMIT) => Math.max(0, Math.min(max, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
const asc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const iso = (v) => (v ? new Date(v).toISOString() : null);

module.exports = function privacyJson({ data, persist, copy, ConflictError }) {
  data.privacyNotices = data.privacyNotices || [];
  data.privacyAcks = data.privacyAcks || [];
  data.consentPurposes = data.consentPurposes || [];
  data.consents = data.consents || [];
  data.privacyRequests = data.privacyRequests || [];

  const users = () => new Map((data.users || []).map((u) => [u.id, u]));
  const noticeOf = (id) => data.privacyNotices.find((n) => n.id === String(id)) || null;
  const purposeOf = (key) => data.consentPurposes.find((p) => p.key === String(key)) || null;
  const requestOf = (id) => data.privacyRequests.find((r) => r.id === String(id)) || null;
  const closedSealedBefore = (before) => {
    const cut = Date.parse(before);
    return (r) => !Number.isNaN(cut) && CLOSED.has(r.status) && Boolean(r.closedAt) && Date.parse(r.closedAt) < cut && Boolean(r.sealed || r.answerSealed);
  };

  const noticeMatch = ({ kind, audience, status } = {}) => {
    const k = asList(kind);
    const a = asList(audience);
    const s = asList(status);
    return (n) => (!k || k.includes(kindOf(n))) && (!a || a.includes(n.audience)) && (!s || s.includes(n.status));
  };
  const noticeOut = (n) => (n ? { ...copy(n), kind: kindOf(n), template: n.template || null } : null);
  const noticeOrder = (a, b) => desc(a.updatedAt || '', b.updatedAt || '') || desc(a.id, b.id);

  const purposeMatch = ({ status, audience } = {}) => {
    const s = asList(status);
    const a = asList(audience);
    return (p) => (!s || s.includes(p.status)) && (!a || a.includes(p.audience));
  };

  const consentMatch = ({ userId, purposeKey } = {}) => {
    const keys = asList(purposeKey);
    return (c) => (!userId || c.userId === String(userId)) && (!keys || keys.includes(c.purposeKey));
  };
  const consentOrder = (a, b) => desc(a.at, b.at);

  const latest = (purposeKeys = null) => {
    const keys = purposeKeys ? new Set(purposeKeys) : null;
    const out = new Map();
    for (const c of data.consents) {
      if (keys && !keys.has(c.purposeKey)) continue;
      const k = `${c.userId}|${c.purposeKey}`;
      const was = out.get(k);
      if (!was || consentOrder(c, was) <= 0) out.set(k, c);
    }
    return [...out.values()];
  };
  const givenNow = (c) => {
    const p = purposeOf(c.purposeKey);
    return c.given === true && Boolean(p) && Number(p.textVersion) === Number(c.textVersion);
  };

  const requestMatch = ({ userId, status, kind, open, dueBefore, closedSince, ids } = {}) => {
    const s = asList(status);
    const k = asList(kind);
    const only = asList(ids);
    const since = closedSince ? Date.parse(closedSince) : NaN;
    return (r) => (!userId || r.userId === String(userId)) && (!s || s.includes(r.status)) && (!k || k.includes(r.kind))
      && (open === undefined || open === null || OPEN.has(r.status) === Boolean(open)) && (!dueBefore || r.dueOn <= String(dueBefore))
      && (Number.isNaN(since) || (r.closedAt && Date.parse(r.closedAt) >= since)) && (!only || only.includes(r.id));
  };
  const requestOrder = (sort) => (sort === 'due'
    ? (a, b) => asc(a.dueOn, b.dueOn) || asc(a.createdAt, b.createdAt) || asc(a.id, b.id)
    : (a, b) => desc(a.createdAt, b.createdAt) || desc(a.id, b.id));

  const saveRow = async (list, key, row, fields, { expectedVersion } = {}, extraCheck = () => {}) => {
    const id = String(row[key]);
    const cur = list.find((x) => x[key] === id);
    if (expectedVersion === 0) {
      if (cur) throw new ConflictError(key === 'key' ? 'key' : 'version');
      extraCheck(null);
      const fresh = { [key]: id, version: 1 };
      for (const f of fields) fresh[f] = copy(row[f] === undefined ? null : row[f]);
      list.push(fresh);
      await persist();
      return copy(fresh);
    }
    if (!cur || (Number(cur.version) || 1) !== Number(expectedVersion)) throw new ConflictError('version');
    extraCheck(cur);
    for (const f of fields) if (row[f] !== undefined) cur[f] = copy(row[f]);
    cur.version = Number(expectedVersion) + 1;
    await persist();
    return copy(cur);
  };

  return {
    async getPrivacyNotice(id) {
      return noticeOut(noticeOf(id));
    },

    async listPrivacyNotices({ limit = 50, offset = 0, ...filter } = {}) {
      return data.privacyNotices.filter(noticeMatch(filter)).sort(noticeOrder).slice(off(offset), off(offset) + lim(limit)).map(noticeOut);
    },

    async countPrivacyNotices(filter = {}) {
      return data.privacyNotices.filter(noticeMatch(filter)).length;
    },

    async savePrivacyNotice(n, opts = {}) {
      const row = { ...n, updatedAt: iso(n.updatedAt) || new Date().toISOString() };
      if (opts.expectedVersion === 0) row.kind = kindOf(n);
      return noticeOut(await saveRow(data.privacyNotices, 'id', row, NOTICE_FIELDS, opts, (cur) => {
        if (cur && cur.status !== 'draft' && n.status === 'draft') throw new ConflictError('version');
      }));
    },

    async publishPrivacyNotice({ id, expectedVersion, by, at } = {}) {
      const cur = noticeOf(id);
      if (!cur || cur.status !== 'draft' || (Number(cur.version) || 1) !== Number(expectedVersion)) throw new ConflictError('version');
      const when = iso(at) || new Date().toISOString();
      const same = (n) => n.audience === cur.audience && kindOf(n) === kindOf(cur);
      for (const n of data.privacyNotices) {
        if (same(n) && n.status === 'published') Object.assign(n, { status: 'retired', updatedAt: when, version: (Number(n.version) || 1) + 1 });
      }
      const number = data.privacyNotices.filter((n) => same(n) && Number.isInteger(n.number)).reduce((m, n) => Math.max(m, n.number), 0) + 1;
      Object.assign(cur, { status: 'published', number, publishedAt: when, publishedBy: by ? String(by) : null, updatedAt: when, version: Number(expectedVersion) + 1 });
      await persist();
      return noticeOut(cur);
    },

    async savePrivacyAck({ noticeId, userId, at } = {}) {
      const nid = String(noticeId || '');
      const uid = String(userId || '');
      if (!nid || !uid) throw new Error('an acknowledgement needs a notice and a person');
      const was = data.privacyAcks.find((a) => a.noticeId === nid && a.userId === uid);
      if (was) return copy(was);
      const row = { noticeId: nid, userId: uid, at: iso(at) || new Date().toISOString() };
      data.privacyAcks.push(row);
      await persist();
      return copy(row);
    },

    async getPrivacyAck({ noticeId, userId } = {}) {
      const a = data.privacyAcks.find((x) => x.noticeId === String(noticeId) && x.userId === String(userId));
      return a ? copy(a) : null;
    },

    async listPrivacyAcks({ userId, noticeId, limit = 50, offset = 0 } = {}) {
      return data.privacyAcks.filter((a) => (!userId || a.userId === String(userId)) && (!noticeId || a.noticeId === String(noticeId)))
        .sort((a, b) => desc(a.at, b.at) || desc(a.noticeId, b.noticeId)).slice(off(offset), off(offset) + lim(limit)).map(copy);
    },

    async countPrivacyAcks({ userId, noticeId } = {}) {
      return data.privacyAcks.filter((a) => (!userId || a.userId === String(userId)) && (!noticeId || a.noticeId === String(noticeId))).length;
    },

    async unackedNotice({ userId, audiences } = {}) {
      const uid = String(userId || '');
      const want = asList(audiences) || [];
      const acked = new Set(data.privacyAcks.filter((a) => a.userId === uid).map((a) => a.noticeId));
      const list = data.privacyNotices.filter((n) => n.status === 'published' && kindOf(n) === 'privacy' && want.includes(n.audience) && !acked.has(n.id))
        .sort((a, b) => desc(a.publishedAt || '', b.publishedAt || '') || desc(a.id, b.id));
      return list.length ? noticeOut(list[0]) : null;
    },

    async noticeAckCounts({ noticeId } = {}) {
      return { acked: data.privacyAcks.filter((a) => a.noticeId === String(noticeId)).length };
    },

    async getConsentPurpose(key) {
      const p = purposeOf(key);
      return p ? copy(p) : null;
    },

    async listConsentPurposes({ limit = 50, offset = 0, ...filter } = {}) {
      return data.consentPurposes.filter(purposeMatch(filter)).sort((a, b) => asc(a.key, b.key)).slice(off(offset), off(offset) + lim(limit)).map(copy);
    },

    async countConsentPurposes(filter = {}) {
      return data.consentPurposes.filter(purposeMatch(filter)).length;
    },

    async saveConsentPurpose(p, opts = {}) {
      return saveRow(data.consentPurposes, 'key', { ...p, updatedAt: iso(p.updatedAt) || new Date().toISOString() }, PURPOSE_FIELDS, opts);
    },

    async addConsent(c) {
      if (!c || typeof c.id !== 'string' || !c.id || !c.userId || !c.purposeKey) throw new Error('a consent row needs an id, a person and a purpose');
      if (data.consents.some((x) => x.id === c.id)) throw new ConflictError('id');
      const row = { id: c.id, userId: String(c.userId), purposeKey: String(c.purposeKey), textVersion: Number(c.textVersion) || 1, given: c.given === true, at: iso(c.at) || new Date().toISOString() };
      data.consents.push(row);
      await persist();
      return copy(row);
    },

    async listConsents({ limit = 50, offset = 0, ...filter } = {}) {
      return newestWrittenFirst(data.consents.filter(consentMatch(filter)), consentOrder).slice(off(offset), off(offset) + lim(limit)).map(copy);
    },

    async countConsents(filter = {}) {
      return data.consents.filter(consentMatch(filter)).length;
    },

    async currentConsents({ userId } = {}) {
      const uid = String(userId || '');
      return latest().filter((c) => c.userId === uid).sort((a, b) => asc(a.purposeKey, b.purposeKey)).map(copy);
    },

    async consentCounts({ purposeKeys } = {}) {
      const keys = asList(purposeKeys) || data.consentPurposes.map((p) => p.key);
      const out = new Map(keys.map((k) => [k, { purposeKey: k, given: 0, notGiven: 0 }]));
      for (const c of latest(keys)) {
        const e = out.get(c.purposeKey);
        if (givenNow(c)) e.given += 1;
        else e.notGiven += 1;
      }
      return [...out.values()];
    },

    async listConsentHolders({ purposeKey, limit = 50, offset = 0 } = {}) {
      const people = users();
      return latest([String(purposeKey || '')]).filter(givenNow)
        .map((c) => {
          const u = people.get(c.userId);
          return { userId: c.userId, name: u ? u.name || '' : '', studentId: u ? u.studentId || '' : '', unitId: u ? u.orgUnitId || null : null, at: c.at, textVersion: c.textVersion };
        })
        .sort((a, b) => asc(a.name, b.name) || asc(a.userId, b.userId))
        .slice(off(offset), off(offset) + lim(limit));
    },

    async countConsentHolders({ purposeKey } = {}) {
      return latest([String(purposeKey || '')]).filter(givenNow).length;
    },

    async getPrivacyRequest(id) {
      const r = requestOf(id);
      return r ? copy(r) : null;
    },

    async findPrivacyRequestByIdem({ userId, idemKey } = {}) {
      const r = data.privacyRequests.find((x) => x.userId === String(userId) && x.idemKey && x.idemKey === String(idemKey));
      return r ? copy(r) : null;
    },

    async listPrivacyRequests({ limit = 50, offset = 0, sort = 'newest', ...filter } = {}) {
      return data.privacyRequests.filter(requestMatch(filter)).sort(requestOrder(sort)).slice(off(offset), off(offset) + lim(limit)).map(copy);
    },

    async countPrivacyRequests(filter = {}) {
      return data.privacyRequests.filter(requestMatch(filter)).length;
    },

    async savePrivacyRequest(r, opts = {}) {
      return saveRow(data.privacyRequests, 'id', { ...r, updatedAt: iso(r.updatedAt) || new Date().toISOString() }, REQUEST_FIELDS, opts, (cur) => {
        const userId = cur ? cur.userId : String(r.userId);
        const kind = r.kind !== undefined ? r.kind : cur.kind;
        const status = r.status !== undefined ? r.status : cur.status;
        const id = String(r.id);
        if (!cur && data.privacyRequests.some((x) => x.ref === r.ref)) throw new ConflictError('ref');
        if (!cur && r.idemKey && data.privacyRequests.some((x) => x.userId === userId && x.idemKey === r.idemKey)) throw new ConflictError('idem');
        if (OPEN.has(status) && data.privacyRequests.some((x) => x.id !== id && x.userId === userId && x.kind === kind && OPEN.has(x.status))) throw new ConflictError('open');
      });
    },

    async countPrivacyRequestsBefore({ before } = {}) {
      return data.privacyRequests.filter(closedSealedBefore(before)).length;
    },

    async anonymisePrivacyRequestsBefore({ before, limit } = {}) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      const match = closedSealedBefore(before);
      const picked = data.privacyRequests.map((r, i) => [r, i]).filter(([r]) => match(r))
        .sort(([a], [b]) => asc(Date.parse(a.closedAt), Date.parse(b.closedAt)) || asc(a.id, b.id)).slice(0, max);
      for (const [r, i] of picked) data.privacyRequests[i] = { ...r, sealed: '', answerSealed: '', version: (Number(r.version) || 1) + 1 };
      if (picked.length) await persist();
      return picked.length;
    },
  };
};
