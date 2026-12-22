'use strict';

const { record } = require('./history');
const { evaluate, windowOpen } = require('./rules');

const SCAN = 5000;
const ADD = 'add';
const OPEN_TERMS = ['registration', 'teaching'];
const byQueue = (a, b) => String(a.at).localeCompare(String(b.at)) || a.userId.localeCompare(b.userId);

function createWaitlist(svc) {
  const { db } = svc;
  const R = svc.rights;

  const queueOf = async (sectionId) => (await db.listSectionEnrollments({ sectionId, status: 'waitlisted' })).sort(byQueue);

  async function openOffer(userId, sectionId, termId) {
    const list = await db.listRegRequests({ userId, termId, status: 'pending', source: 'waitlist', limit: 50 });
    return list.find((r) => r.items.some((x) => x.sectionId === sectionId)) || null;
  }

  async function leaveQueue(request, by) {
    for (const x of request.items) {
      const userId = x.userId || request.userId;
      const e = (await db.listSectionEnrollments({ sectionId: x.sectionId, userId }))[0];
      if (!e || e.status !== 'waitlisted') continue;
      await db.removeEnrollment(x.sectionId, userId);
      const section = await db.getSection(x.sectionId);
      if (section) await record(db, { userId, section, change: 'waitlist_left', fromStatus: 'waitlisted', toStatus: null, batchId: request.id, source: 'waitlist', by: by ? by.id : 'system' }, svc.log);
    }
  }

  async function closeOffer(request, status, by) {
    await db.releaseSeats({ requestId: request.id });
    const fresh = await db.getRegRequest(request.id);
    if (fresh && fresh.status === 'pending') await db.saveRegRequest({ ...fresh, status }, { expectedVersion: fresh.version });
    await leaveQueue(request, by);
  }

  async function join(user, body) {
    svc.requireStudent(user);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !['sectionId', 'join'].includes(k)) || typeof body.join !== 'boolean') throw svc.invalid({ body: 'invalid' });
    const cfg = svc.config();
    const section = await svc.sectionOr404(body.sectionId);
    return svc.serial(`waitlist:${section.id}`, async () => {
      const current = (await db.listSectionEnrollments({ sectionId: section.id, userId: user.id }))[0] || null;
      if (!body.join) {
        if (!current || current.status !== 'waitlisted') throw svc.fail(409, 'not_waitlisted');
        const offer = await openOffer(user.id, section.id, section.termId);
        if (offer && offer.caseId) await svc.requireEngine().cancel(offer.caseId, user).catch(() => {});
        else if (offer) await closeOffer(offer, 'withdrawn', user);
        if ((await db.listSectionEnrollments({ sectionId: section.id, userId: user.id }))[0]) {
          await db.removeEnrollment(section.id, user.id);
          await record(db, { userId: user.id, section, change: 'waitlist_left', fromStatus: 'waitlisted', toStatus: null, source: 'student', by: user.id }, svc.log);
        }
        return { position: null };
      }
      if (!cfg.waitlist.enabled) throw svc.fail(409, 'waitlist_off');
      if (current && current.status === 'waitlisted') throw svc.fail(409, 'already_waitlisted');
      const ev = await evaluate(svc, { student: user, termId: section.termId, items: [{ itemId: 'w', action: ADD, sectionId: section.id }] });
      if (ev.refusals.length) {
        const first = ev.refusals.find((x) => x.code === 'window_closed') || ev.refusals[0];
        throw svc.fail(409, first.code.startsWith('blocked:') ? 'blocked' : first.code, { checks: ev.checks });
      }
      const queue = await queueOf(section.id);
      if (queue.length >= cfg.waitlist.max) throw svc.fail(409, 'waitlist_full');
      await db.setEnrollment({ sectionId: section.id, userId: user.id, status: 'waitlisted', source: 'registration', at: svc.nowIso(), by: user.id });
      await record(db, { userId: user.id, section, change: 'waitlist', fromStatus: current ? current.status : null, toStatus: 'waitlisted', source: 'student', by: user.id }, svc.log);
      return { position: (await queueOf(section.id)).findIndex((e) => e.userId === user.id) + 1 };
    });
  }

  async function officeSection(user, sectionId) {
    const section = await svc.sectionOr404(sectionId);
    if (!R.can(user, 'registration.manage', R.sectionUnit(section))) throw (R.can(user, 'registration.approve', R.sectionUnit(section)) ? svc.fail(403, 'forbidden') : svc.fail(404, 'not_found'));
    return section;
  }

  async function queueView(user, sectionId) {
    const section = await officeSection(user, sectionId);
    const queue = await queueOf(section.id);
    const users = await svc.namesOf(queue.map((e) => e.userId));
    return {
      section: { id: section.id, courseCode: section.courseCode, section: section.section, termId: section.termId, seats: section.seats },
      items: queue.map((e, i) => {
        const u = users.get(e.userId);
        return { position: i + 1, userId: e.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', at: e.at };
      }),
    };
  }

  async function move(user, sectionId, body) {
    const section = await officeSection(user, sectionId);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !['userId', 'to', 'reason'].includes(k))) throw svc.invalid({ body: 'invalid' });
    if (!['first', 'last', 'remove'].includes(body.to)) throw svc.invalid({ to: 'invalid' });
    const reason = typeof body.reason === 'string' ? body.reason.normalize('NFC').trim().slice(0, 300) : '';
    if (!reason) throw svc.invalid({ reason: 'required' });
    if (body.userId === user.id) throw svc.fail(403, 'own_request');
    return svc.serial(`waitlist:${section.id}`, async () => {
      const queue = await queueOf(section.id);
      const row = queue.find((e) => e.userId === body.userId);
      if (!row) throw svc.fail(404, 'not_found');
      if (body.to === 'remove') {
        const offer = await openOffer(row.userId, section.id, section.termId);
        if (offer && offer.caseId) await svc.requireEngine().cancel(offer.caseId, user, { authorised: true });
        else if (offer) await closeOffer(offer, 'withdrawn', user);
        if ((await db.listSectionEnrollments({ sectionId: section.id, userId: row.userId }))[0]) {
          await db.removeEnrollment(section.id, row.userId);
          await record(db, { userId: row.userId, section, change: 'waitlist_left', fromStatus: 'waitlisted', toStatus: null, source: 'staff', by: user.id }, svc.log);
        }
      } else {
        const at = body.to === 'first' ? new Date(Date.parse(queue[0].at) - 1000).toISOString() : svc.nowIso();
        await db.setEnrollment({ sectionId: section.id, userId: row.userId, status: 'waitlisted', source: row.source || 'registration', at, by: user.id });
      }
      svc.audit({ action: 'waitlist_changed', name: `${section.id}: ${body.to}` }, user);
      return queueView(user, section.id);
    });
  }

  async function offer(section, entry, cfg) {
    const student = await db.findUserById(entry.userId);
    if (!student || student.active === false) return false;
    const course = await db.getCourse(section.courseCode);
    const request = {
      id: svc.newId('rr_'), userId: student.id, termId: section.termId, status: 'pending', caseId: null, source: 'waitlist', createdBy: 'system', unitId: null, exceptions: [],
      expiresAt: new Date(Date.now() + cfg.waitlist.offerHours * 3600e3).toISOString(),
      items: [{ itemId: svc.newId('ri_'), action: ADD, sectionId: section.id, courseCode: section.courseCode, credits: course ? Number(course.credits) || 0 : 0, baseStatus: 'waitlisted', result: 'pending', code: null }],
    };
    request.digest = svc.digestOf(request);
    const [held] = await db.holdSeats({ requestId: request.id, userId: student.id, sectionIds: [section.id] });
    if (!held || !held.ok) return false;
    try {
      await db.saveRegRequest(request, { expectedVersion: 0 });
    } catch (err) {
      await db.releaseSeats({ requestId: request.id });
      throw err;
    }
    svc.mails.seatOffered(student, { courseCode: section.courseCode, termId: section.termId, hours: cfg.waitlist.offerHours });
    return true;
  }

  async function lapseOffers() {
    let lapsed = 0;
    const now = Date.now();
    for (const r of await db.listRegRequests({ status: 'pending', source: 'waitlist', limit: SCAN })) {
      if (r.caseId || !r.expiresAt || Date.parse(r.expiresAt) > now) continue;
      await svc.serial(`request:${r.id}`, async () => {
        const fresh = await db.getRegRequest(r.id);
        if (!fresh || fresh.status !== 'pending' || fresh.caseId) return;
        await closeOffer(fresh, 'stale', null);
        const student = await db.findUserById(fresh.userId);
        const x = fresh.items[0] || {};
        svc.mails.offerLapsed(student, { courseCode: x.courseCode, termId: fresh.termId });
        lapsed += 1;
      });
    }
    return lapsed;
  }

  async function waitlistJob() {
    const cfg = svc.config();
    const out = { lapsed: await lapseOffers(), offered: 0 };
    if (!cfg.waitlist.enabled) return out;
    const terms = (await db.listTerms()).filter((t) => OPEN_TERMS.includes(t.status));
    for (const t of terms) {
      const waiting = await db.listSectionEnrollments({ termId: t.id, status: 'waitlisted' });
      const sections = [...new Set(waiting.map((e) => e.sectionId))];
      if (!sections.length) continue;
      const counts = new Map((await db.seatCounts(sections)).map((c) => [c.sectionId, c]));
      for (const id of sections) {
        const c = counts.get(id);
        if (!c) continue;
        let free = c.seats === null ? Infinity : c.seats - (c.enrolled + c.audit + c.held);
        if (free <= 0) continue;
        const section = await db.getSection(id);
        if (!section || !(await windowOpen(svc, t.id, ADD, section.unitId, svc.today()))) continue;
        await svc.serial(`waitlist:${id}`, async () => {
          for (const e of await queueOf(id)) {
            if (free <= 0) break;
            if ((await db.listSeatHolds({ sectionId: id, userId: e.userId })).length) continue;
            if (await openOffer(e.userId, id, t.id)) continue;
            if (await offer(section, e, cfg)) {
              free -= 1;
              out.offered += 1;
            }
          }
        });
      }
    }
    return out;
  }

  async function holdsJob() {
    const holds = await db.listSeatHolds({ limit: SCAN });
    let released = 0;
    for (const requestId of [...new Set(holds.map((h) => h.requestId))]) {
      const r = await db.getRegRequest(requestId);
      if (r && r.status === 'pending') continue;
      released += await db.releaseSeats({ requestId });
    }
    return { released };
  }

  return { join, queueView, move, closeOffer, leaveQueue, waitlistJob, holdsJob, lapseOffers };
}

module.exports = { createWaitlist };
