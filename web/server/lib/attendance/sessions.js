'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const { addDays } = require('../exams/common');
const R = require('./rules');
const Q = require('./qr');

const MINUTE = 60000;
const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

module.exports = function sessions(svc) {
  const { db } = svc;

  svc.unmarked = async (s, section) => {
    if (!section) return [];
    const marked = new Set((await db.listAttendanceMarks({ sessionId: s.id, limit: 5000 })).map((m) => m.userId));
    const leaves = await svc.leaves(section);
    return (await svc.roster(section.id)).filter((e) => !marked.has(e.userId)).map((e) => {
      const covered = (leaves.get(e.userId) || []).some((l) => l.from <= s.date && s.date <= l.to);
      return { userId: e.userId, status: covered ? 'excused' : 'absent', source: covered ? 'leave' : 'system' };
    });
  };

  svc.closeOne = async (s, by) => {
    let cur = s;
    for (let i = 0; i < 4; i += 1) {
      if (!cur || cur.status !== 'open') return cur;
      const section = await db.getSection(cur.sectionId);
      const missing = await svc.unmarked(cur, section);
      try {
        const closed = await db.closeAttendanceSession({ sessionId: cur.id, expectedVersion: cur.version, missing, at: svc.nowIso(), by });
        if (section) await svc.recompute(section);
        return closed;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        cur = await db.getAttendanceSession(cur.id);
      }
    }
    throw svc.fail(409, 'session_changed');
  };

  svc.closeDue = async () => {
    if (!svc.on()) return { skipped: 'off' };
    let closed = 0;
    for (const s of await db.listAttendanceSessions({ status: 'open', endsBefore: svc.nowIso(), limit: 500 })) {
      try {
        await svc.closeOne(s, 'system');
        closed += 1;
      } catch (err) {
        svc.log.warn(`[attendance] could not close a session: ${err.message}`);
      }
    }
    return { closed };
  };

  svc.open = async (user, sectionId, body) => {
    const section = await svc.teaching(user, sectionId);
    if (!plain(body)) throw svc.invalid({ body: 'invalid' });
    const cfg = svc.config();
    const fields = {};
    for (const k of Object.keys(body)) if (!['mode', 'date', 'minutes', 'lateAfterMinutes'].includes(k)) fields[k] = 'unknown_setting';
    if (!R.MODES.includes(body.mode)) fields.mode = 'invalid';
    const minutes = body.minutes === undefined || body.minutes === null ? cfg.defaultMinutes : body.minutes;
    if (!intIn(minutes, 1, R.MAX_MINUTES)) fields.minutes = 'invalid';
    const late = body.lateAfterMinutes === undefined || body.lateAfterMinutes === null ? cfg.lateAfterMinutes : body.lateAfterMinutes;
    if (!intIn(late, 0, R.MAX_MINUTES)) fields.lateAfterMinutes = 'invalid';
    const given = (k) => body[k] !== undefined && body[k] !== null;
    const asked = given('lateAfterMinutes') || (given('minutes') && cfg.lateAfterMinutes < cfg.defaultMinutes);
    if (body.mode === 'qr' && asked && !fields.minutes && !fields.lateAfterMinutes && late >= minutes) fields.lateAfterMinutes = 'not_before_close';
    if (body.date !== undefined && body.date !== null && !AR.validDate(body.date)) fields.date = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const today = svc.today();
    const date = body.date || today;
    const term = await svc.termById(section.termId);
    const inTerm = term && term.status !== 'closed' && term.status !== 'planning' && (!term.startsOn || date >= term.startsOn) && (!term.endsOn || date <= term.endsOn);
    const allowed = body.mode === 'qr' ? date === today : date <= today && date >= addDays(today, -cfg.correctionDays);
    if (!inTerm || !allowed) throw svc.fail(409, 'date_not_allowed');
    for (const old of await db.listAttendanceSessions({ sectionId: section.id, status: 'open', limit: 5 })) {
      if (Date.parse(old.endsAt) < svc.clock()) await svc.closeOne(old, 'system');
    }
    const now = svc.clock();
    const row = {
      id: `ats_${crypto.randomUUID()}`, sectionId: section.id, termId: section.termId, unitId: section.unitId || null, date, mode: body.mode,
      startsAt: new Date(now).toISOString(), lateAfter: new Date(now + Math.min(late, minutes) * MINUTE).toISOString(), endsAt: new Date(now + minutes * MINUTE).toISOString(),
      status: 'open', secret: Q.newSecret(), openedBy: user.id, closedAt: null, closedBy: null, counts: { present: 0, late: 0, absent: 0, excused: 0 },
    };
    try {
      return { session: svc.pub(await db.saveAttendanceSession(row, { expectedVersion: 0 })) };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'session_open') throw svc.fail(409, 'session_open');
      throw err;
    }
  };

  svc.extend = async (user, id, body) => {
    const { session: s } = await svc.sessionFor(user, id);
    if (s.status !== 'open') throw svc.fail(409, 'session_closed');
    const minutes = plain(body) ? body.minutes : undefined;
    if (!intIn(minutes, 1, R.MAX_MINUTES)) throw svc.invalid({ minutes: 'invalid' });
    const endsAt = Date.parse(s.endsAt) + minutes * MINUTE;
    if (endsAt - Date.parse(s.startsAt) > R.MAX_MINUTES * MINUTE) throw svc.invalid({ minutes: 'too_long' });
    try {
      return { session: svc.pub(await db.saveAttendanceSession({ ...s, endsAt: new Date(endsAt).toISOString() }, { expectedVersion: s.version })) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'session_changed');
      throw err;
    }
  };

  svc.close = async (user, id) => {
    const { session: s } = await svc.sessionFor(user, id);
    if (s.status !== 'open') throw svc.fail(409, 'session_closed');
    const closed = await svc.closeOne(s, user.id);
    if (!closed || closed.status !== 'closed') throw svc.fail(409, 'session_closed');
    return { session: svc.pub(closed) };
  };

  svc.cancel = async (user, id) => {
    const { session: s } = await svc.sessionFor(user, id);
    if (s.status === 'cancelled') throw svc.fail(409, 'session_closed');
    if (s.status === 'closed' && svc.clock() > Date.parse(s.closedAt) + R.CANCEL_MINUTES * MINUTE) throw svc.fail(409, 'cancel_too_late');
    let saved;
    try {
      saved = await db.saveAttendanceSession({ ...s, status: 'cancelled', closedAt: s.closedAt || svc.nowIso(), closedBy: s.closedBy || user.id }, { expectedVersion: s.version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'session_changed');
      throw err;
    }
    svc.audit({ action: 'attendance_session_cancelled', name: `${s.sectionId} ${s.id}` }, user);
    return { session: svc.pub(saved) };
  };

  svc.code = async (user, id) => {
    const { session: s } = await svc.sessionFor(user, id);
    if (s.status !== 'open') throw svc.fail(409, 'session_closed');
    if (s.mode !== 'qr') throw svc.fail(409, 'not_open');
    const now = svc.clock();
    const c = Q.current(s.secret, s.id, now);
    return { url: `/attend?s=${encodeURIComponent(s.id)}&t=${encodeURIComponent(c.token)}`, token: c.token, code: c.code, step: c.step, expiresAt: c.expiresAt, now: new Date(now).toISOString(), counts: s.counts };
  };

  const live = (s, now) => s && s.status === 'open' && s.mode === 'qr' && now >= Date.parse(s.startsAt) && now <= Date.parse(s.endsAt);
  const deviceHash = (sessionId, device) => crypto.createHash('sha256').update(`${sessionId}|${device}`).digest('hex');

  svc.checkIn = async (user, body, device) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (!plain(body)) throw svc.invalid({ body: 'invalid' });
    const now = svc.clock();
    let session = null;
    if (body.code !== undefined) {
      if (typeof body.code !== 'string' || body.code.length > 12) throw svc.invalid({ code: 'invalid' });
      const termId = await svc.academics.currentTermId();
      const mine = termId ? (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status)).slice(0, 12) : [];
      if (!mine.length) throw svc.fail(404, 'not_found');
      const open = (await db.listAttendanceSessions({ sectionIds: mine.map((e) => e.sectionId), status: 'open', limit: 12 })).filter((s) => live(s, now));
      if (!open.length) throw svc.fail(409, 'not_open');
      for (const s of open) if (Q.validCode(s.secret, s.id, body.code.trim(), now) && !session) session = s;
      if (!session) throw svc.fail(409, 'code_expired');
    } else {
      session = await svc.sessionOf(body.sessionId);
      if (!session || !(await svc.rights.enrolment(user.id, session.sectionId))) throw svc.fail(404, 'not_found');
      if (!live(session, now)) throw svc.fail(409, 'not_open');
      if (!Q.validToken(session.secret, session.id, body.token, now)) throw svc.fail(409, 'code_expired');
    }
    if (!(await svc.rights.enrolment(user.id, session.sectionId))) throw svc.fail(404, 'not_found');
    const out = await db.checkIn({ sessionId: session.id, sectionId: session.sectionId, userId: user.id, status: R.statusAt(now, session.lateAfter), at: new Date(now).toISOString(), deviceHash: deviceHash(session.id, device) });
    if (!out.ok && out.reason === 'device_used') throw svc.fail(409, 'device_used');
    if (!out.ok && out.reason !== 'already') throw svc.fail(409, 'not_open');
    const section = await db.getSection(session.sectionId);
    return { status: out.mark.status, courseCode: section ? section.courseCode : '', section: section ? section.section : '', date: session.date };
  };
};
