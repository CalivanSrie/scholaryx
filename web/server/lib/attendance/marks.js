'use strict';

const R = require('./rules');
const { addDays } = require('../exams/common');
const { dutiesOutside, unitNameOf } = require('../academics/outside');

const MAX_ITEMS = 200;
const USER_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

module.exports = function marks(svc) {
  const { db } = svc;
  const byStudentId = (users) => (a, b) => String((users.get(a.userId) || {}).studentId || '').localeCompare(String((users.get(b.userId) || {}).studentId || '')) || a.userId.localeCompare(b.userId);

  svc.saveMarks = async (user, id, body) => {
    const { session: s, section } = await svc.sessionFor(user, id);
    if (s.status === 'cancelled') throw svc.fail(409, 'session_closed');
    const items = plain(body) ? body.items : null;
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) throw svc.invalid({ items: 'invalid' });
    const closed = s.status === 'closed';
    const seen = new Set();
    const list = items.map((it, i) => {
      if (!plain(it) || typeof it.userId !== 'string' || !USER_ID.test(it.userId) || seen.has(it.userId) || !R.MARKS.includes(it.status)
        || !Number.isInteger(it.version) || it.version < 0 || (it.reason !== undefined && typeof it.reason !== 'string')) throw svc.invalid({ [`items.${i}`]: 'invalid' });
      seen.add(it.userId);
      return { userId: it.userId, status: it.status, version: it.version, reason: svc.text(it.reason || '', 300) };
    });
    if (closed && list.some((it) => !it.reason)) throw svc.fail(400, 'reason_required');
    if (closed && !(await svc.correctable(s))) throw svc.fail(409, 'correction_closed');
    const current = new Map((await db.listAttendanceMarks({ sessionId: s.id, limit: 5000 })).map((m) => [m.userId, m]));
    const enrolled = new Set((await svc.roster(section.id)).map((e) => e.userId));
    const results = new Map();
    const writes = [];
    const changes = [];
    const at = svc.nowIso();
    for (const it of list) {
      const cur = current.get(it.userId) || null;
      if (!cur && !enrolled.has(it.userId)) {
        results.set(it.userId, { userId: it.userId, ok: false, error: 'not_enrolled' });
        continue;
      }
      if (cur && cur.version === it.version && cur.status === it.status) {
        results.set(it.userId, { userId: it.userId, ok: true, version: cur.version });
        continue;
      }
      writes.push({ mark: { userId: it.userId, status: it.status, source: 'teacher', at }, expectedVersion: it.version });
      if (closed) changes.push({ userId: it.userId, from: cur ? cur.status : null, to: it.status, reason: it.reason, by: user.id, at });
    }
    if (writes.length) {
      let saved;
      try {
        saved = await db.saveAttendanceMarks(s.id, { items: writes, changes, expectedStatus: s.status });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'session_changed');
        throw err;
      }
      for (const r of saved) results.set(r.userId, r);
    }
    const written = writes.filter((w) => (results.get(w.mark.userId) || {}).ok).length;
    if (closed && written) {
      await svc.recompute(section);
      svc.audit({ action: 'attendance_marks_corrected', name: `${section.id} ${written}` }, user);
    }
    return { results: list.map((it) => results.get(it.userId)) };
  };

  svc.setPlan = async (user, sectionId, body) => {
    const section = await svc.teaching(user, sectionId);
    const v = plain(body) ? body.plannedSessions : undefined;
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 200)) throw svc.invalid({ plannedSessions: 'invalid' });
    await db.saveAttendancePlan({ sectionId: section.id, plannedSessions: v, updatedBy: user.id, updatedAt: svc.nowIso() });
    await svc.recompute(section);
    return { plan: { plannedSessions: await svc.plannedFor(section), default: v === null } };
  };

  const changedOf = async (filter) => {
    const out = new Map();
    for (const c of await db.listAttendanceChanges({ ...filter, limit: 5000 })) if (!out.has(c.sessionId)) out.set(c.sessionId, c.at);
    return out;
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const terms = (await db.listTerms()).map((t) => ({ id: t.id, name: t.name, status: t.status }));
    const cfg = svc.config();
    const rules = { warnPercent: cfg.warnPercent, limitPercent: cfg.limitPercent, latesPerAbsence: cfg.latesPerAbsence };
    if (!termId) return { termId: '', terms, sections: [], rules };
    const mine = (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status)).slice(0, 30);
    const ids = mine.map((e) => e.sectionId);
    if (!ids.length) return { termId, terms, sections: [], rules };
    const plans = new Map((await db.listAttendancePlans(ids)).map((p) => [p.sectionId, p]));
    const totals = new Map((await db.attendanceTotals({ userId: user.id, termId })).map((t) => [t.sectionId, t]));
    const sessions = new Map((await db.listAttendanceSessions({ sectionIds: ids, status: ['closed', 'open'], limit: 2000 })).map((s) => [s.id, s]));
    const own = (await db.listAttendanceMarks({ userId: user.id, limit: 5000 })).filter((m) => sessions.has(m.sessionId));
    const changed = await changedOf({ userId: user.id });
    const sections = [];
    for (const sectionId of ids) {
      const section = await db.getSection(sectionId);
      if (!section) continue;
      const planned = R.plannedOf(plans.get(sectionId), section, cfg);
      const marks = own.filter((m) => m.sectionId === sectionId).map((m) => ({ date: sessions.get(m.sessionId).date, status: m.status, changed: changed.has(m.sessionId) ? svc.dayOf(changed.get(m.sessionId)) : null }))
        .sort((a, b) => a.date.localeCompare(b.date));
      sections.push({ sectionId, courseCode: section.courseCode, courseName: await svc.courseName(section.courseCode), section: section.section, planned, ...R.share(totals.get(sectionId), planned, cfg), marks });
    }
    return { termId, terms, sections, rules };
  };

  svc.sections = async (user, query) => {
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    if (!termId || !svc.rights.active(user)) return { termId: termId || '', items: [] };
    const mine = [];
    const outside = [];
    const names = new Map();
    const nameOf = async (code) => {
      if (!names.has(code)) names.set(code, await svc.courseName(code));
      return names.get(code);
    };
    for (const s of await db.listSections({ teacherId: user.id, termId, limit: 200 })) {
      if (await svc.rights.teaches(user, s)) mine.push(s);
      else if (dutiesOutside(svc, user, s).includes('attendance')) outside.push({ sectionId: s.id, courseCode: s.courseCode, courseName: await nameOf(s.courseCode), section: s.section, unit: unitNameOf(svc.access, s) });
    }
    const told = outside.length ? { outside } : {};
    if (!mine.length) return { termId, items: [], ...told };
    const cfg = svc.config();
    const ids = mine.map((s) => s.id);
    const plans = new Map((await db.listAttendancePlans(ids)).map((p) => [p.sectionId, p]));
    const totals = await db.attendanceTotals({ sectionIds: ids, termId });
    const items = [];
    const openBySection = new Map((await db.listAttendanceSessions({ sectionIds: ids, status: 'open', limit: ids.length })).map((o) => [o.sectionId, o]));
    for (const s of mine) {
      const enrolled = new Set((await svc.roster(s.id)).map((e) => e.userId));
      const planned = R.plannedOf(plans.get(s.id), s, cfg);
      const levels = totals.filter((t) => t.sectionId === s.id && enrolled.has(t.userId)).map((t) => R.share(t, planned, cfg).level);
      const open = openBySection.get(s.id) || null;
      items.push({
        sectionId: s.id, courseCode: s.courseCode, courseName: await nameOf(s.courseCode), section: s.section, students: enrolled.size,
        held: await db.countAttendanceSessions({ sectionId: s.id, status: 'closed' }), openSessionId: open ? open.id : null,
        warn: levels.filter((l) => l === 'warn').length, limit: levels.filter((l) => l === 'limit').length,
      });
    }
    return { termId, items, ...told };
  };

  svc.sectionView = async (user, sectionId, query) => {
    const { section, readOnly } = await svc.viewing(user, sectionId);
    const cfg = svc.config();
    const { limit, offset } = svc.pageOf(query);
    const plan = await db.getAttendancePlan(section.id);
    const planned = R.plannedOf(plan, section, cfg);
    const roster = await svc.roster(section.id);
    const users = await svc.namesOf(roster.map((e) => e.userId));
    const pageRows = roster.filter((e) => e.userId !== user.id).sort(byStudentId(users)).slice(offset, offset + limit);
    const totals = new Map((await db.attendanceTotals({ sectionId: section.id })).map((t) => [t.userId, t]));
    const leaves = await svc.leaves(section);
    const sessions = await db.listAttendanceSessions({ sectionId: section.id, limit: 200 });
    return {
      section: { id: section.id, termId: section.termId, courseCode: section.courseCode, courseName: await svc.courseName(section.courseCode), section: section.section },
      readOnly,
      plan: { plannedSessions: planned, default: !plan },
      defaults: { minutes: cfg.defaultMinutes, lateAfterMinutes: cfg.lateAfterMinutes },
      sessions: sessions.map((s) => ({ id: s.id, date: s.date, mode: s.mode, status: s.status, startsAt: s.startsAt, endsAt: s.endsAt, counts: s.counts, version: s.version })),
      students: pageRows.map((e) => {
        const u = users.get(e.userId) || {};
        return { userId: e.userId, studentId: u.studentId || '', name: u.name || '', enrollment: e.status, ...R.share(totals.get(e.userId), planned, cfg), leaveDates: (leaves.get(e.userId) || []).map((l) => `${l.from}/${l.to}`) };
      }),
      total: roster.filter((e) => e.userId !== user.id).length,
    };
  };

  svc.sessionView = async (user, id, query) => {
    const { session: s, section, readOnly } = await svc.sessionFor(user, id, { write: false });
    const { limit, offset } = svc.pageOf(query);
    const current = new Map((await db.listAttendanceMarks({ sessionId: s.id, limit: 5000 })).map((m) => [m.userId, m]));
    const roster = await svc.roster(section.id);
    const ids = [...new Set([...roster.map((e) => e.userId), ...current.keys()])].filter((uid) => uid !== user.id);
    const users = await svc.namesOf(ids);
    const changed = new Set((await db.listAttendanceChanges({ sessionId: s.id, limit: 5000 })).map((c) => c.userId));
    const rows = ids.map((userId) => ({ userId })).sort(byStudentId(users)).slice(offset, offset + limit);
    const pending = s.status === 'open' && !readOnly ? await svc.unmarked(s, section) : [];
    const onLeave = new Set(pending.filter((m) => m.status === 'excused').map((m) => m.userId));
    const correctable = s.status === 'open' || (s.status === 'closed' && !readOnly && await svc.correctable(s));
    const { correctionDays } = svc.config();
    return {
      session: { ...svc.pub(s), enteredLater: s.date !== svc.dayOf(s.startsAt) },
      section: { id: section.id, courseCode: section.courseCode, section: section.section },
      readOnly,
      correctable,
      cancellable: !readOnly && (s.status === 'open' || (s.status === 'closed' && svc.clock() <= Date.parse(s.closedAt) + R.CANCEL_MINUTES * 60000)),
      locked: s.status === 'closed' && !readOnly && !correctable ? (svc.today() > addDays(s.date, correctionDays) ? 'late' : 'sheet') : null,
      correctionDays,
      closing: { absent: pending.length - onLeave.size, excused: onLeave.size },
      marks: rows.map(({ userId }) => {
        const m = current.get(userId);
        const u = users.get(userId) || {};
        return { userId, studentId: u.studentId || '', name: u.name || '', status: m ? m.status : null, source: m ? m.source : null, at: m ? m.at : null, changed: changed.has(userId), onLeave: onLeave.has(userId), version: m ? m.version : 0 };
      }),
      total: ids.length,
    };
  };

  svc.changes = async (user, id, query) => {
    const { session: s } = await svc.sessionFor(user, id, { write: false });
    const { limit, offset } = svc.pageOf(query);
    const list = await db.listAttendanceChanges({ sessionId: s.id, excludeUserId: user.id, limit, offset });
    const users = await svc.namesOf([...list.map((c) => c.by), ...list.map((c) => c.userId)]);
    return {
      items: list.map((c) => ({ userId: c.userId, studentId: (users.get(c.userId) || {}).studentId || '', from: c.from, to: c.to, reason: c.reason, by: { name: (users.get(c.by) || {}).name || '' }, at: c.at })),
      total: await db.countAttendanceChanges({ sessionId: s.id, excludeUserId: user.id }),
    };
  };

  svc.office = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['attendance.manage'], svc.get(query, 'unitId'));
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const level = svc.get(query, 'level') || 'warn';
    if (!['warn', 'limit'].includes(level)) throw svc.invalid({ level: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(termId ? { termId } : {}), ...(unitIds ? { unitIds } : {}) };
    const rows = (await db.listAttendanceWarnings({ ...filter, level, limit, offset })).filter((r) => r.userId !== user.id);
    const sectionIds = [...new Set(rows.map((r) => r.sectionId))];
    const sections = new Map((sectionIds.length ? await db.listSections({ ids: sectionIds, limit: sectionIds.length }) : []).map((s) => [s.id, s]));
    const cfg = svc.config();
    const plans = new Map((sectionIds.length ? await db.listAttendancePlans(sectionIds) : []).map((p) => [p.sectionId, p]));
    const totals = new Map((sectionIds.length ? await db.attendanceTotals({ sectionIds, userIds: [...new Set(rows.map((r) => r.userId))], ...(termId ? { termId } : {}) }) : []).map((t) => [`${t.sectionId}\n${t.userId}`, t]));
    const users = await svc.namesOf(rows.map((r) => r.userId));
    return {
      termId: termId || '',
      items: rows.map((r) => {
        const section = sections.get(r.sectionId) || {};
        const planned = section.id ? R.plannedOf(plans.get(r.sectionId), section, cfg) : r.planned;
        const now = R.share(totals.get(`${r.sectionId}\n${r.userId}`), planned, cfg);
        const u = users.get(r.userId) || {};
        return { userId: r.userId, studentId: u.studentId || '', name: u.name || '', sectionId: r.sectionId, courseCode: section.courseCode || '', section: section.section || '', absences: now.absences, planned, percent: now.percent, level: now.level, reached: r.level, at: r.at };
      }),
      total: await db.countAttendanceWarnings({ ...filter, level }),
      counts: { warn: await db.countAttendanceWarnings({ ...filter, level: 'warn' }), limit: await db.countAttendanceWarnings({ ...filter, level: 'limit' }) },
    };
  };
};
