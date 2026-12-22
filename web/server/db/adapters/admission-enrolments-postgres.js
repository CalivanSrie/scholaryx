'use strict';

const LIST_MAX = 500;
const KEY = /^[A-Za-z0-9-]{0,40}$/;
const COUNTER = /^[A-Za-z0-9_-]{1,81}$/;
const SKIP_MAX = 100000;

function checkClaim(c) {
  const width = Number(c.width);
  if (typeof c.applicationId !== 'string' || !c.applicationId || c.applicationId.length > 80) throw new TypeError('claimAdmissionEnrolment: bad application');
  if (!COUNTER.test(String(c.counterKey || '')) || !KEY.test(String(c.before || '')) || !KEY.test(String(c.after || ''))) throw new TypeError('claimAdmissionEnrolment: bad format');
  if (!Number.isInteger(width) || width < 1 || width > 9) throw new TypeError('claimAdmissionEnrolment: bad width');
  return width;
}

module.exports = function admissionEnrolmentsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRow = (r) => r && {
    applicationId: r.application_id, studentId: r.student_id, counterKey: r.counter_key, seq: Number(r.seq) || 0, userId: r.user_id || null,
    status: r.status === 'done' ? 'done' : 'claimed', by: r.by_id || '', at: iso(r.at), doneAt: iso(r.done_at),
  };
  const get = async (applicationId) => toRow(await one('SELECT * FROM scx_admission_enrolments WHERE application_id = $1', [String(applicationId)]));

  return {
    async claimAdmissionEnrolment(c) {
      const width = checkClaim(c);
      const seen = await get(c.applicationId);
      if (seen) return seen;
      const key = String(c.counterKey || '');
      const top = 10 ** width - 1;
      let made = null;
      try {
        await inTransaction(async (q) => {
          await q('INSERT INTO scx_admission_counters (key, seq) VALUES ($1, 0) ON CONFLICT (key) DO NOTHING', [key]);
          const [counter] = await q('SELECT seq FROM scx_admission_counters WHERE key = $1 FOR UPDATE', [key]);
          let seq = Number(counter.seq) || 0;
          let studentId = '';
          for (let tries = 0; ; tries += 1) {
            seq += 1;
            if (seq > top || tries > SKIP_MAX) throw new ConflictError('student_id_full');
            studentId = `${c.before || ''}${String(seq).padStart(width, '0')}${c.after || ''}`;
            const [hit] = await q(`SELECT (EXISTS (SELECT 1 FROM scx_users WHERE lower(student_id) = lower($1))
              OR EXISTS (SELECT 1 FROM scx_admission_enrolments WHERE lower(student_id) = lower($1))) AS taken`, [studentId]);
            if (!hit.taken) break;
          }
          await q('UPDATE scx_admission_counters SET seq = $2 WHERE key = $1', [key, seq]);
          const [row] = await q(`INSERT INTO scx_admission_enrolments (application_id, student_id, counter_key, seq, status, by_id, at)
            VALUES ($1, $2, $3, $4, 'claimed', $5, coalesce($6::timestamptz, now())) RETURNING *`, [String(c.applicationId), studentId, key, seq, String(c.by || ''), c.at || null]);
          made = toRow(row);
        });
      } catch (err) {
        if (err.code === '23505') {
          const again = await get(c.applicationId);
          if (again) return again;
        }
        throw err;
      }
      return made;
    },

    async getAdmissionEnrolment(applicationId) {
      return get(applicationId);
    },

    async listAdmissionEnrolments({ applicationIds } = {}) {
      const ids = (Array.isArray(applicationIds) ? applicationIds : []).slice(0, LIST_MAX).map(String);
      if (!ids.length) return [];
      return (await rows('SELECT * FROM scx_admission_enrolments WHERE application_id = ANY($1::text[])', [ids])).map(toRow);
    },

    async finishAdmissionEnrolment(applicationId, { userId, at } = {}) {
      if (typeof userId !== 'string' || !userId) throw new TypeError('finishAdmissionEnrolment: bad user');
      const cur = await get(applicationId);
      if (!cur) return null;
      if (cur.userId && cur.userId !== userId) throw new ConflictError('userId');
      if (cur.status === 'done') return cur;
      try {
        return toRow(await one(`UPDATE scx_admission_enrolments SET user_id = $2, status = 'done', done_at = coalesce($3::timestamptz, now())
          WHERE application_id = $1 AND (user_id IS NULL OR user_id = $2) RETURNING *`, [String(applicationId), userId, at || null])) || get(applicationId);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('userId');
        throw err;
      }
    },
  };
};
