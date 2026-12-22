'use strict';

const LISTS = ['roles', 'unitIds', 'admitYears', 'sectionIds', 'curriculumIds'];
const PEOPLE_MAX = 2000;
const LIMIT = 5000;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const like = (q) => `%${String(q).normalize('NFC').trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const strings = (v) => (Array.isArray(v) ? v.map(String) : []);

function audienceOf(v) {
  const src = v && typeof v === 'object' ? v : {};
  const out = { kind: src.kind === 'groups' ? 'groups' : 'everyone' };
  for (const k of LISTS) out[k] = Array.isArray(src[k]) ? [...src[k]] : [];
  return out;
}

module.exports = function announcementsPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toAnnouncement = (r) => r && {
    id: r.id, title: r.title || null, body: r.body || null, important: r.important === true, publishedAt: iso(r.published_at), unitId: r.unit_id || null,
    audience: audienceOf(r.audience), requireAck: r.require_ack === true, ackBy: r.ack_by || null, expiresOn: r.expires_on || null,
    status: r.status === 'withdrawn' ? 'withdrawn' : 'published', fanout: ['pending', 'done'].includes(r.fanout) ? r.fanout : 'none', fanoutAfter: r.fanout_after || '',
    audienceCount: Number(r.audience_count) || 0, createdBy: r.created_by || '', editedAt: iso(r.edited_at), withdrawnBy: r.withdrawn_by || null,
    withdrawnAt: iso(r.withdrawn_at), idemKey: r.idem_key || null, idemHash: r.idem_hash || null, version: Number(r.version) || 1, publicPage: r.public_page === true,
  };
  const toRow = (r) => ({ announcementId: r.announcement_id, userId: r.user_id, recipient: r.recipient === true, readAt: iso(r.read_at), ackAt: iso(r.ack_at) });
  const withMarks = (r) => ({ ...toAnnouncement(r), readAt: iso(r.my_read_at), ackAt: iso(r.my_ack_at), recipient: r.my_recipient === true });

  const COLS = ['title', 'body', 'important', 'published_at', 'unit_id', 'audience', 'require_ack', 'ack_by', 'expires_on', 'status', 'fanout', 'fanout_after', 'audience_count',
    'created_by', 'edited_at', 'withdrawn_by', 'withdrawn_at', 'idem_key', 'idem_hash', 'public_page'];
  const CASTS = { title: '::jsonb', body: '::jsonb', audience: '::jsonb', published_at: '::timestamptz', edited_at: '::timestamptz', withdrawn_at: '::timestamptz' };
  const valuesOf = (a) => [JSON.stringify(a.title || null), JSON.stringify(a.body || null), a.important === true, a.publishedAt || new Date().toISOString(), a.unitId || null,
    JSON.stringify(audienceOf(a.audience)), a.requireAck === true, a.ackBy || null, a.expiresOn || null, a.status === 'withdrawn' ? 'withdrawn' : 'published',
    ['pending', 'done'].includes(a.fanout) ? a.fanout : 'none', String(a.fanoutAfter || ''), Math.max(0, Math.floor(Number(a.audienceCount) || 0)), String(a.createdBy || ''),
    a.editedAt || null, a.withdrawnBy || null, a.withdrawnAt || null, a.idemKey || null, a.idemHash || null, a.publicPage === true];

  const VISIBLE = `a.status = 'published' AND a.fanout <> 'pending' AND (a.expires_on IS NULL OR a.expires_on >= $2)
    AND (((a.audience->>'kind') = 'everyone' AND NOT a.require_ack) OR p.recipient IS TRUE)`;
  const UNACKED = 'AND a.require_ack AND p.recipient IS TRUE AND p.ack_at IS NULL';
  const today = (v) => String(v || new Date().toISOString().slice(0, 10));

  function sentWhere({ unitIds, rootId, own, createdBy, status, q, fanout, since, ackOverdueOn, ids, idemKey } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) {
      const units = `coalesce(a.unit_id, $${params.push(String(rootId || ''))}) = ANY($${params.push(strings(unitIds))}::text[])`;
      out.push(own ? `(${units} OR a.created_by = $${params.push(String(own))})` : units);
    }
    if (createdBy) out.push(`a.created_by = $${params.push(String(createdBy))}`);
    if (status) out.push(`a.status = $${params.push(String(status))}`);
    if (fanout) out.push(`a.fanout = $${params.push(String(fanout))}`);
    if (since) out.push(`a.published_at >= $${params.push(since)}::timestamptz`);
    if (Array.isArray(ids)) out.push(`a.id = ANY($${params.push(strings(ids))}::text[])`);
    if (idemKey) out.push(`a.idem_key = $${params.push(String(idemKey))}`);
    if (ackOverdueOn) out.push(`a.status = 'published' AND a.require_ack AND a.ack_by IS NOT NULL AND a.ack_by < $${params.push(String(ackOverdueOn))}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(coalesce(a.title->>'en', '')) LIKE $${n} OR lower(coalesce(a.title->>'th', '')) LIKE $${n})`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function audienceWhere(audience, params) {
    const aud = audienceOf(audience);
    const out = ['u.active'];
    if (aud.kind === 'everyone') return { sql: out.join(' AND '), records: false };
    if (aud.roles.length) {
      const n = params.push(strings(aud.roles));
      out.push(`(EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = ANY($${n}::text[]))
        OR (u.org_unit_id IS NULL AND u.role = ANY($${n}::text[]) AND NOT EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id)))`);
    }
    if (aud.unitIds.length) out.push(`u.org_unit_id = ANY($${params.push(strings(aud.unitIds))}::text[])`);
    if (aud.sectionIds.length) {
      const n = params.push(strings(aud.sectionIds));
      out.push(`(EXISTS (SELECT 1 FROM scx_enrollments e WHERE e.user_id = u.id AND e.section_id = ANY($${n}::text[]) AND e.status IN ('enrolled', 'audit'))
        OR EXISTS (SELECT 1 FROM scx_sections s WHERE s.id = ANY($${n}::text[]) AND s.teacher_ids @> jsonb_build_array(u.id)))`);
    }
    if (aud.admitYears.length) out.push(`(r.open->>'admission.year') = ANY($${params.push(aud.admitYears.map(String))}::text[])`);
    if (aud.curriculumIds.length) out.push(`(r.open->>'curriculumId') = ANY($${params.push(strings(aud.curriculumIds))}::text[])`);
    return { sql: out.join(' AND '), records: aud.admitYears.length > 0 || aud.curriculumIds.length > 0 };
  }

  function peopleWhere({ id, state, q } = {}, params) {
    const out = [`p.announcement_id = $${params.push(String(id))}`];
    if (state === 'unread') out.push('p.read_at IS NULL');
    if (state === 'read') out.push('p.read_at IS NOT NULL');
    if (state === 'unacked') out.push('p.recipient AND p.ack_at IS NULL');
    if (state === 'acked') out.push('p.ack_at IS NOT NULL');
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(u.name) LIKE $${n} OR lower(u.student_id) LIKE $${n})`);
    }
    return `WHERE ${out.join(' AND ')}`;
  }

  const shortOf = (a) => ({ id: a.id, title: a.title, body: a.body, important: a.important, publishedAt: a.publishedAt });

  return {
    async listAnnouncements({ limit = 10, publicOnly = false, today: day } = {}) {
      const list = await rows(`SELECT a.* FROM scx_announcements a WHERE a.status = 'published' AND a.fanout <> 'pending' AND (a.audience->>'kind') = 'everyone'
        AND (a.expires_on IS NULL OR a.expires_on >= $1) AND (NOT $3::boolean OR a.public_page) ORDER BY a.published_at DESC, a.id DESC LIMIT $2`, [today(day), lim(limit, 10), publicOnly === true]);
      return list.map((r) => shortOf(toAnnouncement(r)));
    },

    async updateAnnouncement(id, patch) {
      const cur = toAnnouncement(await one('SELECT * FROM scx_announcements WHERE id = $1', [String(id)]));
      if (!cur) return null;
      const next = { ...cur };
      for (const k of ['title', 'body', 'important']) if (patch && patch[k] !== undefined) next[k] = patch[k];
      const r = await one('UPDATE scx_announcements SET title = $2::jsonb, body = $3::jsonb, important = $4, version = version + 1 WHERE id = $1 RETURNING *',
        [String(id), JSON.stringify(next.title || null), JSON.stringify(next.body || null), next.important === true]);
      return r ? shortOf(toAnnouncement(r)) : null;
    },

    async deleteAnnouncement(id) {
      return (await rows(`DELETE FROM scx_announcements a WHERE a.id = $1
        AND NOT EXISTS (SELECT 1 FROM scx_announcement_people p WHERE p.announcement_id = a.id) RETURNING a.id`, [String(id)])).length > 0;
    },

    async getAnnouncement(id) {
      return toAnnouncement(await one('SELECT * FROM scx_announcements WHERE id = $1', [String(id)]));
    },

    async saveAnnouncement(a, { expectedVersion } = {}) {
      const vals = valuesOf(a);
      try {
        if (expectedVersion === 0) {
          const marks = COLS.map((c, i) => `$${i + 2}${CASTS[c] || ''}`).join(', ');
          return toAnnouncement(await one(`INSERT INTO scx_announcements (id, ${COLS.join(', ')}, version) VALUES ($1, ${marks}, 1) RETURNING *`, [String(a.id), ...vals]));
        }
        const sets = COLS.map((c, i) => `${c} = $${i + 2}${CASTS[c] || ''}`).join(', ');
        const r = await one(`UPDATE scx_announcements SET ${sets}, version = version + 1 WHERE id = $1 AND version = $${COLS.length + 2} RETURNING *`,
          [String(a.id), ...vals, Number(expectedVersion)]);
        if (!r) throw new ConflictError('version');
        return toAnnouncement(r);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('idem') ? 'idem' : 'id');
        throw err;
      }
    },

    async listAnnouncementsFor({ userId, today: day, unacked = false, limit = 50, offset = 0 } = {}) {
      const list = await rows(`SELECT a.*, p.read_at AS my_read_at, p.ack_at AS my_ack_at, p.recipient AS my_recipient FROM scx_announcements a
        LEFT JOIN scx_announcement_people p ON p.announcement_id = a.id AND p.user_id = $1
        WHERE ${VISIBLE} ${unacked ? UNACKED : ''} ORDER BY a.published_at DESC, a.id DESC LIMIT $3 OFFSET $4`, [String(userId), today(day), lim(limit), off(offset)]);
      return list.map(withMarks);
    },

    async countAnnouncementsFor({ userId, today: day, unacked = false } = {}) {
      const r = await one(`SELECT count(*)::int AS n FROM scx_announcements a LEFT JOIN scx_announcement_people p ON p.announcement_id = a.id AND p.user_id = $1
        WHERE ${VISIBLE} ${unacked ? UNACKED : ''}`, [String(userId), today(day)]);
      return r ? Number(r.n) : 0;
    },

    async unackedFor({ userId, today: day } = {}) {
      const list = await rows(`SELECT a.*, p.read_at AS my_read_at, p.ack_at AS my_ack_at, p.recipient AS my_recipient FROM scx_announcements a
        JOIN scx_announcement_people p ON p.announcement_id = a.id AND p.user_id = $1
        WHERE ${VISIBLE} ${UNACKED} ORDER BY a.published_at DESC, a.id DESC LIMIT 3`, [String(userId), today(day)]);
      return list.map(withMarks);
    },

    async listSentAnnouncements(filter = {}) {
      const params = [];
      const where = sentWhere(filter, params);
      const list = await rows(`SELECT a.*, coalesce(c.reads, 0)::int AS read_count, coalesce(c.acks, 0)::int AS ack_count FROM scx_announcements a
        LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE p.read_at IS NOT NULL) AS reads, count(*) FILTER (WHERE p.ack_at IS NOT NULL) AS acks
          FROM scx_announcement_people p WHERE p.announcement_id = a.id) c ON true
        ${where} ORDER BY a.published_at DESC, a.id DESC LIMIT $${params.push(lim(filter.limit))} OFFSET $${params.push(off(filter.offset))}`, params);
      return list.map((r) => ({ ...toAnnouncement(r), readCount: Number(r.read_count) || 0, ackCount: Number(r.ack_count) || 0 }));
    },

    async countSentAnnouncements(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_announcements a ${sentWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async announcementAudience({ audience, afterId = '', limit = PEOPLE_MAX } = {}) {
      const params = [String(afterId || '')];
      const w = audienceWhere(audience, params);
      const list = await rows(`SELECT u.id FROM scx_users u ${w.records ? 'LEFT JOIN scx_student_records r ON r.user_id = u.id' : ''}
        WHERE ${w.sql} AND u.id COLLATE "C" > $1 COLLATE "C" ORDER BY u.id COLLATE "C" LIMIT $${params.push(Math.min(PEOPLE_MAX, lim(limit, PEOPLE_MAX)))}`, params);
      return list.map((r) => r.id);
    },

    async countAnnouncementAudience({ audience } = {}) {
      const params = [];
      const w = audienceWhere(audience, params);
      const r = await one(`SELECT count(*)::int AS n FROM scx_users u ${w.records ? 'LEFT JOIN scx_student_records r ON r.user_id = u.id' : ''} WHERE ${w.sql}`, params);
      return r ? Number(r.n) : 0;
    },

    async addAnnouncementPeople(id, userIds) {
      const list = [...new Set(strings(userIds))];
      if (list.length > PEOPLE_MAX) throw new Error('addAnnouncementPeople: at most 2000 at a time');
      if (!list.length) return 0;
      try {
        return (await rows(`INSERT INTO scx_announcement_people (announcement_id, user_id, recipient) SELECT $1, x, true FROM unnest($2::text[]) AS x
          ON CONFLICT (announcement_id, user_id) DO NOTHING RETURNING user_id`, [String(id), list])).length;
      } catch (err) {
        if (err && err.code === '23503') throw new ConflictError('announcement');
        throw err;
      }
    },

    async markAnnouncement({ id, userId, read = false, ack = false, at } = {}) {
      const when = at || new Date().toISOString();
      if (ack) {
        const r = await one(`UPDATE scx_announcement_people p SET ack_at = coalesce(p.ack_at, $3::timestamptz), read_at = coalesce(p.read_at, $3::timestamptz)
          FROM scx_announcements a WHERE p.announcement_id = $1 AND p.user_id = $2 AND p.recipient AND a.id = p.announcement_id AND a.require_ack RETURNING p.*`,
        [String(id), String(userId), when]);
        if (!r) throw new ConflictError('not_recipient');
        return toRow(r);
      }
      if (!read) {
        const r = await one('SELECT * FROM scx_announcement_people WHERE announcement_id = $1 AND user_id = $2', [String(id), String(userId)]);
        return r ? toRow(r) : null;
      }
      try {
        return toRow(await one(`INSERT INTO scx_announcement_people (announcement_id, user_id, recipient, read_at) VALUES ($1, $2, false, $3::timestamptz)
          ON CONFLICT (announcement_id, user_id) DO UPDATE SET read_at = coalesce(scx_announcement_people.read_at, EXCLUDED.read_at) RETURNING *`, [String(id), String(userId), when]));
      } catch (err) {
        if (err && err.code === '23503') throw new ConflictError('announcement');
        throw err;
      }
    },

    async listAnnouncementPeople(filter = {}) {
      const params = [];
      const where = peopleWhere(filter, params);
      const list = await rows(`SELECT p.*, u.name, u.student_id, u.org_unit_id FROM scx_announcement_people p JOIN scx_users u ON u.id = p.user_id
        ${where} ORDER BY u.name COLLATE scx_name, u.id LIMIT $${params.push(lim(filter.limit))} OFFSET $${params.push(off(filter.offset))}`, params);
      return list.map((r) => ({ ...toRow(r), name: r.name || '', studentId: r.student_id || '', unitId: r.org_unit_id || null }));
    },

    async countAnnouncementPeople(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_announcement_people p JOIN scx_users u ON u.id = p.user_id ${peopleWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async countAnnouncementPeopleBefore({ before, day }) {
      return (await one(`SELECT count(*)::int AS n FROM scx_announcement_people WHERE announcement_id IN (SELECT id FROM scx_announcements
        WHERE (status = 'withdrawn' AND withdrawn_at < $1::timestamptz) OR (coalesce(expires_on, '') <> '' AND expires_on < $2))`, [before, String(day)])).n;
    },

    async deleteAnnouncementPeopleBefore({ before, day, limit }) {
      return (await one(`WITH x AS (SELECT announcement_id, user_id FROM scx_announcement_people WHERE announcement_id IN (SELECT id FROM scx_announcements
          WHERE (status = 'withdrawn' AND withdrawn_at < $1::timestamptz) OR (coalesce(expires_on, '') <> '' AND expires_on < $2)) LIMIT $3),
        d AS (DELETE FROM scx_announcement_people p USING x WHERE p.announcement_id = x.announcement_id AND p.user_id = x.user_id RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [before, String(day), Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
