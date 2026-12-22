'use strict';

const LIMIT = 5000;
const lim = (n, max = LIMIT) => Math.max(0, Math.min(max, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const instant = (v) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const json = (v) => JSON.stringify(v === undefined ? null : v);
const CLOSED_SEALED = `status IN ('answered', 'refused', 'withdrawn') AND closed_at IS NOT NULL AND closed_at < $1::timestamptz AND (sealed <> '' OR answer_sealed <> '')`;

module.exports = function privacyPostgres({ rows, one, inTransaction, ConflictError }) {
  const toNotice = (r) => r && {
    id: r.id, kind: r.kind || 'privacy', template: r.template || null, audience: r.audience, number: r.number === null || r.number === undefined ? null : Number(r.number), title: r.title || {}, blocks: Array.isArray(r.blocks) ? r.blocks : [],
    status: r.status, publishedAt: iso(r.published_at), publishedBy: r.published_by || null, createdBy: r.created_by || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    version: Number(r.version) || 1,
  };
  const toAck = (r) => r && { noticeId: r.notice_id, userId: r.user_id, at: iso(r.at) };
  const toPurpose = (r) => r && {
    key: r.key, source: r.source, feature: r.feature || null, name: r.name || {}, description: r.description || {}, audience: r.audience, textVersion: Number(r.text_version) || 1,
    status: r.status, createdBy: r.created_by || '', updatedAt: iso(r.updated_at), version: Number(r.version) || 1,
  };
  const toConsent = (r) => r && { id: r.id, userId: r.user_id, purposeKey: r.purpose_key, textVersion: Number(r.text_version) || 1, given: r.given === true, at: iso(r.at) };
  const toRequest = (r) => r && {
    id: r.id, ref: r.ref, userId: r.user_id, kind: r.kind, sealed: r.sealed || '', status: r.status, dueOn: r.due_on, answerSealed: r.answer_sealed || '', refusedReason: r.refused_reason || null,
    handledBy: r.handled_by || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), closedAt: iso(r.closed_at),
    version: Number(r.version) || 1,
  };
  const unique = (err, map) => {
    if (err && err.code === '23505') {
      const name = String(err.constraint || '');
      for (const [part, field] of map) if (name.includes(part)) return new ConflictError(field);
      return new ConflictError('id');
    }
    return err;
  };

  function noticeWhere({ kind, audience, status } = {}, params) {
    const out = [];
    const k = asList(kind);
    const a = asList(audience);
    const s = asList(status);
    if (k) out.push(`kind = ANY($${params.push(k)}::text[])`);
    if (a) out.push(`audience = ANY($${params.push(a)}::text[])`);
    if (s) out.push(`status = ANY($${params.push(s)}::text[])`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function purposeWhere({ status, audience } = {}, params) {
    const out = [];
    const s = asList(status);
    const a = asList(audience);
    if (s) out.push(`status = ANY($${params.push(s)}::text[])`);
    if (a) out.push(`audience = ANY($${params.push(a)}::text[])`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function consentWhere({ userId, purposeKey } = {}, params) {
    const out = [];
    const keys = asList(purposeKey);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    if (keys) out.push(`purpose_key = ANY($${params.push(keys)}::text[])`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function requestWhere({ userId, status, kind, open, dueBefore, closedSince, ids } = {}, params) {
    const out = [];
    const s = asList(status);
    const k = asList(kind);
    const only = asList(ids);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    if (s) out.push(`status = ANY($${params.push(s)}::text[])`);
    if (k) out.push(`kind = ANY($${params.push(k)}::text[])`);
    if (open === true) out.push(`status IN ('open', 'in_progress')`);
    if (open === false) out.push(`status NOT IN ('open', 'in_progress')`);
    if (dueBefore) out.push(`due_on <= $${params.push(String(dueBefore))}`);
    if (instant(closedSince)) out.push(`closed_at >= $${params.push(instant(closedSince))}::timestamptz`);
    if (only) out.push(`id = ANY($${params.push(only)}::text[])`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const LATEST = `SELECT DISTINCT ON (c.user_id, c.purpose_key) c.* FROM scx_consents c WHERE c.purpose_key = ANY($1::text[]) ORDER BY c.user_id, c.purpose_key, c.at DESC, c.seq DESC`;
  const GIVEN_NOW = `l.given AND l.text_version = p.text_version`;

  return {
    async getPrivacyNotice(id) {
      return toNotice(await one('SELECT * FROM scx_privacy_notices WHERE id = $1', [String(id)]));
    },

    async listPrivacyNotices({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = noticeWhere(filter, params);
      return (await rows(`SELECT * FROM scx_privacy_notices ${where} ORDER BY updated_at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toNotice);
    },

    async countPrivacyNotices(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_privacy_notices ${noticeWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async savePrivacyNotice(n, { expectedVersion } = {}) {
      const vals = [String(n.audience), n.number === undefined ? null : n.number, json(n.title || {}), json(n.blocks || []), String(n.status || 'draft'), instant(n.publishedAt), n.publishedBy || null,
        String(n.createdBy || ''), instant(n.createdAt) || new Date().toISOString(), instant(n.updatedAt) || new Date().toISOString(), n.kind ? String(n.kind) : null, n.template ? String(n.template) : null];
      try {
        if (expectedVersion === 0) {
          return toNotice(await one(`INSERT INTO scx_privacy_notices (id, audience, number, title, blocks, status, published_at, published_by, created_by, created_at, updated_at, kind, template, version)
            VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::timestamptz, $8, $9, $10::timestamptz, $11::timestamptz, COALESCE($12, 'privacy'), $13, 1) RETURNING *`, [String(n.id), ...vals]));
        }
        const r = await one(`UPDATE scx_privacy_notices SET audience = $2, number = $3, title = $4::jsonb, blocks = $5::jsonb, status = $6, published_at = $7::timestamptz, published_by = $8,
          created_by = $9, created_at = $10::timestamptz, updated_at = $11::timestamptz, kind = COALESCE($12, kind), template = $13, version = version + 1
          WHERE id = $1 AND version = $14 AND NOT (status <> 'draft' AND $6 = 'draft') RETURNING *`,
        [String(n.id), ...vals, Number(expectedVersion)]);
        if (!r) throw new ConflictError('version');
        return toNotice(r);
      } catch (err) {
        throw unique(err, [['number', 'number'], ['published', 'published']]);
      }
    },

    async publishPrivacyNotice({ id, expectedVersion, by, at } = {}) {
      const when = instant(at) || new Date().toISOString();
      let out = null;
      try {
        await inTransaction(async (q) => {
          const cur = (await q('SELECT * FROM scx_privacy_notices WHERE id = $1 FOR UPDATE', [String(id)]))[0];
          if (!cur || cur.status !== 'draft' || Number(cur.version) !== Number(expectedVersion)) throw new ConflictError('version');
          const kind = cur.kind || 'privacy';
          await q(`UPDATE scx_privacy_notices SET status = 'retired', updated_at = $2::timestamptz, version = version + 1 WHERE audience = $1 AND kind = $3 AND status = 'published'`, [cur.audience, when, kind]);
          out = (await q(`UPDATE scx_privacy_notices SET status = 'published', published_at = $2::timestamptz, published_by = $3, updated_at = $2::timestamptz, version = version + 1,
            number = (SELECT COALESCE(MAX(number), 0) + 1 FROM scx_privacy_notices WHERE audience = $4 AND kind = $5) WHERE id = $1 RETURNING *`, [String(id), when, by ? String(by) : null, cur.audience, kind]))[0];
        });
      } catch (err) {
        throw unique(err, [['number', 'version'], ['published', 'version']]);
      }
      return toNotice(out);
    },

    async savePrivacyAck({ noticeId, userId, at } = {}) {
      if (!noticeId || !userId) throw new Error('an acknowledgement needs a notice and a person');
      const made = await one('INSERT INTO scx_privacy_acks (notice_id, user_id, at) VALUES ($1, $2, $3::timestamptz) ON CONFLICT (notice_id, user_id) DO NOTHING RETURNING *',
        [String(noticeId), String(userId), instant(at) || new Date().toISOString()]);
      return toAck(made || await one('SELECT * FROM scx_privacy_acks WHERE notice_id = $1 AND user_id = $2', [String(noticeId), String(userId)]));
    },

    async getPrivacyAck({ noticeId, userId } = {}) {
      return toAck(await one('SELECT * FROM scx_privacy_acks WHERE notice_id = $1 AND user_id = $2', [String(noticeId), String(userId)]));
    },

    async listPrivacyAcks({ userId, noticeId, limit = 50, offset = 0 } = {}) {
      const params = [];
      const out = [];
      if (userId) out.push(`user_id = $${params.push(String(userId))}`);
      if (noticeId) out.push(`notice_id = $${params.push(String(noticeId))}`);
      const where = out.length ? `WHERE ${out.join(' AND ')}` : '';
      return (await rows(`SELECT * FROM scx_privacy_acks ${where} ORDER BY at DESC, notice_id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toAck);
    },

    async countPrivacyAcks({ userId, noticeId } = {}) {
      const params = [];
      const out = [];
      if (userId) out.push(`user_id = $${params.push(String(userId))}`);
      if (noticeId) out.push(`notice_id = $${params.push(String(noticeId))}`);
      const r = await one(`SELECT count(*)::int AS n FROM scx_privacy_acks ${out.length ? `WHERE ${out.join(' AND ')}` : ''}`, params);
      return r ? Number(r.n) : 0;
    },

    async unackedNotice({ userId, audiences } = {}) {
      return toNotice(await one(`SELECT n.* FROM scx_privacy_notices n WHERE n.status = 'published' AND n.kind = 'privacy' AND n.audience = ANY($2::text[])
        AND NOT EXISTS (SELECT 1 FROM scx_privacy_acks a WHERE a.notice_id = n.id AND a.user_id = $1) ORDER BY n.published_at DESC, n.id DESC LIMIT 1`,
      [String(userId || ''), asList(audiences) || []]));
    },

    async noticeAckCounts({ noticeId } = {}) {
      const r = await one('SELECT count(*)::int AS n FROM scx_privacy_acks WHERE notice_id = $1', [String(noticeId)]);
      return { acked: r ? Number(r.n) : 0 };
    },

    async getConsentPurpose(key) {
      return toPurpose(await one('SELECT * FROM scx_consent_purposes WHERE key = $1', [String(key)]));
    },

    async listConsentPurposes({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = purposeWhere(filter, params);
      return (await rows(`SELECT * FROM scx_consent_purposes ${where} ORDER BY key LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toPurpose);
    },

    async countConsentPurposes(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_consent_purposes ${purposeWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveConsentPurpose(p, { expectedVersion } = {}) {
      const vals = [String(p.source || 'custom'), p.feature || null, json(p.name || {}), json(p.description || {}), String(p.audience || 'everyone'), Number(p.textVersion) || 1,
        String(p.status || 'active'), String(p.createdBy || ''), instant(p.updatedAt) || new Date().toISOString()];
      try {
        if (expectedVersion === 0) {
          return toPurpose(await one(`INSERT INTO scx_consent_purposes (key, source, feature, name, description, audience, text_version, status, created_by, updated_at, version)
            VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10::timestamptz, 1) RETURNING *`, [String(p.key), ...vals]));
        }
        const r = await one(`UPDATE scx_consent_purposes SET source = $2, feature = $3, name = $4::jsonb, description = $5::jsonb, audience = $6, text_version = $7, status = $8, created_by = $9,
          updated_at = $10::timestamptz, version = version + 1 WHERE key = $1 AND version = $11 RETURNING *`, [String(p.key), ...vals, Number(expectedVersion)]);
        if (!r) throw new ConflictError('version');
        return toPurpose(r);
      } catch (err) {
        throw unique(err, [['pkey', 'key']]);
      }
    },

    async addConsent(c) {
      if (!c || typeof c.id !== 'string' || !c.id || !c.userId || !c.purposeKey) throw new Error('a consent row needs an id, a person and a purpose');
      try {
        return toConsent(await one(`INSERT INTO scx_consents (id, user_id, purpose_key, text_version, given, at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz) RETURNING *`,
          [c.id, String(c.userId), String(c.purposeKey), Number(c.textVersion) || 1, c.given === true, instant(c.at) || new Date().toISOString()]));
      } catch (err) {
        throw unique(err, []);
      }
    },

    async listConsents({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = consentWhere(filter, params);
      return (await rows(`SELECT * FROM scx_consents ${where} ORDER BY at DESC, seq DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toConsent);
    },

    async countConsents(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_consents ${consentWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async currentConsents({ userId } = {}) {
      return (await rows(`SELECT DISTINCT ON (purpose_key) * FROM scx_consents WHERE user_id = $1 ORDER BY purpose_key, at DESC, seq DESC`, [String(userId || '')])).map(toConsent);
    },

    async consentCounts({ purposeKeys } = {}) {
      const keys = asList(purposeKeys) || (await rows('SELECT key FROM scx_consent_purposes ORDER BY key')).map((r) => r.key);
      if (!keys.length) return [];
      const list = await rows(`SELECT k.key AS purpose_key,
          count(l.user_id) FILTER (WHERE ${GIVEN_NOW})::int AS given,
          count(l.user_id) FILTER (WHERE NOT (${GIVEN_NOW}) OR p.key IS NULL)::int AS not_given
        FROM unnest($1::text[]) AS k(key)
        LEFT JOIN (${LATEST}) l ON l.purpose_key = k.key
        LEFT JOIN scx_consent_purposes p ON p.key = k.key
        GROUP BY k.key`, [keys]);
      const by = new Map(list.map((r) => [r.purpose_key, r]));
      return keys.map((k) => ({ purposeKey: k, given: by.has(k) ? Number(by.get(k).given) : 0, notGiven: by.has(k) ? Number(by.get(k).not_given) : 0 }));
    },

    async listConsentHolders({ purposeKey, limit = 50, offset = 0 } = {}) {
      const list = await rows(`SELECT l.user_id, l.at, l.text_version, u.name, u.student_id, u.org_unit_id FROM (${LATEST}) l
        JOIN scx_consent_purposes p ON p.key = l.purpose_key LEFT JOIN scx_users u ON u.id = l.user_id
        WHERE ${GIVEN_NOW} ORDER BY u.name COLLATE scx_name, l.user_id LIMIT $2 OFFSET $3`, [[String(purposeKey || '')], lim(limit), off(offset)]);
      return list.map((r) => ({ userId: r.user_id, name: r.name || '', studentId: r.student_id || '', unitId: r.org_unit_id || null, at: iso(r.at), textVersion: Number(r.text_version) || 1 }));
    },

    async countConsentHolders({ purposeKey } = {}) {
      const r = await one(`SELECT count(*)::int AS n FROM (${LATEST}) l JOIN scx_consent_purposes p ON p.key = l.purpose_key WHERE ${GIVEN_NOW}`, [[String(purposeKey || '')]]);
      return r ? Number(r.n) : 0;
    },

    async getPrivacyRequest(id) {
      return toRequest(await one('SELECT * FROM scx_privacy_requests WHERE id = $1', [String(id)]));
    },

    async findPrivacyRequestByIdem({ userId, idemKey } = {}) {
      return toRequest(await one('SELECT * FROM scx_privacy_requests WHERE user_id = $1 AND idem_key = $2', [String(userId || ''), String(idemKey || '')]));
    },

    async listPrivacyRequests({ limit = 50, offset = 0, sort = 'newest', ...filter } = {}) {
      const params = [];
      const where = requestWhere(filter, params);
      const order = sort === 'due' ? 'due_on ASC, created_at ASC, id ASC' : 'created_at DESC, id DESC';
      return (await rows(`SELECT * FROM scx_privacy_requests ${where} ORDER BY ${order} LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRequest);
    },

    async countPrivacyRequests(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_privacy_requests ${requestWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async savePrivacyRequest(r, { expectedVersion } = {}) {
      const cols = ['ref', 'user_id', 'kind', 'sealed', 'status', 'due_on', 'answer_sealed', 'refused_reason', 'handled_by', 'idem_key', 'idem_hash', 'created_at', 'updated_at', 'closed_at'];
      const casts = { created_at: '::timestamptz', updated_at: '::timestamptz', closed_at: '::timestamptz' };
      const vals = [String(r.ref), String(r.userId), String(r.kind), String(r.sealed || ''), String(r.status || 'open'), String(r.dueOn), String(r.answerSealed || ''), r.refusedReason || null,
        r.handledBy || null, r.idemKey || null, r.idemHash || null, instant(r.createdAt) || new Date().toISOString(), instant(r.updatedAt) || new Date().toISOString(), instant(r.closedAt)];
      try {
        if (expectedVersion === 0) {
          const marks = cols.map((c, i) => `$${i + 2}${casts[c] || ''}`).join(', ');
          return toRequest(await one(`INSERT INTO scx_privacy_requests (id, ${cols.join(', ')}, version) VALUES ($1, ${marks}, 1) RETURNING *`, [String(r.id), ...vals]));
        }
        const sets = cols.map((c, i) => `${c} = $${i + 2}${casts[c] || ''}`).join(', ');
        const row = await one(`UPDATE scx_privacy_requests SET ${sets}, version = version + 1 WHERE id = $1 AND version = $${cols.length + 2} RETURNING *`, [String(r.id), ...vals, Number(expectedVersion)]);
        if (!row) throw new ConflictError('version');
        return toRequest(row);
      } catch (err) {
        throw unique(err, [['ref', 'ref'], ['idem', 'idem'], ['open', 'open']]);
      }
    },

    async countPrivacyRequestsBefore({ before } = {}) {
      if (!instant(before)) return 0;
      return Number((await one(`SELECT count(*)::int AS n FROM scx_privacy_requests WHERE ${CLOSED_SEALED}`, [instant(before)])).n) || 0;
    },

    async anonymisePrivacyRequestsBefore({ before, limit } = {}) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      if (!instant(before) || !max) return 0;
      return Number((await one(`WITH d AS (UPDATE scx_privacy_requests SET sealed = '', answer_sealed = '', version = version + 1 WHERE id IN (SELECT id FROM scx_privacy_requests
        WHERE ${CLOSED_SEALED} ORDER BY closed_at, id LIMIT $2) AND ${CLOSED_SEALED} RETURNING 1) SELECT count(*)::int AS n FROM d`, [instant(before), max])).n) || 0;
    },
  };
};
