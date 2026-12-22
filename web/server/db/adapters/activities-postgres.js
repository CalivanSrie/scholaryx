'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const low = (v) => String(v || '').trim().toLowerCase();
const likeOf = (q) => `%${low(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const SIGNUP_COLS = `s.activity_id, s.user_id, s.status, s.position, s.signed_at, s.cancelled_at, s.cancelled_by, s.promoted_at, s.version,
  CASE WHEN s.status = 'waitlisted' THEN (SELECT count(*)::int FROM scx_activity_signups w WHERE w.activity_id = s.activity_id AND w.status = 'waitlisted' AND w.position <= s.position) END AS wait_rank`;

module.exports = function activitiesPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toActivity = (r) => r && {
    id: r.id, ref: r.ref, unitId: r.unit_id, category: r.category, name: r.name || { en: '', th: '' }, description: r.description || { en: '', th: '' }, campusId: r.campus_id || null,
    place: r.place || '', link: r.link || null, sessions: Array.isArray(r.sessions) ? r.sessions : [], firstStartsAt: iso(r.first_starts_at), lastEndsAt: iso(r.last_ends_at),
    audience: r.audience, unitIds: Array.isArray(r.unit_ids) ? r.unit_ids : [], capacity: r.capacity === null || r.capacity === undefined ? null : Number(r.capacity), waitlist: r.waitlist === true,
    signUp: r.sign_up, signUpFrom: r.sign_up_from || null, signUpTo: r.sign_up_to || null, staffIds: Array.isArray(r.staff_ids) ? r.staff_ids : [], status: r.status,
    confirmedBy: r.confirmed_by || null, confirmedAt: iso(r.confirmed_at), idemKey: r.idem_key || null, idemHash: r.idem_hash || null, version: Number(r.version) || 0,
    createdBy: r.created_by || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toSignUp = (r) => r && {
    activityId: r.activity_id, userId: r.user_id, status: r.status, position: r.position === null || r.position === undefined ? null : Number(r.position), signedAt: iso(r.signed_at),
    cancelledAt: iso(r.cancelled_at), cancelledBy: r.cancelled_by || null, promotedAt: iso(r.promoted_at), version: Number(r.version) || 0, rank: r.wait_rank === null || r.wait_rank === undefined ? null : Number(r.wait_rank),
  };
  const toHours = (r) => r && {
    id: r.id, userId: r.user_id, activityId: r.activity_id || null, claimId: r.claim_id || null, category: r.category, termId: r.term_id || null, on: r.on_date, minutes: Number(r.minutes),
    status: r.status, idemKey: r.idem_key, by: r.counted_by || '', at: iso(r.counted_at), revokedBy: r.revoked_by || null, revokedAt: iso(r.revoked_at), reason: r.reason || '', version: Number(r.version) || 0,
  };
  const toClaim = (r) => r && {
    id: r.id, userId: r.user_id, unitId: r.unit_id, category: r.category, title: r.title, organiser: r.organiser, on: r.on_date, minutes: Number(r.minutes),
    fileIds: Array.isArray(r.file_ids) ? r.file_ids : [], status: r.status, caseId: r.case_id || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null,
    version: Number(r.version) || 0, createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };
  const uniqueField = (err) => {
    const name = String((err && err.constraint) || '');
    return name.includes('idem') ? 'idem' : 'ref';
  };

  function activityWhere({ unitIds, status, category, from, to, q, ids, endedBefore, firstStartsFrom, firstStartsBefore, updatedSince, idemKey, staffId } = {}, params, alias = '') {
    const c = (n) => `${alias}${n}`;
    const out = [];
    if (Array.isArray(unitIds)) out.push(`${c('unit_id')} = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`${c('status')} = ANY($${params.push(statuses.map(String))}::text[])`);
    if (category) out.push(`${c('category')} = $${params.push(String(category))}`);
    if (from) out.push(`${c('last_ends_at')} >= $${params.push(from)}::timestamptz`);
    if (to) out.push(`${c('first_starts_at')} < $${params.push(to)}::timestamptz`);
    if (Array.isArray(ids)) out.push(`${c('id')} = ANY($${params.push(ids.map(String))}::text[])`);
    if (endedBefore) out.push(`${c('last_ends_at')} <= $${params.push(endedBefore)}::timestamptz`);
    if (firstStartsFrom) out.push(`${c('first_starts_at')} > $${params.push(firstStartsFrom)}::timestamptz`);
    if (firstStartsBefore) out.push(`${c('first_starts_at')} <= $${params.push(firstStartsBefore)}::timestamptz`);
    if (updatedSince) out.push(`${c('updated_at')} >= $${params.push(updatedSince)}::timestamptz`);
    if (idemKey) out.push(`${c('idem_key')} = $${params.push(String(idemKey))}`);
    if (staffId) out.push(`${c('staff_ids')} ? $${params.push(String(staffId))}`);
    if (q) {
      const n = params.push(likeOf(q));
      out.push(`(lower(${c('ref')}) LIKE $${n} OR lower(${c('name')}->>'en') LIKE $${n} OR lower(${c('name')}->>'th') LIKE $${n})`);
    }
    return out;
  }

  const ACTIVITY_COLS = `id, ref, unit_id, category, name, description, campus_id, place, link, sessions, first_starts_at, last_ends_at, audience, unit_ids, capacity, waitlist,
    sign_up, sign_up_from, sign_up_to, staff_ids, status, confirmed_by, confirmed_at, idem_key, idem_hash, created_by`;
  const activityVals = (a) => [a.id || `act_${crypto.randomUUID()}`, String(a.ref), String(a.unitId), String(a.category), JSON.stringify(a.name || {}), JSON.stringify(a.description || {}),
    a.campusId || null, a.place || '', a.link || null, JSON.stringify(Array.isArray(a.sessions) ? a.sessions : []), a.firstStartsAt, a.lastEndsAt, a.audience || 'students',
    JSON.stringify(Array.isArray(a.unitIds) ? a.unitIds : []), a.capacity === null || a.capacity === undefined ? null : Number(a.capacity), a.waitlist === true, a.signUp || 'required',
    a.signUpFrom || null, a.signUpTo || null, JSON.stringify(Array.isArray(a.staffIds) ? a.staffIds : []), a.status || 'draft', a.confirmedBy || null, a.confirmedAt || null,
    a.idemKey || null, a.idemHash || null, a.createdBy || ''];

  const readSignUp = async (q, activityId, userId) => toSignUp((await q(`SELECT ${SIGNUP_COLS} FROM scx_activity_signups s WHERE s.activity_id = $1 AND s.user_id = $2`, [String(activityId), String(userId)]))[0] || null);

  async function promote(q, activityId, capacity, at) {
    let free = null;
    if (capacity !== null && capacity !== undefined) {
      const [{ n }] = await q("SELECT count(*)::int AS n FROM scx_activity_signups WHERE activity_id = $1 AND status = 'signed_up'", [String(activityId)]);
      free = Number(capacity) - Number(n);
      if (free <= 0) return [];
    }
    const moved = await q(`UPDATE scx_activity_signups SET status = 'signed_up', position = NULL, promoted_at = $3::timestamptz, version = version + 1
      WHERE activity_id = $1 AND user_id IN (SELECT user_id FROM scx_activity_signups WHERE activity_id = $1 AND status = 'waitlisted' ORDER BY position LIMIT $2) RETURNING user_id`, [String(activityId), free, at]);
    const out = [];
    for (const m of moved) out.push(await readSignUp(q, activityId, m.user_id));
    return out;
  }

  function signUpFilter({ userId, status, activityStatus, from, to, startsAfter, startsBefore, activitySince, promotedSince, cancelledBy } = {}, params) {
    const out = [];
    if (cancelledBy) out.push(`s.cancelled_by = $${params.push(String(cancelledBy))}`);
    if (userId) out.push(`s.user_id = $${params.push(String(userId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`s.status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (promotedSince) out.push(`s.promoted_at >= $${params.push(promotedSince)}::timestamptz`);
    const astatus = asList(activityStatus);
    if (astatus) out.push(`a.status = ANY($${params.push(astatus.map(String))}::text[])`);
    if (from) out.push(`a.last_ends_at >= $${params.push(from)}::timestamptz`);
    if (to) out.push(`a.last_ends_at < $${params.push(to)}::timestamptz`);
    if (startsAfter) out.push(`a.first_starts_at > $${params.push(startsAfter)}::timestamptz`);
    if (startsBefore) out.push(`a.first_starts_at <= $${params.push(startsBefore)}::timestamptz`);
    if (activitySince) out.push(`a.updated_at >= $${params.push(activitySince)}::timestamptz`);
    return out;
  }

  function hoursWhere({ userId, status, termId, category, activityId, claimId, activityIds, claimIds, since } = {}, params) {
    const out = [];
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (termId) out.push(`term_id = $${params.push(String(termId))}`);
    if (category) out.push(`category = $${params.push(String(category))}`);
    if (activityId) out.push(`activity_id = $${params.push(String(activityId))}`);
    if (claimId) out.push(`claim_id = $${params.push(String(claimId))}`);
    if (Array.isArray(activityIds)) out.push(`activity_id = ANY($${params.push(activityIds.map(String))}::text[])`);
    if (Array.isArray(claimIds)) out.push(`claim_id = ANY($${params.push(claimIds.map(String))}::text[])`);
    if (since) out.push(`counted_at >= $${params.push(since)}::timestamptz`);
    return out;
  }

  function claimWhere({ userId, excludeUserId, unitIds, status, caseId, decidedSince, idemKey, ids } = {}, params) {
    const out = [];
    if (excludeUserId) out.push(`user_id <> $${params.push(String(excludeUserId))}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (caseId) out.push(`case_id = $${params.push(String(caseId))}`);
    if (decidedSince) out.push(`decided_at >= $${params.push(decidedSince)}::timestamptz`);
    if (idemKey) out.push(`idem_key = $${params.push(String(idemKey))}`);
    return out;
  }
  const whereOf = (list) => (list.length ? `WHERE ${list.join(' AND ')}` : '');

  const attendeeFrom = (activityId, q, params) => {
    const out = [`c.activity_id = $${params.push(String(activityId))}`];
    let join = '';
    if (q) {
      join = 'JOIN scx_users u ON u.id = c.user_id';
      const n = params.push(likeOf(q));
      out.push(`(lower(u.name) LIKE $${n} OR lower(u.student_id) LIKE $${n})`);
    }
    return { join, where: `WHERE ${out.join(' AND ')}` };
  };

  return {
    async getActivity(id) {
      return toActivity(await one('SELECT * FROM scx_activities WHERE id = $1', [String(id)]));
    },

    async getActivityByRef(ref) {
      return toActivity(await one('SELECT * FROM scx_activities WHERE ref = $1', [String(ref)]));
    },

    async listActivities({ limit = 200, offset = 0, order = 'asc', ...filter } = {}) {
      const params = [];
      const w = whereOf(activityWhere(filter, params));
      const dir = order === 'desc' ? 'DESC' : 'ASC';
      return (await rows(`SELECT * FROM scx_activities ${w} ORDER BY first_starts_at ${dir}, id ${dir} LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toActivity);
    },

    async countActivities(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_activities ${whereOf(activityWhere(filter, params))}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveActivity(a, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = activityVals(a);
      try {
        if (expected === 0) {
          const made = await one(`INSERT INTO scx_activities (${ACTIVITY_COLS}, version, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz, $13, $14::jsonb, $15, $16, $17, $18, $19, $20::jsonb, $21, $22, $23::timestamptz, $24, $25, $26, 1, now(), now())
            ON CONFLICT (id) DO NOTHING RETURNING *`, vals);
          if (!made) throw new ConflictError('version');
          return toActivity(made);
        }
        const saved = await one(`UPDATE scx_activities SET ref = $2, unit_id = $3, category = $4, name = $5::jsonb, description = $6::jsonb, campus_id = $7, place = $8, link = $9, sessions = $10::jsonb,
          first_starts_at = $11::timestamptz, last_ends_at = $12::timestamptz, audience = $13, unit_ids = $14::jsonb, capacity = $15, waitlist = $16, sign_up = $17, sign_up_from = $18,
          sign_up_to = $19, staff_ids = $20::jsonb, status = $21, confirmed_by = $22, confirmed_at = $23::timestamptz, version = version + 1, updated_at = now()
          WHERE id = $1 AND version = $24 RETURNING *`, [...vals.slice(0, 23), expected]);
        if (!saved) throw new ConflictError('version');
        return toActivity(saved);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError(uniqueField(err));
        throw err;
      }
    },

    async activitiesFor({ unitIds = [], student = false, userId = '', from, category, q, limit = 50, offset = 0 } = {}) {
      const params = [];
      const out = ["a.status = 'open'"];
      if (!student) out.push("a.audience = 'all'");
      out.push(`(a.unit_ids = '[]'::jsonb OR a.unit_ids ?| $${params.push((unitIds || []).map(String))}::text[])`);
      out.push(...activityWhere({ from, category, q }, params, 'a.'));
      const me = params.push(String(userId || ''));
      const list = await rows(`SELECT a.*, (SELECT count(*)::int FROM scx_activity_signups t WHERE t.activity_id = a.id AND t.status = 'signed_up') AS taken_n,
          m.status AS mine_status, m.position AS mine_position, m.signed_at AS mine_signed_at, m.version AS mine_version,
          CASE WHEN m.status = 'waitlisted' THEN (SELECT count(*)::int FROM scx_activity_signups w WHERE w.activity_id = a.id AND w.status = 'waitlisted' AND w.position <= m.position) END AS mine_rank
        FROM scx_activities a LEFT JOIN scx_activity_signups m ON m.activity_id = a.id AND m.user_id = $${me}
        WHERE ${out.join(' AND ')} ORDER BY a.first_starts_at, a.id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params);
      return list.map((r) => ({
        ...toActivity(r),
        taken: Number(r.taken_n),
        mine: r.mine_status && r.mine_status !== 'cancelled' ? {
          activityId: r.id, userId: String(userId), status: r.mine_status, position: r.mine_position === null ? null : Number(r.mine_position), signedAt: iso(r.mine_signed_at),
          cancelledAt: null, promotedAt: null, version: Number(r.mine_version), rank: r.mine_rank === null || r.mine_rank === undefined ? null : Number(r.mine_rank),
        } : null,
      }));
    },

    async countActivitiesFor({ unitIds = [], student = false, from, category, q } = {}) {
      const params = [];
      const out = ["a.status = 'open'"];
      if (!student) out.push("a.audience = 'all'");
      out.push(`(a.unit_ids = '[]'::jsonb OR a.unit_ids ?| $${params.push((unitIds || []).map(String))}::text[])`);
      out.push(...activityWhere({ from, category, q }, params, 'a.'));
      const r = await one(`SELECT count(*)::int AS n FROM scx_activities a WHERE ${out.join(' AND ')}`, params);
      return r ? Number(r.n) : 0;
    },

    async takenCounts({ activityIds }) {
      const out = new Map((activityIds || []).map((id) => [id, 0]));
      if (!out.size) return out;
      for (const r of await rows("SELECT activity_id, count(*)::int AS n FROM scx_activity_signups WHERE activity_id = ANY($1::text[]) AND status = 'signed_up' GROUP BY activity_id", [[...out.keys()].map(String)])) {
        out.set(r.activity_id, Number(r.n));
      }
      return out;
    },

    async signUpActivity({ activityId, userId, capacity = null, waitlist = false, at = new Date().toISOString() }) {
      let result = null;
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`act|${activityId}`]);
        const [cur] = await q('SELECT status FROM scx_activity_signups WHERE activity_id = $1 AND user_id = $2 FOR UPDATE', [String(activityId), String(userId)]);
        if (cur && cur.status !== 'cancelled') {
          result = { ...(await readSignUp(q, activityId, userId)), existing: true };
          return;
        }
        const [live] = await q('SELECT status, capacity, waitlist FROM scx_activities WHERE id = $1', [String(activityId)]);
        if (live && live.status !== 'open') throw new ConflictError('closed');
        if (live) {
          capacity = live.capacity === null || live.capacity === undefined ? null : Number(live.capacity);
          waitlist = live.waitlist === true;
        }
        let status = 'signed_up';
        let position = null;
        if (capacity !== null && capacity !== undefined) {
          const [{ n }] = await q("SELECT count(*)::int AS n FROM scx_activity_signups WHERE activity_id = $1 AND status = 'signed_up'", [String(activityId)]);
          if (Number(n) >= Number(capacity)) {
            if (!waitlist) throw new ConflictError('full');
            const [{ p }] = await q("SELECT coalesce(max(position), 0)::int AS p FROM scx_activity_signups WHERE activity_id = $1 AND status = 'waitlisted'", [String(activityId)]);
            status = 'waitlisted';
            position = Number(p) + 1;
          }
        }
        await q(`INSERT INTO scx_activity_signups (activity_id, user_id, status, position, signed_at, cancelled_at, promoted_at, version)
          VALUES ($1, $2, $3, $4, $5::timestamptz, NULL, NULL, 1)
          ON CONFLICT (activity_id, user_id) DO UPDATE SET status = EXCLUDED.status, position = EXCLUDED.position, signed_at = EXCLUDED.signed_at, cancelled_at = NULL, cancelled_by = NULL, promoted_at = NULL,
            version = scx_activity_signups.version + 1`, [String(activityId), String(userId), status, position, at]);
        result = { ...(await readSignUp(q, activityId, userId)), existing: false };
      });
      return result;
    },

    async cancelSignUp({ activityId, userId, expectedVersion = null, at = new Date().toISOString() }) {
      let result = null;
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`act|${activityId}`]);
        const [cur] = await q('SELECT status, version FROM scx_activity_signups WHERE activity_id = $1 AND user_id = $2 FOR UPDATE', [String(activityId), String(userId)]);
        if (!cur || cur.status === 'cancelled') return;
        if (expectedVersion !== null && expectedVersion !== undefined && Number(cur.version) !== Number(expectedVersion)) throw new ConflictError('version');
        await q("UPDATE scx_activity_signups SET status = 'cancelled', cancelled_by = 'self', position = NULL, cancelled_at = $3::timestamptz, version = version + 1 WHERE activity_id = $1 AND user_id = $2", [String(activityId), String(userId), at]);
        const [live] = await q('SELECT capacity FROM scx_activities WHERE id = $1', [String(activityId)]);
        const promoted = await promote(q, activityId, live ? (live.capacity === null || live.capacity === undefined ? null : Number(live.capacity)) : null, at);
        result = { signUp: await readSignUp(q, activityId, userId), promoted };
      });
      return result;
    },

    async promoteWaitlist({ activityId, capacity = null, at = new Date().toISOString() }) {
      let promoted = [];
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`act|${activityId}`]);
        const [live] = await q('SELECT capacity FROM scx_activities WHERE id = $1', [String(activityId)]);
        promoted = await promote(q, activityId, live ? (live.capacity === null || live.capacity === undefined ? null : Number(live.capacity)) : capacity, at);
      });
      return promoted;
    },

    async cancelSignUps({ activityId, at = new Date().toISOString() }) {
      let n = 0;
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`act|${activityId}`]);
        n = (await q("UPDATE scx_activity_signups SET status = 'cancelled', cancelled_by = 'organiser', position = NULL, cancelled_at = $2::timestamptz, version = version + 1 WHERE activity_id = $1 AND status <> 'cancelled' RETURNING user_id", [String(activityId), at])).length;
      });
      return n;
    },

    async getSignUp({ activityId, userId }) {
      return toSignUp(await one(`SELECT ${SIGNUP_COLS} FROM scx_activity_signups s WHERE s.activity_id = $1 AND s.user_id = $2`, [String(activityId), String(userId)]));
    },

    async listSignUps({ activityId, status, q, limit = 200, offset = 0 } = {}) {
      const params = [String(activityId)];
      const out = ['s.activity_id = $1'];
      let join = '';
      const statuses = asList(status);
      if (statuses) out.push(`s.status = ANY($${params.push(statuses.map(String))}::text[])`);
      if (q) {
        join = 'JOIN scx_users u ON u.id = s.user_id';
        const n = params.push(likeOf(q));
        out.push(`(lower(u.name) LIKE $${n} OR lower(u.student_id) LIKE $${n})`);
      }
      const list = await rows(`SELECT ${SIGNUP_COLS}, (SELECT count(*)::int FROM scx_activity_checkins c WHERE c.activity_id = s.activity_id AND c.user_id = s.user_id) AS checkin_n
        FROM scx_activity_signups s ${join} WHERE ${out.join(' AND ')}
        ORDER BY s.status, coalesce(s.position, 0), s.signed_at, s.user_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params);
      return list.map((r) => ({ ...toSignUp(r), checkins: Number(r.checkin_n) }));
    },

    async countSignUps({ activityId, status, q } = {}) {
      const params = [String(activityId)];
      const out = ['s.activity_id = $1'];
      let join = '';
      const statuses = asList(status);
      if (statuses) out.push(`s.status = ANY($${params.push(statuses.map(String))}::text[])`);
      if (q) {
        join = 'JOIN scx_users u ON u.id = s.user_id';
        const n = params.push(likeOf(q));
        out.push(`(lower(u.name) LIKE $${n} OR lower(u.student_id) LIKE $${n})`);
      }
      const r = await one(`SELECT count(*)::int AS n FROM scx_activity_signups s ${join} WHERE ${out.join(' AND ')}`, params);
      return r ? Number(r.n) : 0;
    },

    async signUpCounts({ activityId }) {
      const out = { signed_up: 0, waitlisted: 0, cancelled: 0 };
      for (const r of await rows('SELECT status, count(*)::int AS n FROM scx_activity_signups WHERE activity_id = $1 GROUP BY status', [String(activityId)])) out[r.status] = Number(r.n);
      return out;
    },

    async signUpsOf({ order = 'asc', limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = whereOf(signUpFilter(filter, params));
      const dir = order === 'desc' ? 'DESC' : 'ASC';
      return (await rows(`SELECT ${SIGNUP_COLS} FROM scx_activity_signups s JOIN scx_activities a ON a.id = s.activity_id ${w}
        ORDER BY a.first_starts_at ${dir}, s.activity_id ${dir} LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toSignUp);
    },

    async countSignUpsOf(filter = {}) {
      const params = [];
      const w = whereOf(signUpFilter(filter, params));
      const r = await one(`SELECT count(*)::int AS n FROM scx_activity_signups s JOIN scx_activities a ON a.id = s.activity_id ${w}`, params);
      return r ? Number(r.n) : 0;
    },

    async addCheckins(list) {
      if (!Array.isArray(list) || list.length > 500) throw new RangeError('addCheckins takes at most 500 rows');
      if (!list.length) return 0;
      const added = await rows(`INSERT INTO scx_activity_checkins (activity_id, session_id, user_id, method, checked_by, checked_at)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])
        ON CONFLICT (activity_id, session_id, user_id) DO NOTHING RETURNING user_id`, [
        list.map((r) => String(r.activityId)), list.map((r) => String(r.sessionId)), list.map((r) => String(r.userId)), list.map((r) => String(r.method)),
        list.map((r) => String(r.by || '')), list.map((r) => r.at || new Date().toISOString())]);
      return added.length;
    },

    async removeCheckin({ activityId, sessionId, userId }) {
      return (await rows('DELETE FROM scx_activity_checkins WHERE activity_id = $1 AND session_id = $2 AND user_id = $3 RETURNING user_id', [String(activityId), String(sessionId), String(userId)])).length > 0;
    },

    async checkinCounts({ activityId }) {
      return (await rows('SELECT session_id, count(*)::int AS n FROM scx_activity_checkins WHERE activity_id = $1 GROUP BY session_id ORDER BY session_id', [String(activityId)]))
        .map((r) => ({ sessionId: r.session_id, count: Number(r.n) }));
    },

    async checkinsOf({ activityId, userId }) {
      return (await rows('SELECT session_id, method, checked_at FROM scx_activity_checkins WHERE activity_id = $1 AND user_id = $2 ORDER BY session_id', [String(activityId), String(userId)]))
        .map((r) => ({ sessionId: r.session_id, method: r.method, at: iso(r.checked_at) }));
    },

    async attendanceOf({ activityId, afterUserId = '', userId = '', limit = 500 }) {
      const params = [String(activityId)];
      const out = ['c.activity_id = $1'];
      if (afterUserId) out.push(`c.user_id > $${params.push(String(afterUserId))}`);
      if (userId) out.push(`c.user_id = $${params.push(String(userId))}`);
      return (await rows(`SELECT c.user_id, sum((s->>'minutes')::int)::int AS minutes, max(s->>'date') AS last_date, count(*)::int AS sessions
        FROM scx_activity_checkins c JOIN scx_activities a ON a.id = c.activity_id JOIN LATERAL jsonb_array_elements(a.sessions) AS s ON s->>'id' = c.session_id
        WHERE ${out.join(' AND ')} GROUP BY c.user_id ORDER BY c.user_id LIMIT $${params.push(lim(limit))}`, params))
        .map((r) => ({ userId: r.user_id, minutes: Number(r.minutes), lastDate: r.last_date || '', sessions: Number(r.sessions) }));
    },

    async listAttendees({ activityId, q, limit = 200, offset = 0 } = {}) {
      const params = [];
      const f = attendeeFrom(activityId, q, params);
      return (await rows(`SELECT c.user_id, count(*)::int AS n FROM scx_activity_checkins c ${f.join} ${f.where} GROUP BY c.user_id ORDER BY c.user_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params))
        .map((r) => ({ userId: r.user_id, checkins: Number(r.n) }));
    },

    async countAttendees({ activityId, q } = {}) {
      const params = [];
      const f = attendeeFrom(activityId, q, params);
      const r = await one(`SELECT count(DISTINCT c.user_id)::int AS n FROM scx_activity_checkins c ${f.join} ${f.where}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveActivityHours(list) {
      if (!Array.isArray(list) || list.length > 500) throw new RangeError('saveActivityHours takes at most 500 rows');
      if (!list.length) return [];
      return (await rows(`INSERT INTO scx_activity_hours (id, user_id, activity_id, claim_id, category, term_id, on_date, minutes, status, idem_key, counted_by, counted_at, reason, version)
        SELECT t.id, t.user_id, t.activity_id, t.claim_id, t.category, t.term_id, t.on_date, t.minutes, 'counted', t.idem_key, t.counted_by, t.counted_at, t.reason, 1
        FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[], $9::text[], $10::text[], $11::timestamptz[], $12::text[])
          AS t(id, user_id, activity_id, claim_id, category, term_id, on_date, minutes, idem_key, counted_by, counted_at, reason)
        ON CONFLICT (idem_key) DO UPDATE SET minutes = EXCLUDED.minutes, on_date = EXCLUDED.on_date, term_id = EXCLUDED.term_id, category = EXCLUDED.category, reason = EXCLUDED.reason, version = scx_activity_hours.version + 1
        WHERE scx_activity_hours.status <> 'revoked' AND (scx_activity_hours.minutes <> EXCLUDED.minutes OR scx_activity_hours.on_date <> EXCLUDED.on_date
          OR scx_activity_hours.term_id IS DISTINCT FROM EXCLUDED.term_id OR scx_activity_hours.category <> EXCLUDED.category)
        RETURNING *`, [
        list.map((r) => r.id || `ah_${crypto.randomUUID()}`), list.map((r) => String(r.userId)), list.map((r) => r.activityId || null), list.map((r) => r.claimId || null),
        list.map((r) => String(r.category)), list.map((r) => r.termId || null), list.map((r) => String(r.on)), list.map((r) => Number(r.minutes)), list.map((r) => String(r.idemKey)),
        list.map((r) => String(r.by || '')), list.map((r) => r.at || new Date().toISOString()), list.map((r) => String(r.reason || ''))])).map(toHours);
    },

    async getActivityHours(id) {
      return toHours(await one('SELECT * FROM scx_activity_hours WHERE id = $1', [String(id)]));
    },

    async getActivityHoursByKey(idemKey) {
      return toHours(await one('SELECT * FROM scx_activity_hours WHERE idem_key = $1', [String(idemKey)]));
    },

    async listActivityHours({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = whereOf(hoursWhere(filter, params));
      return (await rows(`SELECT * FROM scx_activity_hours ${w} ORDER BY on_date DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toHours);
    },

    async countActivityHours(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_activity_hours ${whereOf(hoursWhere(filter, params))}`, params);
      return r ? Number(r.n) : 0;
    },

    async hoursTotals({ userId }) {
      const out = { minutes: 0, byCategory: {}, byTerm: {} };
      for (const r of await rows("SELECT category, term_id, sum(minutes)::int AS minutes FROM scx_activity_hours WHERE user_id = $1 AND status = 'counted' GROUP BY category, term_id", [String(userId)])) {
        const m = Number(r.minutes);
        out.minutes += m;
        out.byCategory[r.category] = (out.byCategory[r.category] || 0) + m;
        const t = r.term_id || '';
        out.byTerm[t] = (out.byTerm[t] || 0) + m;
      }
      return out;
    },

    async hoursMinutes({ userIds }) {
      if (!Array.isArray(userIds) || userIds.length > 500) throw new RangeError('hoursMinutes takes at most 500 ids');
      const out = new Map(userIds.map((id) => [id, 0]));
      if (!out.size) return out;
      for (const r of await rows("SELECT user_id, sum(minutes)::int AS minutes FROM scx_activity_hours WHERE user_id = ANY($1::text[]) AND status = 'counted' GROUP BY user_id", [userIds.map(String)])) out.set(r.user_id, Number(r.minutes));
      return out;
    },

    async revokeActivityHours({ id, expectedVersion, by, at = new Date().toISOString(), reason = '' }) {
      const saved = await one(`UPDATE scx_activity_hours SET status = 'revoked', revoked_by = $3, revoked_at = $4::timestamptz, reason = $5, version = version + 1
        WHERE id = $1 AND version = $2 AND status = 'counted' RETURNING *`, [String(id), Number(expectedVersion) || 0, String(by), at, String(reason)]);
      if (!saved) throw new ConflictError('version');
      return toHours(saved);
    },

    async getActivityClaim(id) {
      return toClaim(await one('SELECT * FROM scx_activity_claims WHERE id = $1', [String(id)]));
    },

    async listActivityClaims({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = whereOf(claimWhere(filter, params));
      return (await rows(`SELECT * FROM scx_activity_claims ${w} ORDER BY created_at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toClaim);
    },

    async countActivityClaims(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_activity_claims ${whereOf(claimWhere(filter, params))}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveActivityClaim(c, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const fileIds = Array.isArray(c.fileIds) ? c.fileIds.map(String) : [];
      const id = c.id || `acl_${crypto.randomUUID()}`;
      const status = c.status || 'pending';
      const vals = [id, String(c.userId), String(c.unitId), String(c.category), String(c.title), String(c.organiser), String(c.on), Number(c.minutes),
        JSON.stringify(fileIds), status, c.caseId || null, c.idemKey || null, c.idemHash || null, c.decidedAt || null];
      let result = null;
      try {
        await inTransaction(async (q) => {
          await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`acl|${c.userId}`]);
          const [cur] = await q('SELECT version FROM scx_activity_claims WHERE id = $1 FOR UPDATE', [id]);
          if ((cur ? Number(cur.version) : 0) !== expected) throw new ConflictError('version');
          if (c.idemKey) {
            const [taken] = await q('SELECT EXISTS (SELECT 1 FROM scx_activity_claims WHERE id <> $1 AND idem_key = $2) AS taken', [id, String(c.idemKey)]);
            if (taken && taken.taken) throw new ConflictError('idem');
          }
          if (['pending', 'approved'].includes(status) && fileIds.length) {
            const [used] = await q("SELECT EXISTS (SELECT 1 FROM scx_activity_claims WHERE id <> $1 AND status IN ('pending', 'approved') AND file_ids ?| $2::text[]) AS used", [id, fileIds]);
            if (used && used.used) throw new ConflictError('file_used');
          }
          if (expected === 0) {
            const [made] = await q(`INSERT INTO scx_activity_claims (id, user_id, unit_id, category, title, organiser, on_date, minutes, file_ids, status, case_id, idem_key, idem_hash, decided_at, version, created_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14::timestamptz, 1, $15::timestamptz) ON CONFLICT (id) DO NOTHING RETURNING *`, [...vals, c.createdAt || new Date().toISOString()]);
            if (!made) throw new ConflictError('version');
            result = toClaim(made);
            return;
          }
          const [saved] = await q(`UPDATE scx_activity_claims SET user_id = $2, unit_id = $3, category = $4, title = $5, organiser = $6, on_date = $7, minutes = $8, file_ids = $9::jsonb, status = $10, case_id = $11, idem_key = $12, idem_hash = $13, decided_at = $14::timestamptz,
            version = version + 1 WHERE id = $1 AND version = $15 RETURNING *`, [...vals, expected]);
          if (!saved) throw new ConflictError('version');
          result = toClaim(saved);
        });
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError('idem');
        throw err;
      }
      return result;
    },

    async claimFileUse({ fileId, exceptId = '' }) {
      const r = await one("SELECT EXISTS (SELECT 1 FROM scx_activity_claims WHERE id <> $2 AND status IN ('pending', 'approved') AND file_ids ? $1) AS used", [String(fileId), String(exceptId)]);
      return Boolean(r && r.used);
    },

    async activityCounts({ unitIds, from, to } = {}) {
      const params = [];
      const out = ["a.status <> 'draft'"];
      if (Array.isArray(unitIds)) out.push(`a.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      if (from) out.push(`a.first_starts_at >= $${params.push(from)}::timestamptz`);
      if (to) out.push(`a.first_starts_at < $${params.push(to)}::timestamptz`);
      return (await rows(`SELECT a.unit_id, a.category, count(*)::int AS activities, coalesce(sum(su.n), 0)::int AS sign_ups, coalesce(sum(ci.n), 0)::int AS attended, coalesce(sum(h.m), 0)::int AS minutes
        FROM scx_activities a
        LEFT JOIN LATERAL (SELECT count(*) AS n FROM scx_activity_signups s WHERE s.activity_id = a.id AND s.status = 'signed_up') su ON TRUE
        LEFT JOIN LATERAL (SELECT count(DISTINCT c.user_id) AS n FROM scx_activity_checkins c WHERE c.activity_id = a.id) ci ON TRUE
        LEFT JOIN LATERAL (SELECT sum(x.minutes) AS m FROM scx_activity_hours x WHERE x.activity_id = a.id AND x.status = 'counted') h ON TRUE
        WHERE ${out.join(' AND ')} GROUP BY a.unit_id, a.category ORDER BY a.unit_id, a.category`, params))
        .map((r) => ({ unitId: r.unit_id, category: r.category, activities: Number(r.activities), signUps: Number(r.sign_ups), attended: Number(r.attended), minutes: Number(r.minutes) }));
    },
  };
};
