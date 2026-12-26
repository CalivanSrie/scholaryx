'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const MEETING_LIMIT = 500;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ms = (v) => (v ? Date.parse(v) : NaN);
const low = (v) => String(v || '').trim().toLowerCase();
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
const HOLDING = new Set(['pending', 'approved', 'checked_out']);
const RESOURCE_FIELDS = ['unitId', 'kind', 'code', 'name', 'description', 'campusId', 'building', 'room', 'timetableRoom', 'capacity', 'audience', 'unitOnly', 'requiresApproval',
  'managerIds', 'rules', 'active', 'editors', 'createdBy'];
const BOOKING_FIELDS = ['resourceId', 'unitId', 'userId', 'kind', 'date', 'start', 'end', 'fromDate', 'toDate', 'startsAt', 'endsAt', 'purpose', 'attendees', 'status', 'caseId', 'note',
  'cancelledBy', 'createdAt', 'decidedAt', 'cancelledAt', 'checkedOutAt', 'returnedAt'];

module.exports = function bookingsJson({ data, persist, copy, ConflictError }) {
  data.bookingResources = data.bookingResources || [];
  data.bookings = data.bookings || [];
  data.bookingSlots = data.bookingSlots || [];
  const nowIso = () => new Date().toISOString();
  const byId = new Map(data.bookings.map((b) => [b.id, b]));
  const slots = new Map();
  const slotsOf = (resourceId) => {
    if (!slots.has(resourceId)) slots.set(resourceId, new Map());
    return slots.get(resourceId);
  };
  for (const s of data.bookingSlots) slotsOf(s.resourceId).set(s.slot, s.bookingId);

  const resourceRow = (r, cur) => {
    const row = { id: r.id || `brs_${crypto.randomUUID()}` };
    for (const k of RESOURCE_FIELDS) row[k] = r[k] === undefined ? null : JSON.parse(JSON.stringify(r[k]));
    row.managerIds = Array.isArray(row.managerIds) ? row.managerIds : [];
    row.editors = Array.isArray(row.editors) ? row.editors : [];
    row.name = row.name && typeof row.name === 'object' ? row.name : { en: '', th: '' };
    row.description = row.description && typeof row.description === 'object' ? row.description : { en: '', th: '' };
    row.rules = row.rules && typeof row.rules === 'object' ? row.rules : {};
    row.building = row.building || '';
    row.room = row.room || '';
    for (const k of ['timetableRoom', 'unitOnly', 'requiresApproval']) row[k] = row[k] === true;
    row.active = row.active !== false;
    row.version = (cur ? cur.version : 0) + 1;
    row.createdAt = cur ? cur.createdAt : r.createdAt || nowIso();
    row.updatedAt = nowIso();
    return row;
  };
  const bookingRow = (b) => {
    const row = { id: b.id || `bk_${crypto.randomUUID()}` };
    for (const k of BOOKING_FIELDS) row[k] = b[k] === undefined ? null : JSON.parse(JSON.stringify(b[k]));
    row.purpose = row.purpose || '';
    row.note = row.note || '';
    row.createdAt = row.createdAt || nowIso();
    row.version = 1;
    return row;
  };

  const resourceMatches = ({ unitIds, kind, active, campusId, q, ids, timetableRoom, bookable } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    const homes = bookable && Array.isArray(bookable.unitIds) ? new Set(bookable.unitIds) : null;
    return (r) => (!units || units.has(r.unitId)) && (!kind || r.kind === kind) && (active === undefined || active === null || r.active === active)
      && (!campusId || r.campusId === campusId) && (!only || only.has(r.id)) && (timetableRoom === undefined || timetableRoom === null || r.timetableRoom === timetableRoom)
      && (!needle || low(r.code).includes(needle) || low(r.name && r.name.en).includes(needle) || low(r.name && r.name.th).includes(needle))
      && (!bookable || (r.active && (r.audience === 'all' || !bookable.student) && (!r.unitOnly || (homes && homes.has(r.unitId)))));
  };
  const byCode = (a, b) => low(a.code).localeCompare(low(b.code)) || a.id.localeCompare(b.id);

  const bookingMatches = ({ resourceId, resourceIds, unitIds, userId, status, kind, from, to, caseId, ids, endsBefore, endsAfter, startsBefore, decidedSince, cancelledSince } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const resources = Array.isArray(resourceIds) ? new Set(resourceIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    return (b) => (!resourceId || b.resourceId === resourceId) && (!resources || resources.has(b.resourceId)) && (!units || units.has(b.unitId)) && (!userId || b.userId === userId)
      && (!statuses || statuses.includes(b.status)) && (!kind || b.kind === kind) && (!caseId || b.caseId === caseId) && (!only || only.has(b.id))
      && (!from || ms(b.endsAt) > ms(from)) && (!to || ms(b.startsAt) < ms(to)) && (!endsBefore || ms(b.endsAt) <= ms(endsBefore)) && (!endsAfter || ms(b.endsAt) > ms(endsAfter))
      && (!startsBefore || ms(b.startsAt) <= ms(startsBefore)) && (!decidedSince || (b.decidedAt && ms(b.decidedAt) >= ms(decidedSince)))
      && (!cancelledSince || (b.cancelledAt && ms(b.cancelledAt) >= ms(cancelledSince)));
  };
  const byStart = (a, b) => ms(a.startsAt) - ms(b.startsAt) || a.id.localeCompare(b.id);
  const release = (b, after = null) => {
    const mine = slotsOf(b.resourceId);
    const gone = new Set();
    for (const [slot, id] of mine) {
      if (id === b.id && (after === null || slot.slice(0, 10) > after)) {
        mine.delete(slot);
        gone.add(slot);
      }
    }
    if (gone.size) data.bookingSlots = data.bookingSlots.filter((s) => !(s.bookingId === b.id && gone.has(s.slot)));
  };
  const keyMatches = (m, x) => low(m.room) === low(x.room) && (!m.building || !x.building || low(m.building) === low(x.building)) && (!m.campusId || !x.campusId || m.campusId === x.campusId);

  return {
    async getBookingResource(id) {
      const r = data.bookingResources.find((x) => x.id === id);
      return r ? copy(r) : null;
    },

    async listBookingResources({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.bookingResources.filter(resourceMatches(filter)).sort(byCode), limit, offset).map(copy);
    },

    async countBookingResources(filter = {}) {
      return data.bookingResources.filter(resourceMatches(filter)).length;
    },

    async saveBookingResource(r, { expectedVersion = 0 } = {}) {
      const i = r.id ? data.bookingResources.findIndex((x) => x.id === r.id) : -1;
      const cur = i >= 0 ? data.bookingResources[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = resourceRow(r, cur);
      if (data.bookingResources.some((x) => x.id !== row.id && x.unitId === row.unitId && low(x.code) === low(row.code))) throw new ConflictError('code');
      if (cur) data.bookingResources[i] = row;
      else data.bookingResources.push(row);
      await persist();
      return copy(row);
    },

    async createBooking(booking, slotKeys, { maxActive = 0, now = nowIso(), resourceVersion = null } = {}) {
      const row = bookingRow({ ...booking, status: booking.status || 'pending' });
      if (resourceVersion !== null) {
        const r = data.bookingResources.find((x) => x.id === row.resourceId);
        if (!r || !r.active || r.version !== resourceVersion) throw new ConflictError('resource');
      }
      const keys = [...new Set(slotKeys)].sort();
      if (maxActive > 0) {
        const at = ms(now);
        const active = data.bookings.filter((b) => b.userId === row.userId && (b.status === 'checked_out' || ((b.status === 'pending' || b.status === 'approved') && ms(b.endsAt) > at))).length;
        if (active >= maxActive) throw new ConflictError('too_many');
      }
      const mine = slotsOf(row.resourceId);
      if (!keys.length || keys.some((k) => mine.has(k))) throw new ConflictError('slot_taken');
      for (const k of keys) {
        mine.set(k, row.id);
        data.bookingSlots.push({ resourceId: row.resourceId, slot: k, bookingId: row.id });
      }
      data.bookings.push(row);
      byId.set(row.id, row);
      await persist();
      return copy(row);
    },

    async setBookingStatus({ id, expectedVersion, status, patch = {}, releaseAfter = null }) {
      const cur = byId.get(id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const next = { ...cur };
      for (const k of BOOKING_FIELDS) if (patch[k] !== undefined && !['resourceId', 'userId', 'kind', 'unitId'].includes(k)) next[k] = JSON.parse(JSON.stringify(patch[k]));
      next.status = status || cur.status;
      next.version = cur.version + 1;
      if (next.status === 'returned' && releaseAfter) release(cur, releaseAfter);
      else if (!HOLDING.has(next.status)) release(cur);
      Object.assign(cur, next);
      await persist();
      return copy(cur);
    },

    async getBooking(id) {
      const b = byId.get(id);
      return b ? copy(b) : null;
    },

    async listBookings({ limit = 200, offset = 0, order = 'asc', ...filter } = {}) {
      const list = data.bookings.filter(bookingMatches(filter)).sort(byStart);
      if (order === 'desc') list.reverse();
      return page(list, limit, offset).map(copy);
    },

    async countBookings(filter = {}) {
      return data.bookings.filter(bookingMatches(filter)).length;
    },

    async busySlots({ resourceId, from, to }) {
      const mine = slotsOf(resourceId);
      const end = nextDay(to);
      const out = [];
      for (const [slot, id] of mine) {
        if (slot < from || slot >= end) continue;
        const b = byId.get(id);
        if (b && HOLDING.has(b.status)) out.push({ slot, status: b.status });
      }
      return out.sort((a, b) => a.slot.localeCompare(b.slot));
    },

    async dueBookings({ status, kind, startsBefore, endsBefore, endsAfter, limit = 500 } = {}) {
      return page(data.bookings.filter(bookingMatches({ status, kind, startsBefore, endsBefore, endsAfter })).sort(byStart), limit, 0).map(copy);
    },

    async roomMeetings({ termIds, campusId = '', building = '', room = '', rooms = null }) {
      const terms = new Set(termIds || []);
      const wanted = Array.isArray(rooms) ? rooms : [{ campusId, building, room }];
      const sections = data.academics && Array.isArray(data.academics.sections) ? data.academics.sections : [];
      const out = [];
      for (const s of sections) {
        if (!terms.has(s.termId)) continue;
        for (const m of s.schedule || []) {
          if (!m || !low(m.room)) continue;
          const hit = wanted.find((x) => low(x.room) && keyMatches(m, x));
          if (!hit) continue;
          out.push({ sectionId: s.id, courseCode: s.courseCode, section: s.section, termId: s.termId, day: Number(m.day), start: m.start, end: m.end, room: m.room, building: m.building || '', campusId: m.campusId || '' });
          if (out.length >= MEETING_LIMIT * wanted.length) return out;
        }
      }
      return out;
    },
  };
};
