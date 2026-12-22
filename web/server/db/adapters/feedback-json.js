'use strict';

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const FIELDS = ['unitId', 'topic', 'subject', 'text', 'anonymous', 'senderId', 'followHash', 'createdOn', 'status', 'closedReason', 'replies', 'updatedAt', 'closedOn'];
const STAFF_FIELDS = ['unitId', 'status', 'closedReason', 'replies', 'updatedAt', 'closedOn'];
const byRecent = (a, b) => String(b.createdOn).localeCompare(String(a.createdOn)) || a.id.localeCompare(b.id);

module.exports = function feedbackJson({ data, persist, copy, ConflictError }) {
  data.feedback = data.feedback || [];
  const itemOf = (id) => data.feedback.find((f) => f.id === id) || null;
  const matches = ({ unitIds, status, topic, anonymous, senderId, q, from, to, updatedSince } = {}) => {
    const since = updatedSince ? Date.parse(updatedSince) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const statuses = asList(status);
    const topics = asList(topic);
    const needle = typeof q === 'string' && q ? q.toLowerCase() : '';
    return (f) => (!units || units.has(f.unitId)) && (!statuses || statuses.includes(f.status)) && (!topics || topics.includes(f.topic))
      && (anonymous === undefined || anonymous === null || f.anonymous === Boolean(anonymous)) && (!senderId || f.senderId === senderId)
      && (!needle || f.subject.toLowerCase().includes(needle)) && (!from || f.createdOn >= from) && (!to || f.createdOn <= to)
      && (since === null || (Boolean(f.updatedAt) && Date.parse(f.updatedAt) >= since));
  };

  return {
    async addFeedback(item) {
      if (!item || typeof item.id !== 'string' || !item.id) throw new Error('feedback needs an id');
      if (item.anonymous && item.senderId) throw new Error('an anonymous item holds no sender');
      if (data.feedback.some((f) => f.id === item.id)) throw new ConflictError('id');
      if (item.followHash && data.feedback.some((f) => f.followHash === item.followHash)) throw new ConflictError('follow');
      const row = { id: item.id };
      for (const k of FIELDS) row[k] = item[k] === undefined ? null : JSON.parse(JSON.stringify(item[k]));
      row.anonymous = Boolean(row.anonymous);
      row.replies = Array.isArray(row.replies) ? row.replies : [];
      row.version = 1;
      data.feedback.push(row);
      data.feedback.sort((a, b) => a.id.localeCompare(b.id));
      await persist();
      return copy(row);
    },

    async getFeedback(id) {
      const f = itemOf(id);
      return f ? copy(f) : null;
    },

    async findFeedbackByFollow(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      const f = data.feedback.find((x) => x.followHash === hash);
      return f ? copy(f) : null;
    },

    async listFeedback({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.feedback.filter(matches(filter)).sort(byRecent), limit, offset).map(copy);
    },

    async countFeedback(filter = {}) {
      return data.feedback.filter(matches(filter)).length;
    },

    async saveFeedback(item, { expectedVersion = 0 } = {}) {
      const i = data.feedback.findIndex((f) => f.id === item.id);
      const cur = i >= 0 ? data.feedback[i] : null;
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { ...cur };
      for (const k of STAFF_FIELDS) if (item[k] !== undefined) row[k] = JSON.parse(JSON.stringify(item[k]));
      row.version = cur.version + 1;
      data.feedback[i] = row;
      await persist();
      return copy(row);
    },

    async feedbackCounts({ unitIds, from, to } = {}) {
      const out = new Map();
      for (const f of data.feedback.filter(matches({ unitIds, from, to }))) {
        const key = `${f.unitId}|${f.topic}|${f.status}`;
        const cur = out.get(key) || { unitId: f.unitId, topic: f.topic, status: f.status, count: 0 };
        cur.count += 1;
        out.set(key, cur);
      }
      return [...out.values()].sort((a, b) => a.unitId.localeCompare(b.unitId) || a.topic.localeCompare(b.topic) || a.status.localeCompare(b.status));
    },

    async countFeedbackNamedBefore({ day }) {
      return data.feedback.filter((f) => !f.anonymous && f.senderId && f.status === 'closed' && f.closedOn && f.closedOn < day).length;
    },

    async anonymiseFeedbackBefore({ day, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let changed = 0;
      for (let i = 0; i < data.feedback.length && changed < max; i += 1) {
        const f = data.feedback[i];
        if (f.anonymous || !f.senderId || f.status !== 'closed' || !f.closedOn || !(f.closedOn < day)) continue;
        data.feedback[i] = { ...f, senderId: null, version: f.version + 1 };
        changed += 1;
      }
      if (changed) await persist();
      return changed;
    },
  };
};
