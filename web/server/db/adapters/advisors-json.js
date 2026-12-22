'use strict';

const crypto = require('node:crypto');

const LIMIT = 500;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const norm = (s) => String(s || '').normalize('NFC').toLowerCase();
const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'th') || String(a.id).localeCompare(String(b.id));
const APPOINTMENT_FIELDS = ['advisorId', 'studentId', 'date', 'start', 'end', 'startsAt', 'endsAt', 'mode', 'place', 'link', 'topic', 'status', 'cancelledBy', 'cancelledAt', 'bookedBy', 'bookedAt'];
const NOTE_FIELDS = ['studentId', 'advisorId', 'appointmentId', 'on', 'kind', 'sealed', 'shared'];
const LIVE = (a) => a.status !== 'cancelled';
const ABSENCE_AT = { warn: ['warn', 'limit'], limit: ['limit'] };
const liveFlag = (f, live) => Boolean(f && f.flaggedAt) && (!live || (live.lowGpax === true && f.lowGpax === true) || (ABSENCE_AT[live.absenceLevel] || []).includes(f.absence));

module.exports = function advisorsJson({ data, persist, copy, ConflictError }) {
  data.advisorAppointments = data.advisorAppointments || [];
  data.advisorNotes = data.advisorNotes || [];
  data.advisorFlags = data.advisorFlags || [];
  const nowIso = () => new Date().toISOString();
  const users = () => data.users || [];
  const isStudent = (u) => (Array.isArray(u.roles) && u.roles.length ? u.roles.some((r) => r && r.roleId === 'student') : !u.orgUnitId && u.role === 'student');
  const confirmed = (u) => Boolean(u.advisorId) && u.advisorRecords === u.advisorId && u.id !== u.advisorId;
  const flagsBy = () => new Map(data.advisorFlags.map((f) => [f.userId, f]));
  const flagOf = (flags, u) => {
    const f = flags.get(u.id);
    return f && confirmed(u) && f.advisorId === u.advisorId ? f : null;
  };
  const flagOut = (f) => (f ? { termId: f.termId || null, lowGpax: f.lowGpax === true, absence: f.absence || null, flaggedAt: f.flaggedAt || null, checkedAt: f.checkedAt || null } : null);
  const studentOut = (u, f) => ({
    id: u.id, studentId: u.studentId || '', name: u.name || '', email: u.email || '', orgUnitId: u.orgUnitId || null, advisorId: u.advisorId || null, advisorRecords: u.advisorRecords || null, flag: flagOut(f),
  });
  const matchesText = (u, q) => !q || norm(`${u.name} ${u.studentId}`).includes(norm(q));
  const flaggedOk = (f, flagged, flaggedSince, live) => (!flagged || liveFlag(f, live)) && (!flaggedSince || Boolean(f && f.flaggedAt && Date.parse(f.flaggedAt) >= Date.parse(flaggedSince)));

  const advisees = ({ advisorId, userId, q, flagged, flaggedSince, live } = {}) => {
    const flags = flagsBy();
    return users().filter((u) => advisorId && u.active !== false && isStudent(u) && u.advisorId === advisorId && confirmed(u) && (!userId || u.id === userId) && matchesText(u, q))
      .map((u) => ({ u, f: flagOf(flags, u) }))
      .filter(({ f }) => flaggedOk(f, flagged, flaggedSince, live))
      .sort((a, b) => byName(a.u, b.u));
  };
  const advising = ({ unitIds, advisor, flagged, q, live } = {}) => {
    const flags = flagsBy();
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return users().filter((u) => u.active !== false && isStudent(u) && (!units || units.has(u.orgUnitId)) && matchesText(u, q))
      .filter((u) => !advisor || (advisor === 'none' ? !u.advisorId : advisor === 'unconfirmed' ? Boolean(u.advisorId) && !confirmed(u) : advisor === 'any' ? confirmed(u) : true))
      .map((u) => ({ u, f: flagOf(flags, u) }))
      .filter(({ f }) => flaggedOk(f, flagged, null, live))
      .sort((a, b) => byName(a.u, b.u));
  };

  const appointmentMatches = ({ advisorId, studentId, status, from, to, since } = {}) => {
    const statuses = asList(status);
    return (a) => (!advisorId || a.advisorId === advisorId) && (!studentId || a.studentId === studentId) && (!statuses || statuses.includes(a.status))
      && (!from || Date.parse(a.startsAt) >= Date.parse(from)) && (!to || Date.parse(a.startsAt) < Date.parse(to))
      && (!since || (a.bookedAt && Date.parse(a.bookedAt) >= Date.parse(since)) || (a.cancelledAt && Date.parse(a.cancelledAt) >= Date.parse(since)));
  };
  const byStart = (a, b) => String(a.startsAt).localeCompare(String(b.startsAt)) || a.id.localeCompare(b.id);
  const noteMatches = ({ studentId, advisorId, shared, since } = {}) => (n) => (!studentId || n.studentId === studentId) && (!advisorId || n.advisorId === advisorId)
    && (shared === undefined || shared === null || n.shared === Boolean(shared)) && (!since || Date.parse(n.updatedAt) >= Date.parse(since));
  const byNewest = (a, b) => String(b.on).localeCompare(String(a.on)) || String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id);
  const appointmentRow = (a, id, version, createdAt) => {
    const row = { id };
    for (const k of APPOINTMENT_FIELDS) row[k] = a[k] === undefined ? null : a[k];
    row.place = String(row.place || '');
    row.link = String(row.link || '');
    row.topic = String(row.topic || '');
    row.version = version;
    row.createdAt = createdAt;
    return row;
  };

  return {
    async listAdvisees({ limit = 50, offset = 0, ...filter } = {}) {
      return page(advisees(filter), limit, offset).map(({ u, f }) => studentOut(u, f));
    },

    async countAdvisees(filter = {}) {
      return advisees(filter).length;
    },

    async listAdvisingStudents({ limit = 50, offset = 0, ...filter } = {}) {
      return page(advising(filter), limit, offset).map(({ u, f }) => studentOut(u, f));
    },

    async countAdvisingStudents(filter = {}) {
      return advising(filter).length;
    },

    async advisingCounts({ unitIds, live } = {}) {
      const out = { students: 0, withAdvisor: 0, unconfirmed: 0, flagged: 0 };
      for (const { u, f } of advising({ unitIds })) {
        out.students += 1;
        if (confirmed(u)) out.withAdvisor += 1;
        else if (u.advisorId) out.unconfirmed += 1;
        if (liveFlag(f, live)) out.flagged += 1;
      }
      return out;
    },

    async advisorLoads({ unitIds, since, live, limit = 50, offset = 0 } = {}) {
      const groups = new Map();
      for (const { u, f } of advising({ unitIds })) {
        if (!confirmed(u)) continue;
        const g = groups.get(u.advisorId) || { advisorId: u.advisorId, advisees: 0, flagged: 0, meetings: 0, lastNoteOn: null };
        g.advisees += 1;
        if (liveFlag(f, live)) g.flagged += 1;
        groups.set(u.advisorId, g);
      }
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const homes = units ? new Map(users().map((u) => [u.id, u.orgUnitId])) : null;
      const inScope = (studentId) => !units || units.has(homes.get(studentId));
      for (const a of data.advisorAppointments) {
        const g = groups.get(a.advisorId);
        if (g && a.status === 'held' && (!since || Date.parse(a.startsAt) >= Date.parse(since)) && inScope(a.studentId)) g.meetings += 1;
      }
      for (const n of data.advisorNotes) {
        const g = groups.get(n.advisorId);
        if (g && inScope(n.studentId) && (!g.lastNoteOn || n.on > g.lastNoteOn)) g.lastNoteOn = n.on;
      }
      const list = [...groups.values()].sort((a, b) => b.advisees - a.advisees || a.advisorId.localeCompare(b.advisorId));
      return page(list, limit, offset).map((g) => ({ ...g, total: list.length }));
    },

    async studentsForRisk({ afterId = '', limit = 200 } = {}) {
      const list = users().filter((u) => u.active !== false && isStudent(u) && confirmed(u) && String(u.id) > String(afterId || ''))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return list.slice(0, Math.max(0, Math.min(2000, Math.floor(Number(limit) || 0)))).map((u) => ({
        id: u.id, studentId: u.studentId || '', name: u.name || '', orgUnitId: u.orgUnitId || null, advisorId: u.advisorId, advisorRecords: u.advisorRecords, active: true,
      }));
    },

    async saveAdvisorFlags(rows) {
      const list = (Array.isArray(rows) ? rows : []).slice(0, 500);
      const made = [];
      for (const r of list) {
        const i = data.advisorFlags.findIndex((f) => f.userId === r.userId);
        const cur = i >= 0 ? data.advisorFlags[i] : null;
        const at = r.at || nowIso();
        const flagged = r.lowGpax === true || Boolean(r.absence);
        const same = cur && cur.flaggedAt && cur.advisorId === r.advisorId;
        const row = {
          userId: String(r.userId), advisorId: String(r.advisorId), termId: r.termId || null, lowGpax: r.lowGpax === true, absence: r.absence || null,
          flaggedAt: flagged ? (same ? cur.flaggedAt : at) : null, checkedAt: at,
        };
        if (flagged && !same) made.push(row.userId);
        if (cur) data.advisorFlags[i] = row;
        else data.advisorFlags.push(row);
      }
      if (list.length) await persist();
      return made;
    },

    async getAdvisorAppointment(id) {
      const a = data.advisorAppointments.find((x) => x.id === id);
      return a ? copy(a) : null;
    },

    async listAdvisorAppointments({ limit = 50, offset = 0, ...filter } = {}) {
      return page(data.advisorAppointments.filter(appointmentMatches(filter)).sort(byStart), limit, offset).map(copy);
    },

    async countAdvisorAppointments(filter = {}) {
      return data.advisorAppointments.filter(appointmentMatches(filter)).length;
    },

    async saveAdvisorAppointment(a, { expectedVersion = 0 } = {}) {
      const i = a.id ? data.advisorAppointments.findIndex((x) => x.id === a.id) : -1;
      const cur = i >= 0 ? data.advisorAppointments[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = appointmentRow(a, a.id || `ava_${crypto.randomUUID()}`, (cur ? cur.version : 0) + 1, cur ? cur.createdAt : a.createdAt || nowIso());
      if (cur) data.advisorAppointments[i] = row;
      else data.advisorAppointments.push(row);
      await persist();
      return copy(row);
    },

    async addAdvisorAppointments(advisorId, rows) {
      const list = (Array.isArray(rows) ? rows : []).slice(0, 100);
      const taken = data.advisorAppointments.filter((a) => a.advisorId === advisorId && LIVE(a)).map((a) => [Date.parse(a.startsAt), Date.parse(a.endsAt)]);
      const made = [];
      const at = nowIso();
      for (const r of list) {
        const s = Date.parse(r.startsAt);
        const e = Date.parse(r.endsAt);
        if (taken.some(([a, b]) => a < e && b > s)) throw new ConflictError('overlap');
        taken.push([s, e]);
        made.push(appointmentRow({ ...r, advisorId }, r.id || `ava_${crypto.randomUUID()}`, 1, r.createdAt || at));
      }
      data.advisorAppointments.push(...made);
      if (made.length) await persist();
      return made.map(copy);
    },

    async bookAdvisorAppointment({ id, studentId, topic = '', at, maxBooked }) {
      const a = data.advisorAppointments.find((x) => x.id === id);
      const when = at || nowIso();
      if (!a || a.status !== 'open' || a.studentId || Date.parse(a.startsAt) <= Date.parse(when)) throw new ConflictError('taken');
      const booked = data.advisorAppointments.filter((x) => x.studentId === studentId && x.status === 'booked' && Date.parse(x.startsAt) > Date.parse(when)).length;
      if (booked >= Number(maxBooked)) throw new ConflictError('too_many');
      Object.assign(a, { studentId: String(studentId), topic: String(topic || ''), status: 'booked', bookedAt: when, bookedBy: 'student', version: a.version + 1 });
      await persist();
      return copy(a);
    },

    async getAdvisorNote(id) {
      const n = data.advisorNotes.find((x) => x.id === id);
      return n ? copy(n) : null;
    },

    async listAdvisorNotes({ limit = 50, offset = 0, ...filter } = {}) {
      return page(data.advisorNotes.filter(noteMatches(filter)).sort(byNewest), limit, offset).map(copy);
    },

    async countAdvisorNotes(filter = {}) {
      return data.advisorNotes.filter(noteMatches(filter)).length;
    },

    async saveAdvisorNote(n, { expectedVersion = 0 } = {}) {
      const i = n.id ? data.advisorNotes.findIndex((x) => x.id === n.id) : -1;
      const cur = i >= 0 ? data.advisorNotes[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const at = nowIso();
      const row = { id: n.id || `avn_${crypto.randomUUID()}` };
      for (const k of NOTE_FIELDS) row[k] = n[k] === undefined ? null : n[k];
      row.shared = row.shared === true;
      row.sealed = String(row.sealed || '');
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : n.createdAt || at;
      row.updatedAt = at;
      if (cur) data.advisorNotes[i] = row;
      else data.advisorNotes.push(row);
      await persist();
      return copy(row);
    },

    async lastAdvisorNotes({ advisorId, studentIds } = {}) {
      const want = new Set(Array.isArray(studentIds) ? studentIds : []);
      const out = new Map();
      for (const n of data.advisorNotes) {
        if (n.advisorId !== advisorId || !want.has(n.studentId)) continue;
        if (!out.has(n.studentId) || n.on > out.get(n.studentId)) out.set(n.studentId, n.on);
      }
      return [...out.entries()].map(([studentId, lastOn]) => ({ studentId, lastOn }));
    },
  };
};
