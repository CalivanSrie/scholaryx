'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { RateLimited } = require('../rate-limits');

const CREATE_FIELDS = ['idemKey', 'unitId', 'category', 'name', 'description', 'campusId', 'place', 'link', 'sessions', 'audience', 'unitIds', 'capacity', 'waitlist', 'signUp', 'signUpFrom', 'signUpTo', 'staffIds'];
const EDIT_FIELDS = ['version', ...CREATE_FIELDS.filter((k) => k !== 'idemKey')];
const OPEN_LOCKED = ['unitId', 'category', 'audience', 'unitIds', 'signUp', 'signUpFrom'];
const STAFF_STATUSES = ['open', 'closed'];
const plainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const int = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v) : NaN);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

module.exports = function manage(svc) {
  const { db, access } = svc;
  const gates = new Map();

  const gate = (userId) => {
    const limit = svc.config().dailySignUps;
    const since = svc.clock() - 24 * R.HOUR;
    const mine = (gates.get(userId) || []).filter((s) => s.at > since);
    if (mine.length >= limit) throw new RateLimited('too_many_changes', Math.max(1, Math.ceil((mine[0].at + 24 * R.HOUR - svc.clock()) / 1000)));
    const slot = { at: svc.clock() };
    gates.delete(userId);
    while (gates.size >= 20000) gates.delete(gates.keys().next().value);
    gates.set(userId, [...mine, slot]);
    return () => {
      const left = (gates.get(userId) || []).filter((s) => s !== slot);
      if (left.length) gates.set(userId, left);
      else gates.delete(userId);
    };
  };

  function readSessions(raw, fields) {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > R.LIMITS.sessions) {
      fields.sessions = 'invalid';
      return [];
    }
    const seen = new Set();
    const out = [];
    raw.forEach((s, i) => {
      const at = `sessions.${i}`;
      if (!plainObject(s)) {
        fields[at] = 'invalid';
        return;
      }
      const id = typeof s.id === 'string' ? s.id : '';
      const date = typeof s.date === 'string' ? s.date : '';
      const start = typeof s.start === 'string' ? s.start : '';
      const end = typeof s.end === 'string' ? s.end : '';
      const minutes = int(s.minutes);
      if (!R.SESSION_ID.test(id) || seen.has(id)) fields[`${at}.id`] = 'invalid';
      if (!R.validDate(date)) fields[`${at}.date`] = 'invalid';
      if (!R.TIME.test(start)) fields[`${at}.start`] = 'invalid';
      if (!R.TIME.test(end)) fields[`${at}.end`] = 'invalid';
      if (R.TIME.test(start) && R.TIME.test(end) && R.minutesOf(end) <= R.minutesOf(start)) fields[`${at}.end`] = 'before_start';
      const length = R.minutesOf(end) - R.minutesOf(start);
      if (!Number.isInteger(minutes) || minutes < R.LIMITS.sessionMinutes[0] || minutes > R.LIMITS.sessionMinutes[1] || minutes > length) fields[`${at}.minutes`] = 'invalid';
      seen.add(id);
      out.push({ id, date, start, end, minutes });
    });
    return out.sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : a.date + a.start > b.date + b.start ? 1 : a.id.localeCompare(b.id)));
  }

  async function staffAllowed(ids, unitId) {
    for (let i = 0; i < ids.length; i += 500) {
      const found = new Map((await db.listUsers({ ids: ids.slice(i, i + 500), limit: 500 })).map((u) => [u.id, u]));
      for (const id of ids.slice(i, i + 500)) {
        const u = found.get(id);
        if (!u || !svc.rights.active(u) || !(access.can(u, 'activities.checkin', { unitId }) || access.can(u, 'activities.manage', { unitId }))) return false;
      }
    }
    return true;
  }

  svc.staffAllowed = staffAllowed;

  async function readActivity(given, cur, user) {
    const tree = access.tree();
    const fields = {};
    const pick = (k, fallback) => (given[k] !== undefined ? given[k] : cur ? cur[k] : fallback);
    const unitId = pick('unitId', '');
    if (typeof unitId !== 'string' || !tree.byId.has(unitId) || tree.byId.get(unitId).active === false) fields.unitId = 'invalid';
    else if ((!cur || unitId !== cur.unitId) && !svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const category = pick('category', '');
    const cat = typeof category === 'string' ? svc.categoryOf(category) : null;
    if (!cat || (!cat.active && !(cur && cur.category === category))) fields.category = 'invalid';
    const nameIn = pick('name', null);
    if (!plainObject(nameIn) || Object.keys(nameIn).some((k) => k !== 'en' && k !== 'th')) fields.name = 'invalid';
    const name = { en: svc.text(plainObject(nameIn) ? nameIn.en : '', R.LIMITS.name), th: svc.text(plainObject(nameIn) ? nameIn.th : '', R.LIMITS.name) };
    if (!name.en && !fields.name) fields.name = 'required';
    const descIn = pick('description', { en: '', th: '' });
    if (!plainObject(descIn) || Object.keys(descIn).some((k) => k !== 'en' && k !== 'th')) fields.description = 'invalid';
    const description = { en: svc.longText(plainObject(descIn) ? descIn.en : '', R.LIMITS.description), th: svc.longText(plainObject(descIn) ? descIn.th : '', R.LIMITS.description) };
    let campusId = pick('campusId', null) || null;
    if (campusId !== null && !(typeof campusId === 'string' && tree.byId.has(campusId) && tree.byId.get(campusId).kind === 'campus')) {
      fields.campusId = 'invalid';
      campusId = null;
    }
    const place = svc.text(pick('place', ''), R.LIMITS.place);
    let link = pick('link', null);
    if (link === '' || link === undefined) link = null;
    if (link !== null) {
      let ok = typeof link === 'string' && link.length <= R.LIMITS.link && !/[\s\u0000-\u001f\u007f-\u009f]/.test(link);
      if (ok) {
        try {
          const u = new URL(link);
          ok = u.protocol === 'https:' && !u.username && !u.password;
        } catch {
          ok = false;
        }
      }
      if (!ok) {
        fields.link = 'invalid';
        link = null;
      }
    }
    const sessions = readSessions(pick('sessions', null), fields);
    const audience = pick('audience', 'students');
    if (!R.AUDIENCES.includes(audience)) fields.audience = 'invalid';
    const signUp = pick('signUp', 'required');
    if (!R.SIGN_UPS.includes(signUp)) fields.signUp = 'invalid';
    const rawUnits = pick('unitIds', []);
    const unitIds = Array.isArray(rawUnits) ? [...new Set(rawUnits)] : [];
    if (!Array.isArray(rawUnits) || unitIds.length > R.LIMITS.unitIds || unitIds.some((u) => typeof u !== 'string' || !tree.byId.has(u) || tree.byId.get(u).active === false)) fields.unitIds = 'invalid';
    let capacity = pick('capacity', null);
    if (capacity === '' || capacity === undefined) capacity = null;
    if (capacity !== null) {
      capacity = int(capacity);
      if (!Number.isInteger(capacity) || capacity < R.LIMITS.capacity[0] || capacity > R.LIMITS.capacity[1]) fields.capacity = 'invalid';
    }
    const waitlist = pick('waitlist', false);
    if (typeof waitlist !== 'boolean') fields.waitlist = 'invalid';
    const dateOrNull = (k) => {
      const v = pick(k, null);
      if (v === null || v === '' || v === undefined) return null;
      if (!R.validDate(v)) fields[k] = 'invalid';
      return R.validDate(v) ? v : null;
    };
    const signUpFrom = dateOrNull('signUpFrom');
    const signUpTo = dateOrNull('signUpTo');
    if (signUpFrom && signUpTo && signUpFrom > signUpTo) fields.signUpTo = 'before_start';
    if (signUpTo && sessions.length && !fields.sessions && !Object.keys(fields).some((k) => k.startsWith('sessions.')) && signUpTo > R.firstSessionDate(sessions)) fields.signUpTo = 'after_first_session';
    const rawStaff = pick('staffIds', []);
    const staffIds = Array.isArray(rawStaff) ? [...new Set(rawStaff)] : [];
    if (!Array.isArray(rawStaff) || staffIds.length > R.LIMITS.staff || staffIds.some((s) => typeof s !== 'string' || s.length > 80)) fields.staffIds = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (staffIds.length && !(await staffAllowed(staffIds, unitId))) throw svc.fail(400, 'staff_not_allowed');
    return {
      unitId, category, name, description, campusId, place, link, sessions, audience, unitIds, capacity, waitlist, signUp, signUpFrom, signUpTo, staffIds, ...R.spanOf(sessions, svc.timezone()),
    };
  }

  const officeItem = (a, taken = null) => svc.pubActivity(a, { staff: true, taken });
  const audit = (action, a, user) => svc.audit({ action, name: `${a.id} ${a.ref}` }, user);

  async function managed(user, id, body = null) {
    const a = await svc.activityOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    if (!svc.rights.manages(user, a)) {
      if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
      throw svc.fail(404, 'not_found');
    }
    if (body !== null && svc.versionOf(body) !== a.version) throw svc.fail(409, 'activity_changed');
    return a;
  }
  svc.managed = managed;

  const store = async (row, expected) => {
    try {
      return await db.saveActivity(row, { expectedVersion: expected });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'version') throw svc.fail(409, 'activity_changed');
      throw err;
    }
  };
  svc.storeActivity = store;

  svc.createActivity = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const given = svc.plain(body, CREATE_FIELDS);
    const idem = svc.idemOf(given);
    const before = (await db.listActivities({ idemKey: idem.key, limit: 1 }))[0];
    if (before) {
      if (before.idemHash !== idem.hash || before.createdBy !== user.id) throw svc.fail(409, 'idempotency_mismatch');
      return { activity: officeItem(before), existing: true };
    }
    const fields = await readActivity(given, null, user);
    const now = svc.nowIso();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = {
        id: `act_${crypto.randomUUID()}`, ref: R.newRef(), ...fields, status: 'draft', confirmedBy: null, confirmedAt: null, idemKey: idem.key, idemHash: idem.hash, createdBy: user.id, createdAt: now,
      };
      try {
        const saved = await db.saveActivity(row, { expectedVersion: 0 });
        audit('activity_saved', saved, user);
        return { activity: officeItem(saved, 0), existing: false };
      } catch (err) {
        if (svc.conflict(err) && err.field === 'ref') continue;
        if (svc.conflict(err) && err.field === 'idem') {
          const won = (await db.listActivities({ idemKey: idem.key, limit: 1 }))[0];
          if (won && won.idemHash === idem.hash && won.createdBy === user.id) return { activity: officeItem(won), existing: true };
          throw svc.fail(409, 'idempotency_mismatch');
        }
        throw err;
      }
    }
    throw svc.fail(503, 'try_again');
  };

  svc.updateActivity = async (user, id, body) => {
    const cur = await managed(user, id);
    const given = svc.plain(body, EDIT_FIELDS);
    if (svc.versionOf(given) !== cur.version) throw svc.fail(409, 'activity_changed');
    if (!['draft', 'open'].includes(cur.status)) throw svc.fail(409, 'activity_changed');
    const next = await readActivity(given, cur, user);
    if (cur.status === 'open') {
      const now = svc.clock();
      const tz = svc.timezone();
      for (const k of OPEN_LOCKED) if (!same(next[k], cur[k])) throw svc.invalid({ [k]: 'not_editable' });
      if (next.capacity !== cur.capacity && (cur.capacity === null || next.capacity === null || next.capacity < cur.capacity)) throw svc.invalid({ capacity: 'only_raised' });
      if (cur.waitlist && !next.waitlist) throw svc.invalid({ waitlist: 'not_editable' });
      const byId = new Map(next.sessions.map((s) => [s.id, s]));
      const counts = new Map((await db.checkinCounts({ activityId: cur.id })).map((c) => [c.sessionId, c.count]));
      const window = svc.config().checkinWindowMinutes;
      for (const old of cur.sessions) {
        const moved = byId.get(old.id);
        const locked = (counts.get(old.id) || 0) > 0 || now >= R.sessionWindow(old, tz, window).from;
        if (locked && (!moved || !same(old, moved))) throw svc.fail(409, 'session_started');
        if (!locked && moved && !same(old, moved) && Date.parse(R.instantOf(moved.date, moved.start, tz)) <= now) throw svc.fail(409, 'session_started');
      }
      const oldIds = new Set(cur.sessions.map((s) => s.id));
      for (const s of next.sessions) if (!oldIds.has(s.id) && Date.parse(R.instantOf(s.date, s.start, tz)) <= now) throw svc.fail(409, 'session_started');
    }
    const saved = await store({ ...cur, ...next }, cur.version);
    if (cur.status === 'open' && saved.capacity !== cur.capacity) await db.promoteWaitlist({ activityId: saved.id, capacity: saved.capacity, at: svc.nowIso() });
    audit('activity_saved', saved, user);
    svc.forgetJoin();
    return { activity: officeItem(saved) };
  };

  const setStatus = async (a, status, user, extra = {}) => {
    const saved = await store({ ...a, status, ...extra }, a.version);
    svc.audit({ action: 'activity_status', name: `${saved.ref} ${status}` }, user);
    svc.forgetJoin();
    return saved;
  };

  svc.publish = async (user, id, body) => {
    const a = await managed(user, id, body);
    if (a.status !== 'draft') throw svc.fail(409, 'activity_changed');
    if (Date.parse(a.firstStartsAt) <= svc.clock()) throw svc.fail(409, 'already_started');
    const tree = access.tree();
    if (!tree.byId.has(a.unitId) || tree.byId.get(a.unitId).active === false) throw svc.invalid({ unitId: 'invalid' });
    const cat = svc.categoryOf(a.category);
    if (!cat || !cat.active) throw svc.invalid({ category: 'invalid' });
    const first = R.firstSessionDate(a.sessions);
    const from = a.signUpFrom || (a.signUp === 'open' ? svc.today() : null);
    const to = a.signUpTo || (a.signUp === 'open' ? first : null);
    const fields = {};
    if (!from) fields.signUpFrom = 'required';
    if (!to) fields.signUpTo = 'required';
    if (from && to && from > to) fields.signUpTo = 'before_start';
    if (to && to > first) fields.signUpTo = 'after_first_session';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (a.staffIds.length && !(await staffAllowed(a.staffIds, a.unitId))) throw svc.fail(400, 'staff_not_allowed');
    return { activity: officeItem(await setStatus(a, 'open', user, { signUpFrom: from, signUpTo: to })) };
  };

  svc.close = async (user, id, body) => {
    const a = await managed(user, id, body);
    if (a.status !== 'open') throw svc.fail(409, 'activity_changed');
    return { activity: officeItem(await setStatus(a, 'closed', user)) };
  };

  svc.cancel = async (user, id, body) => {
    const a = await managed(user, id, body);
    if (!['draft', 'open'].includes(a.status)) throw svc.fail(409, 'activity_changed');
    if (a.status === 'open' && Date.parse(a.firstStartsAt) <= svc.clock()) throw svc.fail(409, 'already_started');
    const saved = await setStatus(a, 'cancelled', user);
    if (a.status === 'open') await db.cancelSignUps({ activityId: a.id, at: svc.nowIso() });
    return { activity: officeItem(saved) };
  };

  svc.closeDue = async () => {
    let closed = 0;
    for (let round = 0; round < 20; round += 1) {
      const due = await db.listActivities({ status: 'open', endedBefore: svc.nowIso(), limit: 200 });
      if (!due.length) break;
      let moved = 0;
      for (const a of due) {
        try {
          await db.saveActivity({ ...a, status: 'closed' }, { expectedVersion: a.version });
          svc.audit({ action: 'activity_status', name: `${a.ref} closed` });
          moved += 1;
        } catch (err) {
          if (!svc.conflict(err)) throw err;
        }
      }
      closed += moved;
      if (!moved) break;
    }
    if (closed) svc.forgetJoin();
    const hours = await svc.syncConfirmed();
    return { closed, ...hours };
  };

  const dayFilter = (query, fields) => {
    const out = {};
    const from = svc.get(query, 'from');
    const to = svc.get(query, 'to');
    if (from && !R.validDate(from)) fields.from = 'invalid';
    if (to && !R.validDate(to)) fields.to = 'invalid';
    if (Object.keys(fields).length) return out;
    if (from) out.from = R.instantOf(from, '00:00', svc.timezone());
    if (to) out.to = R.instantOf(R.addDays(to, 1), '00:00', svc.timezone());
    return out;
  };
  svc.dayFilter = dayFilter;

  svc.list = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0 };
    const { limit, offset } = svc.pageOf(query);
    const fields = {};
    const range = dayFilter(query, fields);
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const category = svc.get(query, 'category');
    const filter = {
      unitIds: svc.rights.homeUnits(user), student: svc.rights.isStudent(user), userId: user.id, from: range.from || svc.nowIso(),
      ...(category && R.CATEGORY_KEY.test(category) ? { category } : {}), q: svc.text(svc.get(query, 'q'), 60),
    };
    const [list, total] = await Promise.all([db.activitiesFor({ ...filter, limit, offset }), db.countActivitiesFor(filter)]);
    return {
      items: list.map((a) => ({
        id: a.id, ref: a.ref, name: a.name, category: a.category, sessions: a.sessions.map(svc.pubSession), campusId: a.campusId, place: a.place, capacity: a.capacity, taken: a.taken,
        waitlist: a.waitlist, signUp: a.signUp, signUpFrom: a.signUpFrom, signUpTo: a.signUpTo, firstStartsAt: a.firstStartsAt, lastEndsAt: a.lastEndsAt, mine: svc.pubSignUp(a.mine),
      })),
      total,
      categories: svc.categoryList(),
      today: svc.today(),
    };
  };

  svc.detail = async (user, id) => {
    const a = await svc.activityOf(id);
    if (!a || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const staff = svc.rights.checksIn(user, a) && (svc.rights.manages(user, a) || !['draft', 'cancelled'].includes(a.status));
    const [signUp, checkins] = await Promise.all([db.getSignUp({ activityId: a.id, userId: user.id }), db.checkinsOf({ activityId: a.id, userId: user.id })]);
    const own = (signUp && signUp.status !== 'cancelled') || checkins.length > 0;
    if (!staff && !svc.rights.mayJoin(user, a) && !(own && svc.rights.fits(user, a))) throw svc.fail(404, 'not_found');
    const taken = (await db.takenCounts({ activityIds: [a.id] })).get(a.id) || 0;
    return { activity: svc.pubActivity(a, { staff, taken }), categories: svc.categoryList(), today: svc.today(), mine: { signUp: svc.pubSignUp(signUp), checkins } };
  };

  svc.signUp = async (user, id, body) => {
    const given = svc.plain(body, ['idemKey']);
    svc.idemOf(given);
    const a = await svc.activityOf(id);
    if (!a || !svc.rights.mayJoin(user, a)) throw svc.fail(404, 'not_found');
    if (svc.clock() >= Date.parse(a.firstStartsAt)) throw svc.fail(409, 'already_started');
    const today = svc.today();
    if ((a.signUpFrom && today < a.signUpFrom) || (a.signUpTo && today > a.signUpTo)) throw svc.fail(409, 'sign_up_closed');
    const known = await db.getSignUp({ activityId: a.id, userId: user.id });
    if (known && known.status !== 'cancelled') return { signUp: svc.pubSignUp(known), existing: true };
    const giveBack = gate(user.id);
    let made = false;
    try {
      const row = await db.signUpActivity({ activityId: a.id, userId: user.id, capacity: a.capacity, waitlist: a.waitlist, at: svc.nowIso() });
      made = !row.existing;
      if (made) svc.forgetJoin();
      return { signUp: svc.pubSignUp(row), existing: row.existing === true };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'full') throw svc.fail(409, 'full');
      if (svc.conflict(err) && err.field === 'closed') throw svc.fail(409, 'sign_up_closed');
      throw err;
    } finally {
      if (!made) giveBack();
    }
  };

  svc.cancelSignUp = async (user, id, body) => {
    const a = await svc.activityOf(id);
    if (!a || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const cur = await db.getSignUp({ activityId: a.id, userId: user.id });
    if (!cur || cur.status === 'cancelled') throw svc.fail(404, 'not_found');
    if (svc.versionOf(body) !== cur.version) throw svc.fail(409, 'sign_up_changed');
    if (svc.clock() >= Date.parse(a.firstStartsAt)) throw svc.fail(409, 'already_started');
    let out;
    try {
      out = await db.cancelSignUp({ activityId: a.id, userId: user.id, expectedVersion: cur.version, at: svc.nowIso() });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'version') throw svc.fail(409, 'sign_up_changed');
      throw err;
    }
    if (!out) throw svc.fail(404, 'not_found');
    return { signUp: svc.pubSignUp(out.signUp) };
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0 };
    const { limit, offset } = svc.pageOf(query);
    const past = svc.get(query, 'when') === 'past';
    const now = svc.nowIso();
    const filter = { userId: user.id, status: ['signed_up', 'waitlisted'], ...(past ? { to: now } : { from: now }) };
    const [rows, total] = await Promise.all([db.signUpsOf({ ...filter, order: past ? 'desc' : 'asc', limit, offset }), db.countSignUpsOf(filter)]);
    const ids = rows.map((r) => r.activityId);
    const [acts, hours] = await Promise.all([svc.activityList(ids), ids.length ? db.listActivityHours({ userId: user.id, status: 'counted', activityIds: ids, limit: 500 }) : []]);
    const minutes = new Map(hours.map((h) => [h.activityId, h.minutes]));
    return {
      items: rows.filter((r) => acts.has(r.activityId)).map((r) => {
        const a = acts.get(r.activityId);
        return {
          activity: { id: a.id, ref: a.ref, name: a.name, category: a.category, sessions: a.sessions.map(svc.pubSession), place: a.place, status: a.status, firstStartsAt: a.firstStartsAt, lastEndsAt: a.lastEndsAt },
          signUp: svc.pubSignUp(r), minutes: minutes.get(a.id) || 0,
        };
      }),
      total,
      categories: svc.categoryList(),
      today: svc.today(),
    };
  };

  svc.office = async (user, query) => {
    const staffView = svc.get(query, 'staff') === '1';
    if (!svc.rights.managesAny(user) && !(staffView && svc.rights.checksInAny(user))) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const fields = {};
    const range = dayFilter(query, fields);
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const filter = { ...range };
    if (staffView) {
      const unitIds = svc.scopeOf(user, ['activities.checkin', 'activities.manage']);
      if (unitIds !== null && !unitIds.length) return { items: [], total: 0, categories: svc.categoryList(), units: [], campuses: svc.campuses() };
      Object.assign(filter, { staffId: user.id, status: STAFF_STATUSES, ...(unitIds ? { unitIds } : {}) });
    }
    else {
      const unitIds = svc.unitScope(user, ['activities.manage'], svc.get(query, 'unitId'));
      if (unitIds) filter.unitIds = unitIds;
      const status = svc.get(query, 'status');
      if (R.STATUSES.includes(status)) filter.status = status;
    }
    const category = svc.get(query, 'category');
    if (category && R.CATEGORY_KEY.test(category)) filter.category = category;
    const q = svc.text(svc.get(query, 'q'), 60);
    if (q) filter.q = q;
    const [list, total] = await Promise.all([db.listActivities({ ...filter, order: staffView ? 'asc' : 'desc', limit, offset }), db.countActivities(filter)]);
    const taken = await db.takenCounts({ activityIds: list.map((a) => a.id) });
    return { items: list.map((a) => officeItem(a, taken.get(a.id) || 0)), total, categories: svc.categoryList(), today: svc.today(), units: svc.officeUnits(user), campuses: svc.campuses() };
  };

  svc.officeSignUps = async (user, id, query) => {
    const a = await svc.activityOf(id);
    if (!a || !svc.rights.checksIn(user, a) || (!svc.rights.manages(user, a) && ['draft', 'cancelled'].includes(a.status))) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    const q = svc.text(svc.get(query, 'q'), 60);
    const counts = await db.signUpCounts({ activityId: a.id });
    const sessions = await db.checkinCounts({ activityId: a.id });
    let items;
    let total;
    if (status === 'attended') {
      const [list, count] = await Promise.all([db.listAttendees({ activityId: a.id, q, limit, offset }), db.countAttendees({ activityId: a.id, q })]);
      const names = await svc.namesOf(list.map((p) => p.userId));
      items = list.map((p) => ({ userId: p.userId, studentId: (names.get(p.userId) || {}).studentId || '', name: (names.get(p.userId) || {}).name || '', status: 'attended', checkins: p.checkins }));
      total = count;
    } else {
      const wanted = ['signed_up', 'waitlisted', 'cancelled'].includes(status) ? status : ['signed_up', 'waitlisted'];
      const [list, count] = await Promise.all([db.listSignUps({ activityId: a.id, status: wanted, q, limit, offset }), db.countSignUps({ activityId: a.id, status: wanted, q })]);
      const names = await svc.namesOf(list.map((p) => p.userId));
      items = list.map((p) => ({
        userId: p.userId, studentId: (names.get(p.userId) || {}).studentId || '', name: (names.get(p.userId) || {}).name || '', status: p.status, rank: p.rank, checkins: p.checkins,
      }));
      total = count;
    }
    return { items, total, counts, sessions };
  };

  svc.people = async (user, query) => {
    if (!svc.rights.checksInAny(user)) throw svc.fail(403, 'forbidden');
    const a = await svc.activityOf(svc.get(query, 'activityId'));
    if (!a || !STAFF_STATUSES.includes(a.status) || !svc.rights.checksIn(user, a)) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    if (Array.from(q).length < 2) return { items: [] };
    const needle = q.toLowerCase();
    let list;
    if (a.signUp === 'required') {
      const seats = await db.listSignUps({ activityId: a.id, status: 'signed_up', q, limit: 100 });
      list = seats.length ? await db.listUsers({ ids: seats.map((s) => s.userId), active: true, limit: 100 }) : [];
    } else {
      const homes = (a.unitIds || []).length ? [...new Set(a.unitIds.flatMap((u) => [...access.tree().descendants(u)]))] : null;
      list = await db.listUsers({ q, active: true, nameOrNumber: true, limit: 100, ...(homes ? { orgUnitIds: homes } : {}) });
    }
    const hits = list.filter((u) => u.id !== user.id && svc.rights.fits(u, a) && (String(u.name || '').toLowerCase().includes(needle) || String(u.studentId || '').toLowerCase().includes(needle)));
    return { items: hits.slice(0, 20).map((u) => ({ id: u.id, studentId: u.studentId || '', name: u.name || '' })) };
  };

  svc.staff = async (user, query) => {
    const unitId = svc.get(query, 'unitId');
    if (!unitId || !access.tree().byId.has(unitId) || !svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const roleIds = access.roles().filter((r) => (r.permissions || []).some((p) => p === 'activities.checkin' || p === 'activities.manage')).map((r) => r.id);
    const out = new Map();
    for (const roleId of roleIds) {
      for (const u of await db.listUsers({ roleId, q, active: true, roleScopeUnitIds: access.tree().ancestors(unitId), limit: 200 })) {
        if (!out.has(u.id) && svc.rights.active(u) && (access.can(u, 'activities.checkin', { unitId }) || access.can(u, 'activities.manage', { unitId }))) out.set(u.id, { id: u.id, name: u.name || '' });
        if (out.size >= 20) break;
      }
      if (out.size >= 20) break;
    }
    return { items: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20) };
  };

  svc.report = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['activities.manage'], svc.get(query, 'unitId'));
    const fields = {};
    const range = dayFilter(query, fields);
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const rows = await db.activityCounts({ ...(unitIds ? { unitIds } : {}), ...range });
    const tree = access.tree();
    return { rows: rows.map((r) => ({ ...r, unit: tree.byId.has(r.unitId) ? tree.byId.get(r.unitId).name : { en: r.unitId, th: r.unitId } })) };
  };

  svc.officeUnits = (user) => {
    const tree = access.tree();
    return tree.list.filter((u) => u.active !== false && svc.rights.managesUnit(user, u.id)).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
  };

  svc.campuses = () => access.tree().list.filter((u) => u.kind === 'campus' && u.active !== false).map((u) => ({ id: u.id, name: u.name }));
};
