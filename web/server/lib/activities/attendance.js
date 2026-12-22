'use strict';

const R = require('./rules');

const USER_ID = /^[A-Za-z0-9_:-]{1,80}$/;
const hoursKey = (activityId, userId) => `hrs|${activityId}|${userId}`;

module.exports = function attendance(svc) {
  const { db } = svc;
  const termCache = new Map();
  const TERM_TTL_MS = 5 * 60 * 1000;

  const termFor = async (date) => {
    const now = svc.clock();
    const hit = termCache.get(date);
    if (hit && hit.until > now) return hit.value;
    const value = await svc.termForDate(date);
    if (termCache.size >= 500) {
      for (const [k, v] of termCache) if (v.until <= now) termCache.delete(k);
      if (termCache.size >= 500) termCache.clear();
    }
    termCache.set(date, { value, until: now + TERM_TTL_MS });
    return value;
  };
  svc.termFor = termFor;

  svc.pubHours = (h) => (h ? {
    id: h.id, userId: h.userId, activityId: h.activityId, claimId: h.claimId, category: h.category, termId: h.termId, on: h.on, minutes: h.minutes, time: R.hoursText(h.minutes), status: h.status,
    reason: h.reason, version: h.version, at: h.at,
  } : null);

  svc.confirm = async (user, id, body) => {
    const a = await svc.managed(user, id, body);
    if (a.status === 'confirmed') throw svc.fail(409, 'already_confirmed');
    if (!['open', 'closed'].includes(a.status)) throw svc.fail(409, 'activity_changed');
    if (svc.clock() < Date.parse(a.lastEndsAt)) throw svc.fail(409, 'not_ended');
    const now = svc.nowIso();
    const saved = await svc.storeActivity({ ...a, status: 'confirmed', confirmedBy: user.id, confirmedAt: now }, a.version);
    const done = { people: 0 };
    try {
      await syncHours(saved, user.id, done);
    } catch (err) {
      if (!done.people) await db.saveActivity({ ...saved, status: a.status, confirmedBy: a.confirmedBy, confirmedAt: a.confirmedAt }, { expectedVersion: saved.version }).catch(() => {});
      else svc.audit({ action: 'activity_confirmed', name: `${saved.ref} ${done.people}` }, user);
      svc.forgetJoin();
      throw err;
    }
    svc.audit({ action: 'activity_confirmed', name: `${saved.ref} ${done.people}` }, user);
    svc.forgetJoin();
    return { activity: svc.pubActivity(saved, { staff: true }), people: done.people };
  };

  const hoursRow = async (a, p, by, at) => ({
    userId: p.userId, activityId: a.id, claimId: null, category: a.category, termId: await termFor(p.lastDate), on: p.lastDate, minutes: p.minutes, idemKey: hoursKey(a.id, p.userId), by, at, reason: '',
  });

  const syncHours = async (a, by, done = { people: 0 }) => {
    const at = svc.nowIso();
    let after = '';
    for (;;) {
      const page = await db.attendanceOf({ activityId: a.id, afterUserId: after, limit: 500 });
      if (!page.length) break;
      const rows = [];
      for (const p of page) rows.push(await hoursRow(a, p, by, at));
      await db.saveActivityHours(rows);
      done.people += page.length;
      after = page[page.length - 1].userId;
      if (page.length < 500) break;
    }
    return done.people;
  };

  svc.hoursAfterCheckin = async (activityId, userIds, by) => {
    const a = await db.getActivity(activityId);
    if (!a || a.status !== 'confirmed') return 0;
    const list = [...new Set(userIds)];
    if (list.length > 20) return syncHours(a, by);
    const at = svc.nowIso();
    const rows = [];
    for (const userId of list) {
      const p = (await db.attendanceOf({ activityId: a.id, userId, limit: 1 }))[0];
      if (p) rows.push(await hoursRow(a, p, by, at));
    }
    if (rows.length) await db.saveActivityHours(rows);
    return rows.length;
  };

  svc.syncConfirmed = async () => {
    let synced = 0;
    let failed = 0;
    const since = new Date(Date.now() - 2 * R.DAY).toISOString();
    for (let offset = 0; offset < 2000; offset += 200) {
      const list = await db.listActivities({ status: 'confirmed', updatedSince: since, limit: 200, offset });
      for (const a of list) {
        try {
          await syncHours(a, a.confirmedBy || '');
          synced += 1;
        } catch {
          failed += 1;
        }
      }
      if (list.length < 200) break;
    }
    return { synced, failed };
  };

  svc.changeCheckin = async (user, id, body, { add = null } = {}) => {
    const given = svc.plain(body, ['sessionId', 'userId', 'reason', ...(add === null ? ['add'] : [])]);
    const a = await svc.activityOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    if (!svc.rights.manages(user, a)) throw svc.fail(svc.rights.managesAny(user) ? 404 : 403, svc.rights.managesAny(user) ? 'not_found' : 'forbidden');
    const wantAdd = add === null ? given.add : add;
    if (typeof wantAdd !== 'boolean') throw svc.invalid({ add: 'invalid' });
    const reason = svc.text(given.reason, R.LIMITS.reason);
    const fields = {};
    if (!reason) fields.reason = 'required';
    const session = svc.sessionOf(a, given.sessionId);
    if (!session) fields.sessionId = 'invalid';
    const userId = given.userId;
    if (typeof userId !== 'string' || !USER_ID.test(userId)) fields.userId = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (a.status !== 'confirmed') throw svc.fail(409, 'activity_changed');
    if (svc.clock() > Date.parse(a.confirmedAt) + svc.config().editDays * R.DAY) throw svc.fail(409, 'edit_closed');
    const person = await db.findUserById(userId);
    if (!person) throw svc.fail(404, 'not_found');
    if (person.id === user.id) throw svc.fail(409, 'not_allowed');
    const key = hoursKey(a.id, userId);
    const before = await db.getActivityHoursByKey(key);
    if (before && before.status === 'revoked') throw svc.fail(409, 'hours_revoked');
    if (wantAdd) {
      if (!svc.rights.fits(person, a)) throw svc.fail(409, 'not_allowed');
      if (a.signUp === 'required') {
        const row = await db.getSignUp({ activityId: a.id, userId });
        if (!row || row.status !== 'signed_up') throw svc.fail(409, 'not_signed_up');
      }
      await db.addCheckins([{ activityId: a.id, sessionId: session.id, userId, method: 'staff', by: user.id, at: svc.nowIso() }]);
    } else {
      await db.removeCheckin({ activityId: a.id, sessionId: session.id, userId });
    }
    const att = (await db.attendanceOf({ activityId: a.id, userId, limit: 1 }))[0] || null;
    let out = null;
    if (att) {
      await db.saveActivityHours([{
        userId, activityId: a.id, claimId: null, category: a.category, termId: await termFor(att.lastDate), on: att.lastDate, minutes: att.minutes, idemKey: key, by: user.id, at: svc.nowIso(), reason,
      }]);
      out = await db.getActivityHoursByKey(key);
    } else if (before && before.status === 'counted') {
      try {
        await db.revokeActivityHours({ id: before.id, expectedVersion: before.version, by: user.id, at: svc.nowIso(), reason });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'hours_changed');
        throw err;
      }
    }
    svc.audit({ action: 'activity_hours_changed', name: `${a.ref} ${userId}` }, user);
    return { hours: svc.pubHours(out) };
  };

  svc.revokeHours = async (user, hoursId, body) => {
    const given = svc.plain(body, ['version', 'reason']);
    const row = typeof hoursId === 'string' && R.HOURS_ID.test(hoursId) ? await db.getActivityHours(hoursId) : null;
    if (!row) throw svc.fail(404, 'not_found');
    const student = await db.findUserById(row.userId);
    if (!student || !svc.rights.managesUnit(user, student.orgUnitId || '')) throw svc.fail(svc.rights.managesAny(user) ? 404 : 403, svc.rights.managesAny(user) ? 'not_found' : 'forbidden');
    if (row.userId === user.id) throw svc.fail(409, 'not_allowed');
    const version = svc.versionOf(given);
    const reason = svc.text(given.reason, R.LIMITS.reason);
    if (!reason) throw svc.invalid({ reason: 'required' });
    if (version !== row.version || row.status !== 'counted') throw svc.fail(409, 'hours_changed');
    try {
      const saved = await db.revokeActivityHours({ id: row.id, expectedVersion: version, by: user.id, at: svc.nowIso(), reason });
      svc.audit({ action: 'activity_hours_revoked', name: row.id }, user);
      return { hours: svc.pubHours(saved) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'hours_changed');
      throw err;
    }
  };
};
