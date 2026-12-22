'use strict';

const R = require('./rules');

const OPEN_DAYS = 30;
const PAST_DAYS = 180;
const MAX_ITEMS = 100;
const SERIES_DAYS = 60;

module.exports = function appointments(svc) {
  const { db } = svc;
  const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const at = (ms) => new Date(ms).toISOString();

  const basic = (a) => ({ id: a.id, date: a.date, start: a.start, end: a.end, startsAt: a.startsAt, endsAt: a.endsAt, mode: a.mode, place: a.place || '', link: a.mode === 'online' ? a.link || '' : '' });
  svc.studentPub = (a) => ({ ...basic(a), status: a.status, topic: svc.openTopic(a.topic), cancelledBy: a.cancelledBy || null, version: a.version });
  svc.advisorPub = (a, names = new Map()) => ({
    ...basic(a), status: a.status, topic: svc.openTopic(a.topic), cancelledBy: a.cancelledBy || null, bookedBy: a.bookedBy || null, version: a.version,
    student: a.studentId ? { userId: a.studentId, name: (names.get(a.studentId) || {}).name || '', studentId: (names.get(a.studentId) || {}).studentId || '' } : null,
  });

  const appointmentOf = async (id) => (typeof id === 'string' && R.APPOINTMENT_ID.test(id) ? db.getAdvisorAppointment(id) : null);
  const save = async (a, patch) => {
    try {
      return await db.saveAdvisorAppointment({ ...a, ...patch }, { expectedVersion: a.version });
    } catch (err) {
      if (svc.isConflict(err)) throw svc.fail(409, 'appointment_changed');
      throw err;
    }
  };
  const checkVersion = (a, body) => {
    const version = svc.versionOf(body);
    if (!version) throw svc.invalid({ version: 'required' });
    if (version !== a.version) throw svc.fail(409, 'appointment_changed');
  };

  svc.me = async (user) => {
    svc.requireStudent(user);
    const now = svc.clock();
    let advisor = user.advisorId ? await db.findUserById(user.advisorId) : null;
    if (advisor && advisor.active === false) advisor = null;
    const confirmed = Boolean(advisor) && svc.rights.advises(advisor, user);
    const open = confirmed ? await db.listAdvisorAppointments({ advisorId: advisor.id, status: 'open', from: at(now), to: at(now + OPEN_DAYS * R.DAY), limit: 100 }) : [];
    const mine = await db.listAdvisorAppointments({ studentId: user.id, from: at(now - PAST_DAYS * R.DAY), limit: 100 });
    return {
      advisor: advisor ? { id: advisor.id, name: advisor.name || '', email: confirmed ? advisor.email || '' : '' } : null,
      confirmed,
      open: open.filter((a) => !a.studentId).map((a) => ({ id: a.id, date: a.date, start: a.start, end: a.end, mode: a.mode, place: a.place || '' })),
      appointments: mine.map((a) => ({ ...svc.studentPub(a), cancellable: confirmed && a.advisorId === advisor.id && a.status === 'booked' && Date.parse(a.startsAt) > now })),
      notes: await svc.sharedNotesOf(user),
      maxBooked: svc.config().maxBookedPerStudent,
    };
  };

  svc.book = async (user, id, body) => {
    svc.requireStudent(user);
    const a = await appointmentOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    const advisor = user.advisorId ? await db.findUserById(user.advisorId) : null;
    if (!advisor || a.advisorId !== advisor.id || !svc.rights.advises(advisor, user)) throw svc.fail(404, 'not_found');
    if (a.status !== 'open' || a.studentId) throw svc.fail(409, 'taken');
    const now = svc.clock();
    if (Date.parse(a.startsAt) <= now) throw svc.fail(409, 'too_late');
    const b = isObject(body) ? body : {};
    if (b.topic !== undefined && typeof b.topic !== 'string') throw svc.invalid({ topic: 'invalid' });
    const topic = R.plain(b.topic, 200);
    try {
      const saved = await db.bookAdvisorAppointment({ id: a.id, studentId: user.id, topic: svc.sealTopic(topic), at: at(now), maxBooked: svc.config().maxBookedPerStudent });
      return { appointment: svc.studentPub(saved) };
    } catch (err) {
      if (svc.isConflict(err, 'too_many')) throw svc.fail(409, 'too_many');
      if (svc.isConflict(err)) throw svc.fail(409, 'taken');
      throw err;
    }
  };

  svc.cancelMine = async (user, id, body) => {
    svc.requireStudent(user);
    const a = await appointmentOf(id);
    if (!a || a.studentId !== user.id) throw svc.fail(404, 'not_found');
    const advisor = user.advisorId ? await db.findUserById(user.advisorId) : null;
    if (!advisor || a.advisorId !== advisor.id || !svc.rights.advises(advisor, user)) throw svc.fail(403, 'forbidden');
    checkVersion(a, body);
    if (a.status !== 'booked') throw svc.fail(409, 'appointment_changed');
    const now = svc.clock();
    if (Date.parse(a.startsAt) <= now) throw svc.fail(409, 'too_late');
    return { appointment: svc.studentPub(await save(a, { status: 'cancelled', cancelledBy: 'student', cancelledAt: at(now) })) };
  };

  const dateQuery = (query, key, plusDay = false) => {
    const v = svc.get(query, key);
    if (!v) return '';
    if (!R.validDate(v)) throw svc.invalid({ [key]: 'invalid' });
    return R.instantOf(plusDay ? R.addDays(v, 1) : v, '00:00', svc.timezone());
  };

  svc.advisorAppointments = async (user, query) => {
    svc.requireAdvisor(user);
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    if (status && !R.STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const filter = { advisorId: user.id, ...(status ? { status } : {}), from: dateQuery(query, 'from') || undefined, to: dateQuery(query, 'to', true) || undefined };
    const [list, total] = await Promise.all([db.listAdvisorAppointments({ ...filter, limit, offset }), db.countAdvisorAppointments(filter)]);
    const names = await svc.namesOf(list.map((a) => a.studentId));
    return { items: list.map((a) => svc.advisorPub(a, names)), total };
  };

  function slotOf(v, fields, key) {
    const out = {};
    if (!R.validDate(v.date)) fields[`${key}.date`] = 'invalid';
    if (!R.validTime(v.start)) fields[`${key}.start`] = 'invalid';
    if (!R.validTime(v.end)) fields[`${key}.end`] = 'invalid';
    else if (R.validTime(v.start) && R.minutesOf(v.end) <= R.minutesOf(v.start)) fields[`${key}.end`] = 'before_start';
    if (!R.MODES.includes(v.mode)) fields[`${key}.mode`] = 'invalid';
    if (v.place !== undefined && typeof v.place !== 'string') fields[`${key}.place`] = 'invalid';
    const link = v.mode === 'online' ? R.meetingLink(v.link) : '';
    if (link === null) fields[`${key}.link`] = 'invalid';
    Object.assign(out, { date: v.date, start: v.start, end: v.end, mode: v.mode, place: R.plain(v.place, 120), link: link || '' });
    return out;
  }

  function seriesOf(s, cfg, fields) {
    const days = Array.isArray(s.days) ? [...new Set(s.days)] : [];
    if (!R.validDate(s.from)) fields['series.from'] = 'invalid';
    if (!R.validDate(s.to)) fields['series.to'] = 'invalid';
    else if (R.validDate(s.from) && (s.to < s.from || s.to > R.addDays(s.from, SERIES_DAYS))) fields['series.to'] = 'invalid';
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) fields['series.days'] = 'invalid';
    if (!R.validTime(s.start)) fields['series.start'] = 'invalid';
    const minutes = s.minutes === undefined ? cfg.slotMinutes : s.minutes;
    if (!Number.isInteger(minutes) || minutes < 10 || minutes > 120) fields['series.minutes'] = 'invalid';
    const count = s.count === undefined ? 1 : s.count;
    if (!Number.isInteger(count) || count < 1 || count > MAX_ITEMS) fields['series.count'] = 'invalid';
    if (Object.keys(fields).length) return [];
    if (R.minutesOf(s.start) + count * minutes >= 24 * 60) {
      fields['series.count'] = 'past_midnight';
      return [];
    }
    const out = [];
    for (let d = s.from; d <= s.to; d = R.addDays(d, 1)) {
      if (!days.includes(R.weekdayOf(d))) continue;
      for (let i = 0; i < count; i += 1) {
        const m = R.minutesOf(s.start) + i * minutes;
        out.push({ date: d, start: R.timeOf(m), end: R.timeOf(m + minutes), mode: s.mode, place: s.place, link: s.link });
        if (out.length > MAX_ITEMS) {
          fields.series = 'too_many';
          return [];
        }
      }
    }
    if (!out.length) fields.series = 'empty';
    return out;
  }

  svc.addTimes = async (user, body) => {
    svc.requireAdvisor(user);
    const b = isObject(body) ? body : {};
    const cfg = svc.config();
    const fields = {};
    let given = [];
    if (isObject(b.series)) given = seriesOf(b.series, cfg, fields);
    else if (Array.isArray(b.items) && b.items.length && b.items.length <= MAX_ITEMS && b.items.every(isObject)) given = b.items;
    else fields.items = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const tz = svc.timezone();
    const now = svc.clock();
    const rows = [];
    for (const [i, v] of given.entries()) {
      const slot = slotOf(v, fields, `items.${i}`);
      if (Object.keys(fields).length) continue;
      const startsAt = R.instantOf(slot.date, slot.start, tz);
      const endsAt = R.instantOf(slot.date, slot.end, tz);
      let studentId = null;
      if (v.studentId !== undefined && v.studentId !== null && v.studentId !== '') {
        studentId = (await svc.adviseeOr404(user, v.studentId)).id;
      }
      rows.push({ ...slot, startsAt, endsAt, topic: '', status: studentId ? 'booked' : 'open', studentId, bookedBy: studentId ? 'advisor' : null, bookedAt: studentId ? at(now) : null });
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (rows.some((r) => Date.parse(r.startsAt) <= now)) throw svc.fail(409, 'in_past');
    try {
      const made = await db.addAdvisorAppointments(user.id, rows);
      return { created: made.length };
    } catch (err) {
      if (svc.isConflict(err, 'overlap')) throw svc.fail(409, 'overlap');
      throw err;
    }
  };

  const ownTime = async (user, id) => {
    svc.requireAdvisor(user);
    const a = await appointmentOf(id);
    if (!a || a.advisorId !== user.id) throw svc.fail(404, 'not_found');
    return a;
  };
  const answer = async (a) => ({ appointment: svc.advisorPub(a, await svc.namesOf([a.studentId])) });

  svc.updateTime = async (user, id, body) => {
    const a = await ownTime(user, id);
    checkVersion(a, body);
    if (!['open', 'booked'].includes(a.status)) throw svc.fail(409, 'appointment_changed');
    if (Date.parse(a.endsAt) <= svc.clock()) throw svc.fail(409, 'too_late');
    const b = body;
    const fields = {};
    const mode = b.mode === undefined ? a.mode : b.mode;
    if (!R.MODES.includes(mode)) fields.mode = 'invalid';
    if (b.place !== undefined && typeof b.place !== 'string') fields.place = 'invalid';
    const link = mode === 'online' ? R.meetingLink(b.link === undefined ? a.link : b.link) : '';
    if (link === null) fields.link = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return answer(await save(a, { mode, place: b.place === undefined ? a.place : R.plain(b.place, 120), link: link || '' }));
  };

  svc.cancelTime = async (user, id, body) => {
    const a = await ownTime(user, id);
    checkVersion(a, body);
    if (!['open', 'booked'].includes(a.status)) throw svc.fail(409, 'appointment_changed');
    const now = svc.clock();
    if (Date.parse(a.endsAt) <= now) throw svc.fail(409, 'too_late');
    return answer(await save(a, { status: 'cancelled', cancelledBy: 'advisor', cancelledAt: at(now) }));
  };

  svc.markTime = async (user, id, body) => {
    const a = await ownTime(user, id);
    checkVersion(a, body);
    const status = body.status;
    if (!['held', 'missed'].includes(status)) throw svc.invalid({ status: 'invalid' });
    if (!['booked', 'held', 'missed'].includes(a.status) || !a.studentId) throw svc.fail(409, 'appointment_changed');
    if (Date.parse(a.startsAt) > svc.clock()) throw svc.fail(409, 'too_early');
    return answer(await save(a, { status }));
  };
};
