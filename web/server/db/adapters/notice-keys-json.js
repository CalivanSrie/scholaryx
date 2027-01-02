// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const TOUCH_MS = 10 * 60 * 1000;
const FIELDS = ['id', 'userId', 'sessionId', 'tokenHash', 'device', 'lang', 'createdAt', 'lastUsedAt'];

module.exports = function noticeKeysJson({ data, persist, copy, ConflictError }) {
  data.noticeKeys = data.noticeKeys || [];
  const newest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const mine = (userId) => data.noticeKeys.filter((k) => k.userId === userId).sort(newest);

  return {
    async addNoticeKey(key, { max = 10 } = {}) {
      if (!key.id || !key.userId || !key.tokenHash) throw new ConflictError('key');
      if (data.noticeKeys.some((k) => k.id === key.id || k.tokenHash === key.tokenHash)) throw new ConflictError('token');
      const row = Object.fromEntries(FIELDS.map((f) => [f, key[f] === undefined ? null : key[f]]));
      row.createdAt = new Date(key.createdAt || Date.now()).toISOString();
      row.lastUsedAt = null;
      data.noticeKeys.push(row);
      const extra = new Set(mine(row.userId).filter((k) => k !== row).slice(Math.max(0, max - 1)).map((k) => k.id));
      if (extra.size) data.noticeKeys = data.noticeKeys.filter((k) => !extra.has(k.id));
      await persist();
      return copy(row);
    },

    async getNoticeKey(id) {
      const k = data.noticeKeys.find((x) => x.id === id);
      return k ? copy(k) : null;
    },

    async findNoticeKeyByHash(hash) {
      const k = typeof hash === 'string' && hash ? data.noticeKeys.find((x) => x.tokenHash === hash) : null;
      return k ? copy(k) : null;
    },

    async listNoticeKeys(userId) {
      return mine(userId).map(copy);
    },

    async moveNoticeKey({ id, userId, sessionId }) {
      const k = data.noticeKeys.find((x) => x.id === id && x.userId === userId);
      if (!k) return false;
      k.sessionId = sessionId;
      await persist();
      return true;
    },

    async touchNoticeKey({ id, at }) {
      const k = data.noticeKeys.find((x) => x.id === id);
      const when = Date.parse(at);
      if (!k || !Number.isFinite(when) || (k.lastUsedAt && when - Date.parse(k.lastUsedAt) < TOUCH_MS)) return false;
      k.lastUsedAt = new Date(when).toISOString();
      await persist();
      return true;
    },

    async deleteNoticeKeys({ id, userId, sessionId, unusedBefore } = {}) {
      if (!id && !userId && !unusedBefore) throw new RangeError('deleteNoticeKeys needs id, userId or unusedBefore');
      const before = data.noticeKeys.length;
      data.noticeKeys = data.noticeKeys.filter((k) => !((!id || k.id === id) && (!userId || k.userId === userId) && (!sessionId || k.sessionId === sessionId)
        && (!unusedBefore || (k.lastUsedAt || k.createdAt) < unusedBefore)));
      const n = before - data.noticeKeys.length;
      if (n) await persist();
      return n;
    },
  };
};
