'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const CLASH_LIMIT = 500;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const minutes = (t) => (typeof t === 'string' && /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 0);
const SLOT_FIELDS = ['termId', 'sectionId', 'unitId', 'kind', 'date', 'start', 'end', 'rooms', 'invigilatorIds', 'forUserIds', 'note', 'status', 'round', 'editors', 'batchId', 'published', 'cancel', 'publishedAt'];
const COUNTED = new Set(['enrolled', 'audit']);

function slotRow(s, version, now, createdAt) {
  const out = { id: s.id || `exs_${crypto.randomUUID()}` };
  for (const k of SLOT_FIELDS) out[k] = s[k] === undefined ? null : JSON.parse(JSON.stringify(s[k]));
  out.rooms = Array.isArray(out.rooms) ? out.rooms : [];
  out.invigilatorIds = Array.isArray(out.invigilatorIds) ? out.invigilatorIds : [];
  out.forUserIds = Array.isArray(out.forUserIds) ? out.forUserIds : [];
  out.editors = Array.isArray(out.editors) ? out.editors : [];
  out.note = out.note && typeof out.note === 'object' ? out.note : { en: '', th: '' };
  out.status = out.status || 'draft';
  out.round = Number(out.round) || 0;
  out.cancel = out.cancel === true;
  out.version = version;
  out.createdAt = createdAt || now;
  out.updatedAt = now;
  return out;
}

module.exports = function examsJson({ data, persist, copy, ConflictError }) {
  data.examSlots = data.examSlots || [];
  data.examSeats = data.examSeats || [];
  data.examBatches = data.examBatches || [];
  const nowIso = () => new Date().toISOString();
  const enrolments = () => (data.academics && Array.isArray(data.academics.enrollments) ? data.academics.enrollments : []);
  const rosterOf = (slot) => (slot.kind === 'makeup'
    ? [...new Set(slot.forUserIds || [])]
    : enrolments().filter((e) => e.sectionId === slot.sectionId && COUNTED.has(e.status)).map((e) => e.userId));

  const slotMatches = ({ termId, sectionIds, unitIds, status, date, userId, kind, batchId, ids, live: shown } = {}) => {
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const statuses = asList(status);
    const kinds = asList(kind);
    const mine = userId ? new Set(enrolments().filter((e) => e.userId === userId && COUNTED.has(e.status)).map((e) => e.sectionId)) : null;
    return (s) => (!termId || s.termId === termId) && (!sections || sections.has(s.sectionId)) && (!units || units.has(s.unitId)) && (!only || only.has(s.id))
      && (!statuses || statuses.includes(s.status)) && (!date || (shown ? (s.published || {}).date : s.date) === date) && (!kinds || kinds.includes(s.kind)) && (!batchId || s.batchId === batchId)
      && (!shown || (Boolean(s.published) && s.status !== 'cancelled'))
      && (!mine || (s.kind === 'makeup' ? ((shown ? (s.published || {}).forUserIds : s.forUserIds) || []).includes(userId) : mine.has(s.sectionId)));
  };
  const order = (a, b) => (a.date ? 0 : 1) - (b.date ? 0 : 1) || String(a.date || '').localeCompare(String(b.date || '')) || minutes(a.start) - minutes(b.start) || a.id.localeCompare(b.id);
  const live = (s) => s.status !== 'cancelled';
  const overlap = (a, b, pad) => a.date && a.date === b.date && minutes(a.start) < minutes(b.end) + pad && minutes(b.start) < minutes(a.end) + pad;

  return {
    async getExamSlot(id) {
      const s = data.examSlots.find((x) => x.id === id);
      return s ? copy(s) : null;
    },

    async listExamSlots({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.examSlots.filter(slotMatches(filter)).sort(order), limit, offset).map(copy);
    },

    async countExamSlots(filter = {}) {
      return data.examSlots.filter(slotMatches(filter)).length;
    },

    async saveExamSlot(slot, { expectedVersion = 0 } = {}) {
      const i = slot.id ? data.examSlots.findIndex((s) => s.id === slot.id) : -1;
      const cur = i >= 0 ? data.examSlots[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const saved = slotRow(slot, (cur ? cur.version : 0) + 1, nowIso(), cur ? cur.createdAt : null);
      if (saved.kind !== 'makeup' && saved.status !== 'cancelled'
        && data.examSlots.some((s) => s.id !== saved.id && s.sectionId === saved.sectionId && s.kind === saved.kind && s.status !== 'cancelled')) throw new ConflictError('slot');
      if (cur) data.examSlots[i] = saved;
      else data.examSlots.push(saved);
      await persist();
      return copy(saved);
    },

    async replaceExamSeats(slotId, seats = []) {
      data.examSeats = data.examSeats.filter((x) => x.slotId !== slotId);
      for (const s of seats) {
        data.examSeats.push({ slotId, userId: s.userId, room: s.room || null, seat: s.seat === undefined ? null : s.seat, extraMinutes: Number(s.extraMinutes) || 0, separateRoom: s.separateRoom === true });
      }
      await persist();
      return seats.length;
    },

    async listExamSeats({ slotId, slotIds, userId } = {}) {
      const ids = Array.isArray(slotIds) ? new Set(slotIds) : null;
      return data.examSeats.filter((x) => (!slotId || x.slotId === slotId) && (!ids || ids.has(x.slotId)) && (!userId || x.userId === userId))
        .sort((a, b) => a.slotId.localeCompare(b.slotId) || String(a.room || '').localeCompare(String(b.room || '')) || (Number(a.seat) || 0) - (Number(b.seat) || 0))
        .map(copy);
    },

    async examClashes({ termId, unitIds, padMinutes = 0 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const pad = Math.max(0, Math.floor(Number(padMinutes) || 0));
      const slots = data.examSlots.filter((s) => s.termId === termId && live(s)).sort((a, b) => a.id.localeCompare(b.id));
      const people = new Map(slots.map((s) => [s.id, new Set(rosterOf(s))]));
      const out = [];
      for (let i = 0; i < slots.length; i += 1) {
        for (let j = i + 1; j < slots.length; j += 1) {
          const a = slots[i];
          const b = slots[j];
          if (units && !units.has(a.unitId) && !units.has(b.unitId)) continue;
          if (!overlap(a, b, pad)) continue;
          for (const userId of people.get(a.id)) {
            if (!people.get(b.id).has(userId)) continue;
            out.push({ userId, slotA: a.id, slotB: b.id });
            if (out.length >= CLASH_LIMIT) return out;
          }
        }
      }
      return out;
    },

    async roomClashes({ termId } = {}) {
      const slots = data.examSlots.filter((s) => s.termId === termId && live(s)).sort((a, b) => a.id.localeCompare(b.id));
      const out = [];
      for (let i = 0; i < slots.length; i += 1) {
        for (let j = i + 1; j < slots.length; j += 1) {
          const a = slots[i];
          const b = slots[j];
          if (!overlap(a, b, 0)) continue;
          for (const r of a.rooms || []) {
            if ((b.rooms || []).some((x) => x.room === r.room && (x.building || '') === (r.building || '') && (x.campusId || '') === (r.campusId || ''))) {
              out.push({ slotA: a.id, slotB: b.id, room: r.room, building: r.building || '', campusId: r.campusId || '' });
              if (out.length >= CLASH_LIMIT) return out;
            }
          }
        }
      }
      return out;
    },

    async createExamBatch(b) {
      const row = {
        id: b.id || `exb_${crypto.randomUUID()}`, termId: b.termId, unitId: b.unitId || null, slotIds: [...(b.slotIds || [])], digest: b.digest || '', status: b.status || 'pending',
        caseId: b.caseId || null, createdBy: b.createdBy || '', createdAt: b.createdAt || nowIso(),
      };
      if (data.examBatches.some((x) => x.id === row.id)) throw new ConflictError('id');
      data.examBatches.push(row);
      await persist();
      return copy(row);
    },

    async getExamBatch(id) {
      const b = data.examBatches.find((x) => x.id === id);
      return b ? copy(b) : null;
    },

    async updateExamBatch(id, patch = {}, { from } = {}) {
      const b = data.examBatches.find((x) => x.id === id);
      if (!b) throw new ConflictError('batch');
      const froms = asList(from);
      if (froms && !froms.includes(b.status)) throw new ConflictError('status');
      for (const k of ['status', 'caseId', 'digest']) if (patch[k] !== undefined) b[k] = patch[k];
      await persist();
      return copy(b);
    },

    async listExamBatches({ termId, unitIds, status, caseId, limit = 200, offset = 0 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const statuses = asList(status);
      const list = data.examBatches.filter((b) => (!termId || b.termId === termId) && (!units || units.has(b.unitId)) && (!statuses || statuses.includes(b.status)) && (!caseId || b.caseId === caseId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },
  };
};
