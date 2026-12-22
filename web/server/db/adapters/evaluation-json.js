'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const LIVE = ['pending', 'published', 'closed'];
const OPEN = ['published', 'closed'];
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ROUND_FIELDS = ['termId', 'unitId', 'unitIds', 'form', 'opensOn', 'closesOn', 'opensAt', 'closesAt', 'minResponses', 'exemptSectionIds', 'sectionIds', 'sectionCount', 'status', 'caseId',
  'digest', 'note', 'editors', 'createdBy', 'approvedAt', 'closedAt'];
const blankAnswers = (form) => Object.fromEntries(((form && form.questions) || []).filter((q) => q.kind === 'scale').map((q) => [q.key, [0, 0, 0, 0, 0]]));

module.exports = function evaluationJson({ data, persist, copy, ConflictError }) {
  data.evaluationForms = data.evaluationForms || [];
  data.evaluationRounds = data.evaluationRounds || [];
  data.evaluationTallies = data.evaluationTallies || [];
  const byDone = (a, b) => (a.roundId < b.roundId ? -1 : a.roundId > b.roundId ? 1 : a.sectionId < b.sectionId ? -1 : a.sectionId > b.sectionId ? 1 : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);
  data.evaluationDone = (data.evaluationDone || []).map((d) => ({ roundId: d.roundId, sectionId: d.sectionId, userId: d.userId, counted: Boolean(d.counted) }))
    .sort(byDone);
  const nowIso = () => new Date().toISOString();
  const academics = () => data.academics || { sections: [], enrollments: [] };
  const roundOf = (id) => data.evaluationRounds.find((r) => r.id === id) || null;
  const tallyOf = (roundId, sectionId) => data.evaluationTallies.find((t) => t.roundId === roundId && t.sectionId === sectionId) || null;
  const doneOf = (roundId, sectionId, userId) => data.evaluationDone.find((d) => d.roundId === roundId && d.sectionId === sectionId && d.userId === userId) || null;
  const enrolledIn = (userId, sectionId) => academics().enrollments.some((e) => e.userId === userId && e.sectionId === sectionId && e.status === 'enrolled');
  const sheetPublished = (sectionId) => (data.gradeSheets || []).some((s) => s.sectionId === sectionId && s.status === 'published');
  const sectionNo = (sectionId, sections = null) => {
    const s = sections ? sections.get(sectionId) : academics().sections.find((x) => x.id === sectionId);
    return s ? String(s.section || '') : '';
  };
  const sectionMap = () => new Map(academics().sections.map((s) => [s.id, s]));
  const tallyRow = (t, sections = null) => ({
    roundId: t.roundId, sectionId: t.sectionId, termId: t.termId, unitId: t.unitId, courseCode: t.courseCode, section: sectionNo(t.sectionId, sections), n: t.n,
    answers: JSON.parse(JSON.stringify(t.answers || {})), comments: [...(t.comments || [])], teacherIds: [...(t.teacherIds || [])], enrolled: t.enrolled || 0, closed: Boolean(t.closed),
  });

  const roundMatches = ({ termId, status, unitIds, createdBy } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (r) => (!termId || r.termId === termId) && (!statuses || statuses.includes(r.status)) && (!units || units.has(r.unitId)) && (!createdBy || r.createdBy === createdBy);
  };
  const tallyMatches = ({ roundId, roundIds, sectionIds, unitIds, termId, courseCode, teacherId, minN, closed, released, sheets } = {}) => {
    const rounds = Array.isArray(roundIds) ? new Set(roundIds) : null;
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (t) => {
      if ((roundId && t.roundId !== roundId) || (rounds && !rounds.has(t.roundId)) || (sections && !sections.has(t.sectionId)) || (units && !units.has(t.unitId))) return false;
      if ((termId && t.termId !== termId) || (courseCode && t.courseCode !== courseCode) || (teacherId && !(t.teacherIds || []).includes(teacherId))) return false;
      if (minN !== undefined && minN !== null && t.n < Number(minN)) return false;
      if (closed !== undefined && closed !== null && Boolean(t.closed) !== Boolean(closed)) return false;
      if (released) {
        const r = roundOf(t.roundId);
        if (!r || r.status !== 'closed' || !t.closed || t.n < r.minResponses) return false;
        if (sheets && !sheetPublished(t.sectionId)) return false;
      }
      return true;
    };
  };
  const byTally = (a, b) => a.termId.localeCompare(b.termId) || a.courseCode.localeCompare(b.courseCode) || a.sectionId.localeCompare(b.sectionId) || a.roundId.localeCompare(b.roundId);

  return {
    async getEvaluationForm(key) {
      const f = data.evaluationForms.find((x) => x.key === key);
      return f ? copy(f) : null;
    },

    async listEvaluationForms() {
      return [...data.evaluationForms].sort((a, b) => a.key.localeCompare(b.key)).map(copy);
    },

    async saveEvaluationForm(f, { expectedVersion = 0 } = {}) {
      const i = data.evaluationForms.findIndex((x) => x.key === f.key);
      const cur = i >= 0 ? data.evaluationForms[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = {
        key: f.key, name: { en: String((f.name && f.name.en) || ''), th: String((f.name && f.name.th) || '') }, questions: JSON.parse(JSON.stringify(f.questions || [])),
        active: f.active !== false, version: (cur ? cur.version : 0) + 1, updatedAt: nowIso(), updatedBy: String(f.updatedBy || ''),
      };
      if (cur) data.evaluationForms[i] = row;
      else data.evaluationForms.push(row);
      await persist();
      return copy(row);
    },

    async getEvaluationRound(id) {
      const r = roundOf(id);
      return r ? copy(r) : null;
    },

    async listEvaluationRounds({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.evaluationRounds.filter(roundMatches(filter)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countEvaluationRounds(filter = {}) {
      return data.evaluationRounds.filter(roundMatches(filter)).length;
    },

    async saveEvaluationRound(r, { expectedVersion = 0 } = {}) {
      const i = r.id ? data.evaluationRounds.findIndex((x) => x.id === r.id) : -1;
      const cur = i >= 0 ? data.evaluationRounds[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { id: r.id || `evr_${crypto.randomUUID()}` };
      for (const k of ROUND_FIELDS) row[k] = r[k] === undefined ? null : JSON.parse(JSON.stringify(r[k]));
      for (const k of ['unitIds', 'exemptSectionIds', 'sectionIds', 'editors']) row[k] = Array.isArray(row[k]) ? row[k] : [];
      row.sectionCount = Number(row.sectionCount) || 0;
      row.note = row.note || '';
      row.digest = row.digest || '';
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : r.createdAt || nowIso();
      if (cur) data.evaluationRounds[i] = row;
      else data.evaluationRounds.push(row);
      await persist();
      return copy(row);
    },

    async publishEvaluationRound({ roundId, expectedVersion, unitIds, sectionIds, at }) {
      const r = roundOf(roundId);
      if (!r || r.version !== Number(expectedVersion) || r.status !== 'pending') throw new ConflictError('version');
      const wanted = new Set(sectionIds || []);
      const taken = data.evaluationTallies.some((t) => {
        if (t.roundId === roundId || !wanted.has(t.sectionId)) return false;
        const other = roundOf(t.roundId);
        return other && other.termId === r.termId && LIVE.includes(other.status);
      });
      if (taken) throw new ConflictError('round_overlap');
      const blank = blankAnswers(r.form);
      const made = academics().sections.filter((s) => wanted.has(s.id)).map((s) => ({
        roundId, sectionId: s.id, termId: s.termId, unitId: s.unitId || null, courseCode: s.courseCode, n: 0, answers: JSON.parse(JSON.stringify(blank)), comments: [], teacherIds: [], enrolled: 0, closed: false,
      }));
      data.evaluationTallies = data.evaluationTallies.filter((t) => t.roundId !== roundId).concat(made);
      Object.assign(r, { status: 'published', unitIds: [...(unitIds || [])], sectionCount: made.length, approvedAt: at || nowIso(), version: r.version + 1 });
      await persist();
      return copy(r);
    },

    async cancelEvaluationRound({ roundId, expectedVersion, at }) {
      const r = roundOf(roundId);
      if (!r || r.version !== Number(expectedVersion)) throw new ConflictError('version');
      if (data.evaluationDone.some((d) => d.roundId === roundId)) throw new ConflictError('already_open');
      data.evaluationTallies = data.evaluationTallies.filter((t) => t.roundId !== roundId);
      Object.assign(r, { status: 'cancelled', closedAt: at || nowIso(), version: r.version + 1 });
      await persist();
      return copy(r);
    },

    async closeEvaluationRound({ roundId, at }) {
      const r = roundOf(roundId);
      if (!r || r.status !== 'published') return null;
      const A = academics();
      for (const t of data.evaluationTallies) {
        if (t.roundId !== roundId) continue;
        const s = A.sections.find((x) => x.id === t.sectionId);
        t.teacherIds = s ? [...(s.teacherIds || [])] : [];
        t.enrolled = A.enrollments.filter((e) => e.sectionId === t.sectionId && e.status === 'enrolled').length;
        t.closed = true;
      }
      Object.assign(r, { status: 'closed', closedAt: at || nowIso(), version: r.version + 1 });
      await persist();
      return copy(r);
    },

    async evaluationTargets({ userId, termId } = {}) {
      const out = [];
      for (const e of academics().enrollments) {
        if (e.userId !== userId || e.status !== 'enrolled' || (termId && e.termId !== termId)) continue;
        for (const t of data.evaluationTallies) {
          if (t.sectionId !== e.sectionId) continue;
          const r = roundOf(t.roundId);
          if (!r || !OPEN.includes(r.status)) continue;
          const d = doneOf(t.roundId, t.sectionId, userId);
          out.push({ roundId: r.id, sectionId: t.sectionId, termId: t.termId, opensAt: r.opensAt, closesAt: r.closesAt, status: r.status, done: Boolean(d) });
        }
      }
      return out.sort((a, b) => String(a.closesAt).localeCompare(String(b.closesAt)) || a.sectionId.localeCompare(b.sectionId));
    },

    async evaluationPending({ userId, sectionIds, now } = {}) {
      const asked = new Set(sectionIds || []);
      const at = Date.parse(now || nowIso());
      const out = new Set();
      for (const t of data.evaluationTallies) {
        if (!asked.has(t.sectionId) || out.has(t.sectionId)) continue;
        const r = roundOf(t.roundId);
        if (!r || !OPEN.includes(r.status) || !(Date.parse(r.opensAt) <= at)) continue;
        if (!enrolledIn(userId, t.sectionId) || doneOf(t.roundId, t.sectionId, userId)) continue;
        out.add(t.sectionId);
      }
      return [...out];
    },

    async recordEvaluation({ roundId, sectionId, userId, counted, answers, comment }) {
      const t = tallyOf(roundId, sectionId);
      if (!t) throw new ConflictError('tally');
      if (doneOf(roundId, sectionId, userId)) throw new ConflictError('done');
      const counts = Boolean(counted) && !t.closed;
      const row = { roundId, sectionId, userId, counted: counts };
      const place = data.evaluationDone.findIndex((d) => byDone(d, row) > 0);
      data.evaluationDone.splice(place < 0 ? data.evaluationDone.length : place, 0, row);
      if (counts) {
        t.n += 1;
        for (const [key, value] of Object.entries(answers || {})) {
          if (!Array.isArray(t.answers[key]) || !Number.isInteger(value) || value < 1 || value > 5) continue;
          t.answers[key][value - 1] += 1;
        }
        if (typeof comment === 'string' && comment) t.comments.splice(crypto.randomInt(0, t.comments.length + 1), 0, comment);
      }
      await persist();
      return { done: true, counted: counts };
    },

    async listEvaluationTallies({ limit = 200, offset = 0, ...filter } = {}) {
      const sections = sectionMap();
      return page(data.evaluationTallies.filter(tallyMatches(filter)).sort(byTally), limit, offset).map((t) => tallyRow(t, sections));
    },

    async evaluationTotals(filter = {}) {
      const out = { sections: 0, n: 0, roundIds: [], answers: {} };
      const rounds = new Set();
      for (const t of data.evaluationTallies.filter(tallyMatches(filter))) {
        out.sections += 1;
        out.n += Number(t.n) || 0;
        rounds.add(t.roundId);
        for (const [key, counts] of Object.entries(t.answers || {})) {
          if (!Array.isArray(counts)) continue;
          if (!out.answers[key]) out.answers[key] = [0, 0, 0, 0, 0];
          for (let i = 0; i < 5; i += 1) out.answers[key][i] += Number(counts[i]) || 0;
        }
      }
      out.roundIds = [...rounds].sort();
      return out;
    },

    async countEvaluationTallies(filter = {}) {
      return data.evaluationTallies.filter(tallyMatches(filter)).length;
    },

    async getEvaluationTally(roundId, sectionId) {
      const t = tallyOf(roundId, sectionId);
      return t ? tallyRow(t) : null;
    },

    async evaluationProgress({ roundId, by = 'unit', unitIds, limit, offset = 0 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const groups = new Map();
      const tallies = data.evaluationTallies.filter((t) => t.roundId === roundId && (!units || units.has(t.unitId)));
      const wanted = new Set(tallies.map((t) => t.sectionId));
      const eligible = new Map();
      for (const e of academics().enrollments) if (e.status === 'enrolled' && wanted.has(e.sectionId)) eligible.set(e.sectionId, (eligible.get(e.sectionId) || 0) + 1);
      const done = new Map();
      for (const d of data.evaluationDone) if (d.roundId === roundId && wanted.has(d.sectionId)) done.set(d.sectionId, (done.get(d.sectionId) || 0) + 1);
      const sections = by === 'section' ? sectionMap() : null;
      for (const t of tallies) {
        const key = by === 'section' ? t.sectionId : t.unitId || '';
        if (!groups.has(key)) groups.set(key, by === 'section' ? { courseCode: t.courseCode, section: sectionNo(t.sectionId, sections), done: 0, eligible: 0 } : { done: 0, eligible: 0 });
        const g = groups.get(key);
        g.eligible += eligible.get(t.sectionId) || 0;
        g.done += done.get(t.sectionId) || 0;
      }
      const list = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, g]) => ({ [by === 'section' ? 'sectionId' : 'unitId']: key, ...g }));
      return limit === undefined || limit === null ? list : page(list, limit, offset);
    },
  };
};
