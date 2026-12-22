'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const emptyCounts = () => ({ present: 0, late: 0, absent: 0, excused: 0 });
const COUNTS_SQL = `SELECT jsonb_build_object('present', count(*) FILTER (WHERE status = 'present'), 'late', count(*) FILTER (WHERE status = 'late'),
  'absent', count(*) FILTER (WHERE status = 'absent'), 'excused', count(*) FILTER (WHERE status = 'excused')) AS counts FROM scx_attendance_marks WHERE session_id = $1`;

module.exports = function attendancePostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toSession = (r) => r && {
    id: r.id, sectionId: r.section_id, termId: r.term_id, unitId: r.unit_id || null, date: r.on_date, mode: r.mode, startsAt: iso(r.starts_at), lateAfter: iso(r.late_after), endsAt: iso(r.ends_at),
    status: r.status, secret: r.secret, openedBy: r.opened_by, closedAt: iso(r.closed_at), closedBy: r.closed_by || null, counts: { ...emptyCounts(), ...(r.counts || {}) },
    version: Number(r.version) || 0, createdAt: iso(r.created_at),
  };
  const toMark = (r) => r && {
    sessionId: r.session_id, sectionId: r.section_id, userId: r.user_id, status: r.status, source: r.source, at: iso(r.at), deviceHash: r.device_hash || null, version: Number(r.version) || 0,
  };
  const toChange = (r) => r && {
    id: r.id, sessionId: r.session_id, sectionId: r.section_id, userId: r.user_id, from: r.from_status || null, to: r.to_status, reason: r.reason || '', by: r.by_id, at: iso(r.at),
  };
  const toPlan = (r) => r && { sectionId: r.section_id, plannedSessions: Number(r.planned_sessions), updatedBy: r.updated_by || null, updatedAt: iso(r.updated_at) };
  const toWarning = (r) => r && {
    sectionId: r.section_id, userId: r.user_id, level: r.level, termId: r.term_id, unitId: r.unit_id || null, absences: Number(r.absences) || 0, planned: Number(r.planned) || 0, at: iso(r.at),
  };

  function sessionWhere({ sectionId, sectionIds, status, endsBefore } = {}, params) {
    const out = [];
    if (sectionId) out.push(`section_id = $${params.push(String(sectionId))}`);
    if (Array.isArray(sectionIds)) out.push(`section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (endsBefore) out.push(`ends_at < $${params.push(endsBefore)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function markWhere({ sessionId, sectionId, userId, excludeUserId } = {}, params) {
    const out = [];
    if (sessionId) out.push(`session_id = $${params.push(String(sessionId))}`);
    if (sectionId) out.push(`section_id = $${params.push(String(sectionId))}`);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    if (excludeUserId) out.push(`user_id <> $${params.push(String(excludeUserId))}`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function warningWhere({ userId, sectionId, sectionIds, termId, unitIds, level, since } = {}, params) {
    const out = [];
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    if (sectionId) out.push(`section_id = $${params.push(String(sectionId))}`);
    if (Array.isArray(sectionIds)) out.push(`section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    if (termId) out.push(`term_id = $${params.push(String(termId))}`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const levels = asList(level);
    if (levels) out.push(`level = ANY($${params.push(levels.map(String))}::text[])`);
    if (since) out.push(`at >= $${params.push(since)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  return {
    async getAttendanceSession(id) {
      return toSession(await one('SELECT * FROM scx_attendance_sessions WHERE id = $1', [String(id)]));
    },

    async listAttendanceSessions({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = sessionWhere(filter, params);
      return (await rows(`SELECT * FROM scx_attendance_sessions ${w} ORDER BY on_date DESC, starts_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toSession);
    },

    async countAttendanceSessions(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_attendance_sessions ${sessionWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAttendanceSession(s, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [s.id || `ats_${crypto.randomUUID()}`, s.sectionId, s.termId, s.unitId || null, s.date, s.mode, s.startsAt, s.lateAfter, s.endsAt, s.status, s.secret, s.openedBy,
        s.closedAt || null, s.closedBy || null, JSON.stringify({ ...emptyCounts(), ...(s.counts || {}) })];
      try {
        if (expected === 0) {
          return toSession(await one(`INSERT INTO scx_attendance_sessions (id, section_id, term_id, unit_id, on_date, mode, starts_at, late_after, ends_at, status, secret, opened_by, closed_at, closed_by, counts, version, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::timestamptz, $10, $11, $12, $13::timestamptz, $14, $15::jsonb, 1, coalesce($16::timestamptz, now())) RETURNING *`, [...vals, s.createdAt || null]));
        }
        const r = await one(`UPDATE scx_attendance_sessions SET section_id = $2, term_id = $3, unit_id = $4, on_date = $5, mode = $6, starts_at = $7::timestamptz, late_after = $8::timestamptz,
          ends_at = $9::timestamptz, status = $10, secret = $11, opened_by = $12, closed_at = $13::timestamptz, closed_by = $14, counts = $15::jsonb, version = version + 1
          WHERE id = $1 AND version = $16 RETURNING *`, [...vals, expected]);
        if (!r) throw new ConflictError('version');
        return toSession(r);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('one_open') ? 'session_open' : 'version');
        throw err;
      }
    },

    async checkIn({ sessionId, sectionId, userId, status, at, deviceHash }) {
      const made = await one(`WITH made AS (
          INSERT INTO scx_attendance_marks (session_id, section_id, user_id, status, source, at, device_hash, version)
          SELECT s.id, coalesce($2, s.section_id), $3, $4, 'qr', coalesce($5::timestamptz, now()), $6, 1 FROM scx_attendance_sessions s WHERE s.id = $1 AND s.status = 'open'
          ON CONFLICT DO NOTHING RETURNING *
        ), bumped AS (
          UPDATE scx_attendance_sessions c SET counts = jsonb_set(coalesce(c.counts, '{}'::jsonb), ARRAY[m.status], to_jsonb(coalesce((c.counts ->> m.status)::int, 0) + 1))
          FROM made m WHERE c.id = m.session_id RETURNING c.id
        ) SELECT * FROM made`, [String(sessionId), sectionId || null, String(userId), status, at || null, deviceHash || null]);
      if (made) return { ok: true, mark: toMark(made) };
      const live = await one('SELECT status FROM scx_attendance_sessions WHERE id = $1', [String(sessionId)]);
      if (!live || live.status !== 'open') return { ok: false, reason: 'not_open' };
      const mine = await one('SELECT * FROM scx_attendance_marks WHERE session_id = $1 AND user_id = $2', [String(sessionId), String(userId)]);
      if (mine) return { ok: false, reason: 'already', mark: toMark(mine) };
      if (deviceHash && await one('SELECT 1 AS x FROM scx_attendance_marks WHERE session_id = $1 AND device_hash = $2', [String(sessionId), deviceHash])) return { ok: false, reason: 'device_used' };
      return { ok: false, reason: 'not_open' };
    },

    async listAttendanceMarks({ limit = 5000, offset = 0, ...filter } = {}) {
      const params = [];
      const w = markWhere(filter, params);
      return (await rows(`SELECT * FROM scx_attendance_marks ${w} ORDER BY session_id, user_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toMark);
    },

    async saveAttendanceMarks(sessionId, { items = [], changes = [], expectedStatus = null } = {}) {
      const results = [];
      await inTransaction(async (q) => {
        const s = (await q('SELECT id, section_id, status FROM scx_attendance_sessions WHERE id = $1 FOR UPDATE', [String(sessionId)]))[0];
        if (!s || (expectedStatus && s.status !== expectedStatus)) throw new ConflictError('session');
        const written = new Set();
        for (const { mark, expectedVersion = 0 } of items) {
          const expected = Number(expectedVersion) || 0;
          const vals = [s.id, s.section_id, String(mark.userId), mark.status, mark.source || 'teacher', mark.at || null];
          const r = expected === 0
            ? (await q(`INSERT INTO scx_attendance_marks (session_id, section_id, user_id, status, source, at, device_hash, version)
                VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()), NULL, 1) ON CONFLICT DO NOTHING RETURNING version`, vals))[0]
            : (await q(`UPDATE scx_attendance_marks SET status = $4, source = $5, at = coalesce($6::timestamptz, now()), version = version + 1
                WHERE session_id = $1 AND section_id = $2 AND user_id = $3 AND version = $7 RETURNING version`, [...vals, expected]))[0];
          if (!r) {
            results.push({ userId: mark.userId, ok: false, error: 'mark_changed' });
            continue;
          }
          written.add(String(mark.userId));
          results.push({ userId: mark.userId, ok: true, version: Number(r.version) });
        }
        const list = changes.filter((c) => written.has(String(c.userId)));
        if (list.length) {
          await q(`INSERT INTO scx_attendance_changes (id, session_id, section_id, user_id, from_status, to_status, reason, by_id, at)
            SELECT x.id, $1, $2, x.user_id, x.from_status, x.to_status, x.reason, x.by_id, x.at FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::timestamptz[])
            WITH ORDINALITY AS x (id, user_id, from_status, to_status, reason, by_id, at, n) ORDER BY x.n`, [s.id, s.section_id, list.map(() => `atc_${crypto.randomUUID()}`), list.map((c) => String(c.userId)),
            list.map((c) => c.from || null), list.map((c) => c.to), list.map((c) => String(c.reason || '').slice(0, 300)), list.map((c) => String(c.by || '')), list.map((c) => c.at || new Date().toISOString())]);
        }
        if (written.size) await q(`UPDATE scx_attendance_sessions SET counts = (${COUNTS_SQL}) WHERE id = $1`, [s.id]);
      });
      return results;
    },

    async closeAttendanceSession({ sessionId, expectedVersion, missing = [], at, by }) {
      let saved = null;
      const when = at || new Date().toISOString();
      await inTransaction(async (q) => {
        const s = (await q('SELECT * FROM scx_attendance_sessions WHERE id = $1 FOR UPDATE', [String(sessionId)]))[0];
        if (!s || Number(s.version) !== Number(expectedVersion) || s.status !== 'open') throw new ConflictError('version');
        if (missing.length) {
          await q(`INSERT INTO scx_attendance_marks (session_id, section_id, user_id, status, source, at, device_hash, version)
            SELECT $1, $2, x.user_id, x.status, x.source, $3::timestamptz, NULL, 1 FROM unnest($4::text[], $5::text[], $6::text[]) AS x (user_id, status, source)
            ON CONFLICT DO NOTHING`, [s.id, s.section_id, when, missing.map((m) => String(m.userId)), missing.map((m) => m.status), missing.map((m) => m.source || 'system')]);
        }
        saved = (await q(`UPDATE scx_attendance_sessions SET status = 'closed', closed_at = $2::timestamptz, closed_by = $3, counts = (${COUNTS_SQL}), version = version + 1
          WHERE id = $1 RETURNING *`, [s.id, when, by || 'system']))[0];
      });
      return toSession(saved);
    },

    async attendanceTotals({ sectionId, sectionIds, userId, userIds, termId, enrolledOnly = false } = {}) {
      const params = [];
      const out = ["s.status = 'closed'"];
      if (sectionId) out.push(`m.section_id = $${params.push(String(sectionId))}`);
      if (Array.isArray(sectionIds)) out.push(`m.section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
      if (userId) out.push(`m.user_id = $${params.push(String(userId))}`);
      if (Array.isArray(userIds)) out.push(`m.user_id = ANY($${params.push(userIds.map(String))}::text[])`);
      if (termId) out.push(`s.term_id = $${params.push(String(termId))}`);
      if (enrolledOnly) out.push("EXISTS (SELECT 1 FROM scx_enrollments e WHERE e.section_id = m.section_id AND e.user_id = m.user_id AND e.status IN ('enrolled', 'audit'))");
      const list = await rows(`SELECT m.section_id, m.user_id, count(*) FILTER (WHERE m.status = 'present')::int AS present, count(*) FILTER (WHERE m.status = 'late')::int AS late,
        count(*) FILTER (WHERE m.status = 'absent')::int AS absent, count(*) FILTER (WHERE m.status = 'excused')::int AS excused
        FROM scx_attendance_marks m JOIN scx_attendance_sessions s ON s.id = m.session_id WHERE ${out.join(' AND ')} GROUP BY m.section_id, m.user_id ORDER BY m.section_id, m.user_id`, params);
      return list.map((r) => ({ sectionId: r.section_id, userId: r.user_id, present: Number(r.present), late: Number(r.late), absent: Number(r.absent), excused: Number(r.excused) }));
    },

    async listAttendanceChanges({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = markWhere(filter, params);
      return (await rows(`SELECT * FROM scx_attendance_changes ${w} ORDER BY at DESC, section_id, user_id, seq DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toChange);
    },

    async countAttendanceChanges(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_attendance_changes ${markWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async getAttendancePlan(sectionId) {
      return toPlan(await one('SELECT * FROM scx_attendance_plans WHERE section_id = $1', [String(sectionId)]));
    },

    async listAttendancePlans(sectionIds) {
      const list = Array.isArray(sectionIds) ? sectionIds.map(String) : [];
      if (!list.length) return [];
      return (await rows('SELECT * FROM scx_attendance_plans WHERE section_id = ANY($1::text[])', [list])).map(toPlan);
    },

    async saveAttendancePlan(p) {
      if (p.plannedSessions === null || p.plannedSessions === undefined) {
        await rows('DELETE FROM scx_attendance_plans WHERE section_id = $1', [String(p.sectionId)]);
        return null;
      }
      return toPlan(await one(`INSERT INTO scx_attendance_plans (section_id, planned_sessions, updated_by, updated_at) VALUES ($1, $2, $3, coalesce($4::timestamptz, now()))
        ON CONFLICT (section_id) DO UPDATE SET planned_sessions = EXCLUDED.planned_sessions, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at RETURNING *`,
      [String(p.sectionId), Number(p.plannedSessions), p.updatedBy || null, p.updatedAt || null]));
    },

    async addAttendanceWarnings(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return [];
      const made = await rows(`INSERT INTO scx_attendance_warnings (section_id, user_id, level, term_id, unit_id, absences, planned, at)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::int[], $8::timestamptz[]) ON CONFLICT DO NOTHING RETURNING *`, [
        items.map((r) => String(r.sectionId)), items.map((r) => String(r.userId)), items.map((r) => r.level), items.map((r) => String(r.termId)), items.map((r) => r.unitId || null),
        items.map((r) => Number(r.absences) || 0), items.map((r) => Number(r.planned) || 0), items.map((r) => r.at || new Date().toISOString())]);
      return made.map(toWarning).sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId) || a.level.localeCompare(b.level));
    },

    async listAttendanceWarnings({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = warningWhere(filter, params);
      return (await rows(`SELECT * FROM scx_attendance_warnings ${w} ORDER BY at DESC, section_id, user_id, level LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toWarning);
    },

    async countAttendanceWarnings(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_attendance_warnings ${warningWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },
  };
};
