// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const iso = (v) => (v ? new Date(v).toISOString() : null);

module.exports = function noticeKeysPostgres({ rows, one, ConflictError }) {
  const toKey = (r) => r && {
    id: r.id,
    userId: r.user_id,
    sessionId: r.session_id,
    tokenHash: r.token_hash,
    device: r.device,
    lang: r.lang,
    createdAt: iso(r.created_at),
    lastUsedAt: iso(r.last_used_at),
  };

  return {
    async addNoticeKey(key, { max = 10 } = {}) {
      if (!key.id || !key.userId || !key.tokenHash) throw new ConflictError('key');
      let made;
      try {
        made = await one(`INSERT INTO scx_notice_keys (id, user_id, session_id, token_hash, device, lang, created_at)
          VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now())) RETURNING *`,
        [key.id, key.userId, key.sessionId || null, key.tokenHash, key.device || null, key.lang || null, iso(key.createdAt)]);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError('token');
        throw err;
      }
      await rows(`DELETE FROM scx_notice_keys WHERE id IN (SELECT id FROM scx_notice_keys WHERE user_id = $1 AND id <> $2
        ORDER BY created_at DESC, id COLLATE "C" DESC OFFSET $3)`, [key.userId, key.id, Math.max(0, max - 1)]);
      return toKey(made);
    },

    async getNoticeKey(id) {
      return toKey(await one('SELECT * FROM scx_notice_keys WHERE id = $1', [String(id)])) || null;
    },

    async findNoticeKeyByHash(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      return toKey(await one('SELECT * FROM scx_notice_keys WHERE token_hash = $1', [hash])) || null;
    },

    async listNoticeKeys(userId) {
      return (await rows('SELECT * FROM scx_notice_keys WHERE user_id = $1 ORDER BY created_at DESC, id COLLATE "C" DESC', [String(userId)])).map(toKey);
    },

    async moveNoticeKey({ id, userId, sessionId }) {
      return Boolean(await one('UPDATE scx_notice_keys SET session_id = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [String(id), String(userId), sessionId]));
    },

    async touchNoticeKey({ id, at }) {
      return Boolean(await one(`UPDATE scx_notice_keys SET last_used_at = $2::timestamptz
        WHERE id = $1 AND (last_used_at IS NULL OR last_used_at <= $2::timestamptz - interval '10 minutes') RETURNING id`, [String(id), iso(at)]));
    },

    async deleteNoticeKeys({ id, userId, sessionId, unusedBefore } = {}) {
      if (!id && !userId && !unusedBefore) throw new RangeError('deleteNoticeKeys needs id, userId or unusedBefore');
      return (await rows(`DELETE FROM scx_notice_keys WHERE ($1::text IS NULL OR id = $1) AND ($2::text IS NULL OR user_id = $2) AND ($3::text IS NULL OR session_id = $3)
        AND ($4::timestamptz IS NULL OR coalesce(last_used_at, created_at) < $4) RETURNING id`, [id || null, userId || null, sessionId || null, iso(unusedBefore)])).length;
    },
  };
};
