'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { createLive } = require('../exams/live');
const { startWithRecord, recordAtStart } = require('../workflow/start-with');

const TYPE = 'bookings.request';
const int = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v) : NaN);

module.exports = function bookings(svc) {
  const { db, access } = svc;
  const live = createLive({ db, access });

  svc.cutoffOf = (b) => (b.kind === 'equipment' && b.fromDate ? R.instantOf(R.addDays(b.fromDate, 1), '00:00', svc.timezone()) : b.startsAt);
  svc.bookingOf = async (id) => (typeof id === 'string' && R.BOOKING_ID.test(id) ? db.getBooking(id) : null);
  svc.pubBooking = (b) => ({
    id: b.id, resourceId: b.resourceId, kind: b.kind, date: b.date, start: b.start, end: b.end, fromDate: b.fromDate, toDate: b.toDate, startsAt: b.startsAt, endsAt: b.endsAt,
    purpose: b.purpose, attendees: b.attendees, status: b.status, note: b.note, cancelledBy: b.cancelledBy, caseId: b.caseId, version: b.version, createdAt: b.createdAt,
    decidedAt: b.decidedAt, cancelledAt: b.cancelledAt, checkedOutAt: b.checkedOutAt, returnedAt: b.returnedAt,
    overdue: b.status === 'checked_out' && svc.clock() >= Date.parse(b.endsAt), cancelUntil: svc.cutoffOf(b),
  });
  const resourceRef = (r) => (r ? { id: r.id, code: r.code, name: r.name, kind: r.kind } : null);
  const resourcesOf = async (ids) => {
    const list = [...new Set(ids)];
    const out = new Map();
    for (let i = 0; i < list.length; i += 500) for (const r of await db.listBookingResources({ ids: list.slice(i, i + 500), limit: 500 })) out.set(r.id, r);
    return out;
  };
  svc.resourcesOf = resourcesOf;
  const versionOf = (body) => (body && Number.isInteger(body.version) ? body.version : -1);
  const setStatus = async (b, status, patch = {}, extra = {}) => {
    try {
      return await db.setBookingStatus({ id: b.id, expectedVersion: b.version, status, patch, ...extra });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'booking_changed');
      throw err;
    }
  };
  const cancelCase = async (caseId, byId, { inactiveSubject = false } = {}) => {
    const e = svc.flow();
    if (!e || !caseId || typeof db.getCase !== 'function') return;
    try {
      const c = await db.getCase(caseId);
      if (c && c.status === 'pending') await e.cancel(caseId, byId, { authorised: true, inactiveSubject });
    } catch (err) {
      svc.log.warn(`[bookings] could not cancel the approval case ${caseId}: ${err.message}`);
    }
  };
  const closing = new Map();
  const closeCase = async (b, byId, status, patch, opts = {}) => {
    const e = svc.flow();
    if (!e || !b.caseId || typeof db.getCase !== 'function') return { saved: null };
    const mine = { status, patch, saved: null };
    const before = await db.getCase(b.caseId);
    if (before && before.status === 'pending') {
      if (closing.has(b.caseId)) return null;
      closing.set(b.caseId, mine);
      try {
        await e.cancel(b.caseId, byId, { authorised: true, ...opts });
      } catch (err) {
        if (err.code !== 'case_closed') svc.log.warn(`[bookings] could not cancel the approval case ${b.caseId}: ${err.message}`);
      } finally {
        closing.delete(b.caseId);
      }
    }
    const c = await db.getCase(b.caseId);
    if (!c || ['pending', 'cancelled'].includes(c.status)) return mine;
    await svc.onDecided(c);
    return null;
  };

  function readRoom(body, r, fields) {
    const date = typeof body.date === 'string' ? body.date : '';
    const start = typeof body.start === 'string' ? body.start : '';
    const end = typeof body.end === 'string' ? body.end : '';
    if (!R.validDate(date)) fields.date = 'invalid';
    if (!R.TIME.test(start)) fields.start = 'invalid';
    if (!R.TIME.test(end)) fields.end = 'invalid';
    let attendees = null;
    if (body.attendees !== undefined && body.attendees !== null && body.attendees !== '') {
      attendees = int(body.attendees);
      if (!Number.isInteger(attendees) || attendees < 1 || attendees > 2000) fields.attendees = 'invalid';
      else if (r.capacity && attendees > r.capacity) fields.attendees = 'over_capacity';
    }
    return { date, start, end, attendees };
  }

  async function checkRoom(r, x) {
    const rules = { ...R.RULE_DEFAULTS, ...(r.rules || {}) };
    if (!R.onGrid(x.start) || !R.onGrid(x.end)) throw svc.fail(400, 'off_grid');
    const length = R.minutes(x.end) - R.minutes(x.start);
    if (length <= 0) throw svc.invalid({ end: 'before_start' });
    if (length > rules.maxMinutes) throw svc.fail(400, 'too_long');
    if (length < rules.minMinutes) throw svc.invalid({ end: 'too_short' });
    const today = svc.today();
    if (x.date < today) throw svc.fail(409, 'too_soon');
    if (x.date > R.addDays(today, rules.leadDays)) throw svc.fail(409, 'too_far');
    if (!rules.days.includes(R.weekday(x.date)) || R.minutes(x.start) < R.minutes(rules.opensAt) || R.minutes(x.end) > R.minutes(rules.closesAt)) throw svc.fail(409, 'outside_hours');
    const startsAt = R.instantOf(x.date, x.start, svc.timezone());
    const endsAt = R.instantOf(x.date, x.end, svc.timezone());
    if (Date.parse(startsAt) < svc.clock() + rules.noticeHours * 3600e3) throw svc.fail(409, 'too_soon');
    const clash = await svc.clashOf(r, x);
    if (clash) throw svc.fail(409, clash.kind === 'exam' ? 'exam_clash' : 'class_clash', { courseCode: clash.courseCode, section: clash.section, start: clash.start, end: clash.end });
    return { date: x.date, start: x.start, end: x.end, attendees: x.attendees, startsAt, endsAt, slots: R.roomSlots(x.date, x.start, x.end) };
  }

  function checkEquipment(r, body) {
    const rules = { ...R.RULE_DEFAULTS, ...(r.rules || {}) };
    const fromDate = typeof body.fromDate === 'string' ? body.fromDate : '';
    const toDate = typeof body.toDate === 'string' ? body.toDate : '';
    const fields = {};
    if (!R.validDate(fromDate)) fields.fromDate = 'invalid';
    if (!R.validDate(toDate)) fields.toDate = 'invalid';
    if (!fields.fromDate && !fields.toDate && toDate < fromDate) fields.toDate = 'before_start';
    return { fields, fromDate, toDate, rules };
  }

  svc.book = async (user, body) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const r = await svc.resourceOf(given.resourceId);
    if (!r || !svc.rights.mayBook(user, r)) throw svc.fail(404, 'not_found');
    const fields = {};
    const purpose = svc.text(given.purpose, 300);
    if (!purpose) fields.purpose = 'required';
    let when;
    if (r.kind === 'room') {
      const x = readRoom(given, r, fields);
      if (Object.keys(fields).length) throw svc.invalid(fields);
      when = await checkRoom(r, x);
    } else {
      const x = checkEquipment(r, given);
      Object.assign(fields, x.fields);
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const days = R.daysBetween(x.fromDate, x.toDate) + 1;
      if (days > Math.min(x.rules.maxDays, svc.config().maxLoanDays)) throw svc.fail(400, 'too_long');
      const today = svc.today();
      if (x.fromDate < today) throw svc.fail(409, 'too_soon');
      if (x.fromDate > R.addDays(today, x.rules.leadDays)) throw svc.fail(409, 'too_far');
      if (!x.rules.days.includes(R.weekday(x.fromDate)) || !x.rules.days.includes(R.weekday(x.toDate))) throw svc.fail(409, 'outside_hours');
      const startsAt = R.instantOf(x.fromDate, '00:00', svc.timezone());
      if (x.rules.noticeHours > 0 && Date.parse(startsAt) < svc.clock() + x.rules.noticeHours * 3600e3) throw svc.fail(409, 'too_soon');
      when = { fromDate: x.fromDate, toDate: x.toDate, attendees: null, startsAt, endsAt: R.instantOf(R.addDays(x.toDate, 1), '00:00', svc.timezone()), slots: R.daySlots(x.fromDate, x.toDate) };
    }
    const e = r.requiresApproval ? svc.requireEngine() : null;
    const now = svc.nowIso();
    const { slots, ...span } = when;
    const row = {
      id: `bk_${crypto.randomUUID()}`, resourceId: r.id, unitId: r.unitId, userId: user.id, kind: r.kind, date: null, start: null, end: null, fromDate: null, toDate: null, ...span,
      purpose, status: e ? 'pending' : 'approved', caseId: e ? `wf_${crypto.randomBytes(12).toString('base64url')}` : null, note: '', cancelledBy: null, createdAt: now, decidedAt: e ? null : now,
    };
    const step = ['createBooking', row, slots, { maxActive: svc.config().maxActivePerUser, now, resourceVersion: r.version }];
    const what = r.kind === 'room' ? `${row.date} ${row.start}-${row.end}` : `${row.fromDate} – ${row.toDate}`;
    let saved;
    try {
      saved = !e ? await db.createBooking(...step.slice(1)) : await startWithRecord({
        db, step, record: { ...row, version: 1 }, log: svc.log,
        start: (save) => e.start({
          id: row.caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: r.unitId,
          title: { en: `Booking ${r.code} ${what}`, th: `การจอง ${r.code} ${what}` },
          payload: { bookingId: row.id, resourceId: r.id, version: 1, code: r.code, when: what }, context: { managers: [...(r.managerIds || [])] }, save: save && save.create,
        }),
        undo: (made) => db.setBookingStatus({ id: made.id, expectedVersion: made.version, status: 'cancelled', patch: { cancelledBy: 'system', cancelledAt: svc.nowIso() } }).catch(() => {}),
      });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'resource') throw svc.fail(409, 'resource_changed');
      if (svc.conflict(err) && err.field === 'too_many') throw svc.fail(409, 'too_many');
      if (svc.conflict(err)) throw svc.fail(409, 'slot_taken');
      throw err;
    }
    if (e) {
      const now = await db.getBooking(saved.id);
      if (now && now.status !== 'pending') {
        await cancelCase(saved.caseId, user.id, { inactiveSubject: true });
        saved = now;
      }
    }
    return { booking: { ...svc.pubBooking(saved), resource: resourceRef(r) } };
  };

  svc.cancel = async (user, id, body) => {
    const b = await svc.bookingOf(id);
    const r = b ? await db.getBookingResource(b.resourceId) : null;
    if (!b || !r) throw svc.fail(404, 'not_found');
    const booker = b.userId === user.id && svc.rights.active(user);
    const manager = !booker && svc.rights.manages(user, r);
    if (!booker && !manager) throw svc.fail(404, 'not_found');
    if (versionOf(body) !== b.version || !['pending', 'approved'].includes(b.status)) throw svc.fail(409, 'booking_changed');
    if (svc.clock() >= Date.parse(booker ? svc.cutoffOf(b) : b.endsAt)) throw svc.fail(409, 'too_late');
    const note = svc.text(body && body.note, 300);
    if (manager && !note) throw svc.invalid({ note: 'required' });
    const patch = { cancelledBy: booker ? 'booker' : 'manager', cancelledAt: svc.nowIso(), ...(manager ? { note } : {}) };
    const closed = b.status === 'pending' ? await closeCase(b, user.id, 'cancelled', patch) : { saved: null };
    if (!closed) throw svc.fail(409, 'booking_changed');
    const saved = closed.saved || await setStatus(b, 'cancelled', patch);
    if (b.status === 'pending' && b.caseId) await cancelCase(b.caseId, user.id);
    if (manager) svc.audit({ action: 'booking_cancelled_by_manager', name: `${b.id} ${r.code}` }, user);
    return { booking: { ...svc.pubBooking(saved), resource: resourceRef(r) } };
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0 };
    const { limit, offset } = svc.pageOf(query);
    const which = ['upcoming', 'past', 'all'].includes(svc.get(query, 'status')) ? svc.get(query, 'status') : 'upcoming';
    const now = svc.nowIso();
    const filter = { userId: user.id, ...(which === 'upcoming' ? { from: now } : which === 'past' ? { endsBefore: now } : {}) };
    const order = which === 'upcoming' ? 'asc' : 'desc';
    const [list, total] = await Promise.all([db.listBookings({ ...filter, order, limit, offset }), db.countBookings(filter)]);
    const res = await resourcesOf(list.map((b) => b.resourceId));
    return { items: list.map((b) => ({ ...svc.pubBooking(b), resource: resourceRef(res.get(b.resourceId)) })), total };
  };

  svc.mine = async (user, id) => {
    const b = await svc.bookingOf(id);
    if (!b || b.userId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const r = await db.getBookingResource(b.resourceId);
    return { booking: { ...svc.pubBooking(b), resource: resourceRef(r) } };
  };

  svc.availability = async (user, id, query) => {
    const r = await svc.resourceOf(id);
    if (!r || !(svc.rights.mayBook(user, r) || svc.rights.manages(user, r))) throw svc.fail(404, 'not_found');
    const from = svc.get(query, 'from') || svc.today();
    const to = svc.get(query, 'to') || R.addDays(from, 6);
    if (!R.validDate(from) || !R.validDate(to) || to < from || R.daysBetween(from, to) >= R.MAX_SPAN_DAYS) throw svc.invalid({ to: 'invalid' });
    const busy = R.spans(await db.busySlots({ resourceId: r.id, from, to }), r.kind);
    const timetable = r.kind === 'room' && r.timetableRoom;
    const classes = timetable ? (await svc.meetingsFor([r], from, to)).map((m) => ({ date: m.date, day: m.day, start: m.start, end: m.end })) : [];
    const exams = [];
    if (timetable && svc.examsOn()) for (let d = from; d <= to; d = R.addDays(d, 1)) for (const x of await svc.examsAt(d, [r])) exams.push({ date: x.date, start: x.start, end: x.end });
    return { resource: svc.pubResource(r), busy, classes, exams, today: svc.today() };
  };

  svc.officeBookings = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const filter = {};
    const resourceId = svc.get(query, 'resourceId');
    if (resourceId) {
      const r = await svc.resourceOf(resourceId);
      if (!r || !svc.rights.manages(user, r)) throw svc.fail(404, 'not_found');
      filter.resourceId = r.id;
    } else {
      const unitIds = svc.unitScope(user, ['bookings.manage'], svc.get(query, 'unitId'));
      if (unitIds) filter.unitIds = unitIds;
    }
    const status = svc.get(query, 'status');
    if (status === 'overdue') Object.assign(filter, { status: 'checked_out', endsBefore: svc.nowIso() });
    else if (R.STATUSES.includes(status)) filter.status = status;
    const caseId = svc.get(query, 'case');
    if (caseId) filter.caseId = svc.idOf(caseId) || 'none';
    const from = svc.get(query, 'from');
    const to = svc.get(query, 'to');
    if (from && !R.validDate(from)) throw svc.invalid({ from: 'invalid' });
    if (to && !R.validDate(to)) throw svc.invalid({ to: 'invalid' });
    if (from) filter.from = R.instantOf(from, '00:00', svc.timezone());
    if (to) filter.to = R.instantOf(R.addDays(to, 1), '00:00', svc.timezone());
    const [list, total] = await Promise.all([db.listBookings({ ...filter, limit, offset }), db.countBookings(filter)]);
    const res = await resourcesOf(list.map((b) => b.resourceId));
    const names = await svc.namesOf(list.map((b) => b.userId));
    const marks = await svc.clashMarks(list, res);
    return {
      items: list.map((b) => {
        const u = names.get(b.userId);
        return { ...svc.pubBooking(b), resource: resourceRef(res.get(b.resourceId)), booker: u ? { id: u.id, name: u.name || '' } : { id: b.userId, name: '' }, clash: marks.get(b.id) || null };
      }),
      total,
    };
  };

  const managed = async (user, id, body) => {
    const b = await svc.bookingOf(id);
    const r = b ? await db.getBookingResource(b.resourceId) : null;
    if (!b || !r || !svc.rights.manages(user, r)) throw svc.fail(404, 'not_found');
    if (versionOf(body) !== b.version) throw svc.fail(409, 'booking_changed');
    return { b, r };
  };

  svc.checkout = async (user, id, body) => {
    const { b, r } = await managed(user, id, body);
    if (b.kind !== 'equipment' || b.status !== 'approved') throw svc.fail(409, 'booking_changed');
    if (svc.today() < b.fromDate) throw svc.fail(409, 'not_started');
    const saved = await setStatus(b, 'checked_out', { checkedOutAt: svc.nowIso() });
    return { booking: { ...svc.pubBooking(saved), resource: resourceRef(r) } };
  };

  svc.giveBack = async (user, id, body) => {
    const { b, r } = await managed(user, id, body);
    if (b.status !== 'checked_out') throw svc.fail(409, 'booking_changed');
    const saved = await setStatus(b, 'returned', { returnedAt: svc.nowIso() }, { releaseAfter: R.addDays(svc.today(), -1) });
    return { booking: { ...svc.pubBooking(saved), resource: resourceRef(r) } };
  };

  const caseBooking = async (c) => {
    const first = c ? recordAtStart(db, c.id) : null;
    if (first) return first;
    const p = (c && c.payload) || {};
    const b = await svc.bookingOf(p.bookingId);
    return b && b.caseId === c.id ? b : null;
  };

  svc.guard = async (c, { action, user }) => {
    const b = await caseBooking(c);
    if (action === 'cancel') {
      if (!b || b.status !== 'pending' || closing.has(c.id)) return;
      if (!user || b.userId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      if (svc.clock() >= Date.parse(svc.cutoffOf(b))) throw svc.fail(409, 'too_late');
      return;
    }
    if (!b || b.status !== 'pending' || b.version !== (c.payload || {}).version) throw svc.fail(409, 'booking_changed');
    if (action === 'approve' && svc.clock() >= Date.parse(svc.cutoffOf(b))) throw svc.fail(409, 'booking_changed');
    const r = await db.getBookingResource(b.resourceId);
    if (action === 'approve' && (!r || !r.active)) throw svc.fail(409, 'booking_changed');
    if (action === 'approve' && (await svc.clashOf(r, b))) throw svc.fail(409, 'booking_clash');
  };

  svc.eligible = async (c, user, step) => {
    if (!svc.rights.active(user) || user.id === c.subjectUserId || user.id === c.createdBy) return false;
    const b = await caseBooking(c);
    if (!b || b.userId === user.id) return false;
    const r = await db.getBookingResource(b.resourceId);
    if (!r || !(r.managerIds || []).includes(user.id) || !svc.rights.manages(user, r)) return false;
    const rules = Object.fromEntries((c.steps || []).map((s) => [s.stepId, { still: async () => true }]));
    return live.eligible(c, user, step, rules);
  };
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.onDecided = async (c) => {
    for (let i = 0; i < 3; i += 1) {
      const b = await caseBooking(c);
      if (!b || b.status !== 'pending') return;
      const now = svc.nowIso();
      try {
        if (c.status === 'approved') await db.setBookingStatus({ id: b.id, expectedVersion: b.version, status: 'approved', patch: { decidedAt: now } });
        else if (c.status === 'rejected' || c.status === 'returned') {
          await db.setBookingStatus({ id: b.id, expectedVersion: b.version, status: 'rejected', patch: { decidedAt: now, note: svc.text(svc.lastNote(c, c.status === 'returned' ? 'return' : 'reject'), 300) } });
        } else if (c.status === 'cancelled') {
          const by = closing.get(c.id) || { status: 'cancelled', patch: { cancelledBy: 'booker', cancelledAt: now } };
          by.saved = await db.setBookingStatus({ id: b.id, expectedVersion: b.version, status: by.status, patch: by.patch });
        }
        return;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
  };

  svc.expireDue = async () => {
    let expired = 0;
    const now = svc.nowIso();
    const due = [
      ...(await db.dueBookings({ status: 'pending', kind: 'room', startsBefore: now, limit: 500 })),
      ...(await db.dueBookings({ status: 'pending', kind: 'equipment', startsBefore: R.instantOf(R.addDays(svc.today(), -1), '00:00', svc.timezone()), limit: 500 })),
    ];
    for (const b of due) {
      const patch = { cancelledBy: 'system', cancelledAt: now };
      const closed = await closeCase(b, b.userId, 'expired', patch, { inactiveSubject: true });
      if (!closed) continue;
      try {
        if (!closed.saved) await db.setBookingStatus({ id: b.id, expectedVersion: b.version, status: 'expired', patch });
      } catch (err) {
        if (svc.conflict(err)) continue;
        throw err;
      }
      expired += 1;
      if (b.caseId) await cancelCase(b.caseId, b.userId, { inactiveSubject: true });
    }
    return { expired };
  };
};

module.exports.TYPE = TYPE;
