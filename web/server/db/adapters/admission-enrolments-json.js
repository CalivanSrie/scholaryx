'use strict';

const LIST_MAX = 500;
const KEY = /^[A-Za-z0-9-]{0,40}$/;
const COUNTER = /^[A-Za-z0-9_-]{1,81}$/;
const low = (s) => String(s || '').trim().toLowerCase();

function rowOf(r) {
  return {
    applicationId: r.applicationId, studentId: r.studentId, counterKey: r.counterKey, seq: Number(r.seq) || 0, userId: r.userId || null,
    status: r.status === 'done' ? 'done' : 'claimed', by: r.by || '', at: r.at || null, doneAt: r.doneAt || null,
  };
}

function checkClaim(c) {
  const width = Number(c.width);
  if (typeof c.applicationId !== 'string' || !c.applicationId || c.applicationId.length > 80) throw new TypeError('claimAdmissionEnrolment: bad application');
  if (!COUNTER.test(String(c.counterKey || '')) || !KEY.test(String(c.before || '')) || !KEY.test(String(c.after || ''))) throw new TypeError('claimAdmissionEnrolment: bad format');
  if (!Number.isInteger(width) || width < 1 || width > 9) throw new TypeError('claimAdmissionEnrolment: bad width');
  return width;
}

module.exports = function admissionEnrolmentsJson({ data, persist, copy, ConflictError }) {
  data.admissionEnrolments = Array.isArray(data.admissionEnrolments) ? data.admissionEnrolments : [];
  if (!data.admissionCounters || typeof data.admissionCounters !== 'object' || Array.isArray(data.admissionCounters)) data.admissionCounters = {};
  const find = (applicationId) => data.admissionEnrolments.find((r) => r.applicationId === String(applicationId)) || null;

  return {
    async claimAdmissionEnrolment(c) {
      const width = checkClaim(c);
      const seen = find(c.applicationId);
      if (seen) return copy(rowOf(seen));
      const key = String(c.counterKey || '');
      const top = 10 ** width - 1;
      const taken = (id) => data.users.some((u) => low(u.studentId) === low(id)) || data.admissionEnrolments.some((r) => low(r.studentId) === low(id));
      let seq = Number(data.admissionCounters[key]) || 0;
      let studentId = '';
      do {
        seq += 1;
        if (seq > top) throw new ConflictError('student_id_full');
        studentId = `${c.before || ''}${String(seq).padStart(width, '0')}${c.after || ''}`;
      } while (taken(studentId));
      data.admissionCounters[key] = seq;
      const row = rowOf({ applicationId: String(c.applicationId), studentId, counterKey: key, seq, by: String(c.by || ''), at: c.at || new Date().toISOString() });
      data.admissionEnrolments.push(row);
      await persist();
      return copy(row);
    },

    async getAdmissionEnrolment(applicationId) {
      const r = find(applicationId);
      return r ? copy(rowOf(r)) : null;
    },

    async listAdmissionEnrolments({ applicationIds } = {}) {
      const wanted = new Set((Array.isArray(applicationIds) ? applicationIds : []).slice(0, LIST_MAX).map(String));
      return data.admissionEnrolments.filter((r) => wanted.has(r.applicationId)).map((r) => copy(rowOf(r)));
    },

    async finishAdmissionEnrolment(applicationId, { userId, at } = {}) {
      const r = find(applicationId);
      if (!r) return null;
      if (typeof userId !== 'string' || !userId) throw new TypeError('finishAdmissionEnrolment: bad user');
      if (r.userId && r.userId !== userId) throw new ConflictError('userId');
      if (data.admissionEnrolments.some((x) => x !== r && x.userId === userId)) throw new ConflictError('userId');
      if (r.status === 'done') return copy(rowOf(r));
      Object.assign(r, { userId, status: 'done', doneAt: at || new Date().toISOString() });
      await persist();
      return copy(rowOf(r));
    },
  };
};
