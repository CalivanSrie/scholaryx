'use strict';

const crypto = require('node:crypto');
const { registerType } = require('../imports');
const R = require('./rules');
const { HttpError } = require('../http');

const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).activities;
function on(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

function active(ctx) {
  const svc = serviceOf(ctx);
  if (!ctx.user || !svc.rights.active(ctx.user)) throw new HttpError(403, 'forbidden');
  return svc;
}
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const PAGE = 500;
const EXPORT_MAX = 20000;
async function allHours(db, filter, room = EXPORT_MAX) {
  const out = [];
  for (let offset = 0; offset < room; offset += 1000) {
    const part = await db.listActivityHours({ ...filter, limit: Math.min(1000, room - offset), offset });
    out.push(...part);
    if (part.length < 1000) break;
  }
  return out.slice(0, room);
}
const REF = { key: 'ref', type: 'text', max: 11, name: { en: 'Reference', th: 'รหัสกิจกรรม' }, help: { en: 'Leave empty for a new activity. A draft activity with one session can be updated by its reference.', th: 'เว้นว่างเมื่อเป็นกิจกรรมใหม่ ใส่รหัสเพื่อแก้ไขกิจกรรมฉบับร่างที่มีรอบเดียว' }, example: '' };

registerType('activities', {
  feature: 'activities',
  enabled: on,
  permission: 'activities.manage',
  name: { en: 'Activities', th: 'กิจกรรม' },
  maxRows: 2000,
  scopeColumn: 'unit',
  columns: [
    REF,
    { key: 'name_en', required: true, type: 'text', max: 160, name: { en: 'Name (English)', th: 'ชื่อ (อังกฤษ)' }, help: { en: 'The activity name in English.', th: 'ชื่อกิจกรรมภาษาอังกฤษ' }, example: 'Open day volunteers' },
    { key: 'name_th', type: 'text', max: 160, name: { en: 'Name (Thai)', th: 'ชื่อ (ไทย)' }, help: { en: 'The activity name in Thai.', th: 'ชื่อกิจกรรมภาษาไทย' }, example: 'อาสาวันเปิดบ้าน' },
    { key: 'category', required: true, type: 'text', max: 30, name: { en: 'Category', th: 'ประเภท' }, help: { en: 'The key of an active category, for example volunteer.', th: 'รหัสประเภทกิจกรรมที่เปิดใช้ เช่น volunteer' }, example: 'volunteer' },
    { key: 'date', required: true, type: 'date', name: { en: 'Date', th: 'วันที่' }, help: { en: 'The day of the session.', th: 'วันที่จัดกิจกรรม' }, example: '2027-02-10' },
    { key: 'start', required: true, type: 'text', max: 5, name: { en: 'Start', th: 'เริ่ม' }, help: { en: 'Start time, 24 hours, HH:MM.', th: 'เวลาเริ่ม 24 ชั่วโมง HH:MM' }, example: '09:00' },
    { key: 'end', required: true, type: 'text', max: 5, name: { en: 'End', th: 'สิ้นสุด' }, help: { en: 'End time, 24 hours, HH:MM.', th: 'เวลาสิ้นสุด 24 ชั่วโมง HH:MM' }, example: '13:00' },
    { key: 'minutes', type: 'int', name: { en: 'Counted minutes', th: 'นาทีที่นับ' }, help: { en: 'Minutes counted as activity time, 15 to 720 and not longer than the session. Empty counts the whole session.', th: 'นาทีที่นับเป็นชั่วโมงกิจกรรม 15 ถึง 720 และไม่เกินความยาวรอบ เว้นว่างนับทั้งรอบ' }, example: '240' },
    { key: 'place', type: 'text', max: 200, name: { en: 'Place', th: 'สถานที่' }, help: { en: 'Where the activity takes place.', th: 'สถานที่จัดกิจกรรม' }, example: 'Main hall' },
    { key: 'capacity', type: 'int', name: { en: 'Places', th: 'จำนวนที่นั่ง' }, help: { en: 'Number of places, 1 to 20000. Empty means no limit.', th: 'จำนวนที่นั่ง 1 ถึง 20000 เว้นว่างหมายถึงไม่จำกัด' }, example: '40' },
    { key: 'unit', required: true, type: 'text', max: 40, name: { en: 'Organising unit', th: 'หน่วยงานผู้จัด' }, help: { en: 'The code of the unit that organises the activity.', th: 'รหัสหน่วยงานที่จัดกิจกรรม' }, example: 'faculty-science' },
  ],
  async prepare(ctx) {
    const svc = active(ctx);
    ctx.state.units = new Map(svc.access.tree().list.filter((u) => u.active !== false).map((u) => [norm(u.code).toLowerCase(), u]));
    ctx.state.refs = new Map();
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const errors = [];
    const unit = ctx.state.units.get(norm(typed.unit).toLowerCase());
    if (!unit) errors.push({ column: 'unit', code: 'unknown_reference' });
    const cat = svc.categoryOf(norm(typed.category));
    if (!cat || !cat.active) errors.push({ column: 'category', code: 'unknown_reference' });
    const start = norm(typed.start);
    const end = norm(typed.end);
    if (!R.TIME.test(start)) errors.push({ column: 'start', code: 'invalid' });
    if (!R.TIME.test(end)) errors.push({ column: 'end', code: 'invalid' });
    let minutes = typed.minutes;
    if (!errors.length) {
      const length = R.minutesOf(end) - R.minutesOf(start);
      if (length < R.LIMITS.sessionMinutes[0]) errors.push({ column: 'end', code: 'invalid' });
      else if (minutes === null || minutes === undefined) minutes = Math.min(length, R.LIMITS.sessionMinutes[1]);
      else if (!Number.isInteger(minutes) || minutes < R.LIMITS.sessionMinutes[0] || minutes > R.LIMITS.sessionMinutes[1] || minutes > length) errors.push({ column: 'minutes', code: 'invalid' });
    }
    const capacity = typed.capacity === null || typed.capacity === undefined ? null : typed.capacity;
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < R.LIMITS.capacity[0] || capacity > R.LIMITS.capacity[1])) errors.push({ column: 'capacity', code: 'invalid' });
    const name = { en: svc.text(typed.name_en, R.LIMITS.name), th: svc.text(typed.name_th, R.LIMITS.name) };
    if (!name.en) errors.push({ column: 'name_en', code: 'required' });
    let existing = null;
    const ref = norm(typed.ref);
    if (ref) {
      existing = R.REF.test(ref) ? await ctx.db.getActivityByRef(ref) : null;
      if (!existing || existing.status !== 'draft' || existing.sessions.length !== 1 || !svc.rights.manages(ctx.user, existing)) errors.push({ column: 'ref', code: 'unknown_reference' });
    }
    if (errors.length) return { errors };
    return {
      value: {
        ref: existing ? existing.ref : '', existingId: existing ? existing.id : '', existingUnitId: existing ? existing.unitId : '', unitId: unit.id, category: cat.key, name, date: typed.date, start, end, minutes,
        place: svc.text(typed.place, R.LIMITS.place), capacity,
      },
    };
  },
  unitsOf: (value) => [value.unitId, ...(value.existingUnitId ? [value.existingUnitId] : [])],
  checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (value.ref) {
        if (seen.has(value.ref)) out.push({ line, column: 'ref', code: 'duplicate_in_file' });
        seen.add(value.ref);
      }
    }
    return out;
  },
  summarize: (values) => ({ create: values.filter((v) => !v.ref).length, update: values.filter((v) => v.ref).length }),
  async commit(items, ctx) {
    const svc = active(ctx);
    const tz = svc.timezone();
    const today = svc.today();
    let created = 0;
    let updated = 0;
    const errors = [];
    for (const { line, value: v } of items) {
      const session = { id: 's1', date: v.date, start: v.start, end: v.end, minutes: v.minutes };
      const common = {
        unitId: v.unitId, category: v.category, name: v.name, place: v.place, capacity: v.capacity, sessions: [session], ...R.spanOf([session], tz),
        signUpFrom: v.date < today ? v.date : today, signUpTo: v.date,
      };
      try {
        if (v.existingId) {
          const cur = await ctx.db.getActivity(v.existingId);
          if (!cur || cur.status !== 'draft' || cur.sessions.length !== 1 || !svc.rights.manages(ctx.user, cur)) throw Object.assign(new Error('gone'), { code: 'SCX_CONFLICT', field: 'version' });
          if (cur.unitId !== v.unitId && cur.staffIds.length && !(await svc.staffAllowed(cur.staffIds, v.unitId))) {
            errors.push({ line, column: 'unit', code: 'invalid' });
            continue;
          }
          await ctx.db.saveActivity({ ...cur, ...common }, { expectedVersion: cur.version });
          updated += 1;
          continue;
        }
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await ctx.db.saveActivity({
              id: `act_${crypto.randomUUID()}`, ref: R.newRef(), ...common, description: { en: '', th: '' }, campusId: null, link: null, audience: 'students', unitIds: [], waitlist: false, signUp: 'required',
              staffIds: [], status: 'draft', confirmedBy: null, confirmedAt: null, idemKey: null, idemHash: null, createdBy: ctx.user.id, createdAt: svc.nowIso(),
            }, { expectedVersion: 0 });
            created += 1;
            break;
          } catch (err) {
            if (!(svc.conflict(err) && err.field === 'ref') || attempt === 2) throw err;
          }
        }
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        errors.push({ line, column: 'ref', code: 'invalid' });
      }
    }
    return { created, updated, errors };
  },
  async exportRows(ctx) {
    const svc = serviceOf(ctx);
    const unitIds = svc.unitScope(ctx.user, ['activities.manage']);
    const tree = svc.access.tree();
    const out = [];
    for (let offset = 0; offset < EXPORT_MAX; offset += PAGE) {
      const page = await ctx.db.listActivities({ ...(unitIds ? { unitIds } : {}), limit: PAGE, offset });
      for (const a of page) {
        if (out.length >= EXPORT_MAX) break;
        const unit = tree.byId.get(a.unitId);
        for (const s of a.sessions) {
          out.push({ ref: a.ref, name_en: a.name.en, name_th: a.name.th, category: a.category, date: s.date, start: s.start, end: s.end, minutes: s.minutes, place: a.place, capacity: a.capacity === null ? '' : a.capacity, unit: unit ? unit.code : '' });
        }
      }
      if (page.length < PAGE || out.length >= EXPORT_MAX) break;
    }
    return out.slice(0, EXPORT_MAX);
  },
});

registerType('activity-attendance', {
  feature: 'activities',
  enabled: on,
  permission: 'activities.manage',
  name: { en: 'Activity attendance from paper sign-in sheets', th: 'การเข้าร่วมกิจกรรมจากใบลงชื่อ' },
  maxRows: 5000,
  scopeColumn: 'ref',
  columns: [
    { key: 'ref', required: true, type: 'text', max: 11, name: { en: 'Activity reference', th: 'รหัสกิจกรรม' }, help: { en: 'The reference of an open or closed activity, for example AC-7K3M9QX2.', th: 'รหัสกิจกรรมที่เปิดหรือปิดรับแล้ว เช่น AC-7K3M9QX2' }, example: 'AC-7K3M9QX2' },
    { key: 'session', required: true, type: 'text', max: 3, name: { en: 'Session', th: 'รอบ' }, help: { en: 'The session code shown on the activity, for example s1.', th: 'รหัสรอบที่แสดงในกิจกรรม เช่น s1' }, example: 's1' },
    { key: 'student_number', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
  ],
  async prepare(ctx) {
    active(ctx);
    ctx.state.activities = new Map();
    ctx.state.students = new Map();
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const ref = norm(typed.ref).toUpperCase();
    if (!ctx.state.activities.has(ref)) ctx.state.activities.set(ref, R.REF.test(ref) ? await ctx.db.getActivityByRef(ref) : null);
    const a = ctx.state.activities.get(ref);
    if (!a || !['open', 'closed'].includes(a.status)) return { errors: [{ column: 'ref', code: 'unknown_reference' }] };
    if (!svc.rights.manages(ctx.user, a)) return { errors: [{ column: 'ref', code: 'unknown_reference' }] };
    const session = svc.sessionOf(a, norm(typed.session));
    if (!session) return { errors: [{ column: 'session', code: 'unknown_reference' }] };
    if (svc.clock() < R.sessionWindow(session, svc.timezone(), svc.config().checkinWindowMinutes).from) return { errors: [{ column: 'session', code: 'invalid' }] };
    const key = norm(typed.student_number);
    if (!ctx.state.students.has(key)) {
      const u = typeof ctx.db.findUserByLogin === 'function' ? await ctx.db.findUserByLogin(key) : null;
      ctx.state.students.set(key, u && String(u.studentId || '').toLowerCase() === key.toLowerCase() ? u : null);
    }
    const student = ctx.state.students.get(key);
    if (!student) return { errors: [{ column: 'student_number', code: 'unknown_reference' }] };
    if (student.id === ctx.user.id) return { errors: [{ column: 'student_number', code: 'own_request' }] };
    if (!svc.rights.fits(student, a)) return { errors: [{ column: 'student_number', code: 'unknown_reference' }] };
    if (a.signUp === 'required') {
      const seat = await ctx.db.getSignUp({ activityId: a.id, userId: student.id });
      if (!seat || seat.status !== 'signed_up') {
        const known = seat || svc.rights.managesRoot(ctx.user) || svc.rights.homeUnits(student).includes(a.unitId);
        return { errors: [{ column: 'student_number', code: known ? 'invalid' : 'unknown_reference' }] };
      }
    }
    return { value: { activityId: a.id, unitId: a.unitId, sessionId: session.id, userId: student.id } };
  },
  unitsOf: (value) => [value.unitId],
  checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      const key = `${value.activityId}|${value.sessionId}|${value.userId}`;
      if (seen.has(key)) out.push({ line, column: 'student_number', code: 'duplicate_in_file' });
      seen.add(key);
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = active(ctx);
    const status = new Map();
    const errors = [];
    const rows = [];
    for (const { line, value: v } of items) {
      if (!status.has(v.activityId)) status.set(v.activityId, (await ctx.db.getActivity(v.activityId)) || null);
      const a = status.get(v.activityId);
      if (!a || !['open', 'closed'].includes(a.status) || !svc.rights.manages(ctx.user, a)) {
        errors.push({ line, column: 'ref', code: 'invalid' });
        continue;
      }
      if (a.signUp === 'required') {
        const seat = await ctx.db.getSignUp({ activityId: a.id, userId: v.userId });
        if (!seat || seat.status !== 'signed_up') {
          errors.push({ line, column: 'student_number', code: 'invalid' });
          continue;
        }
      }
      rows.push({ activityId: v.activityId, sessionId: v.sessionId, userId: v.userId, method: 'import', by: ctx.user.id, at: svc.nowIso() });
    }
    let added = 0;
    for (let i = 0; i < rows.length; i += PAGE) added += await ctx.db.addCheckins(rows.slice(i, i + PAGE));
    if (added) {
      for (const activityId of new Set(rows.map((r) => r.activityId))) await svc.hoursAfterCheckin(activityId, rows.filter((r) => r.activityId === activityId).map((r) => r.userId), ctx.user.id);
    }
    return { created: added, updated: 0, errors };
  },
  exportRows: () => [],
});

registerType('activity-hours', {
  feature: 'activities',
  enabled: on,
  permission: 'activities.manage',
  name: { en: 'Activity hours', th: 'ชั่วโมงกิจกรรม' },
  maxRows: 1,
  columns: [
    { key: 'student_number', type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
    { key: 'ref_or_claim', type: 'text', max: 60, name: { en: 'Activity or claim', th: 'กิจกรรมหรือคำขอ' }, help: { en: 'The activity reference or the claim code.', th: 'รหัสกิจกรรมหรือรหัสคำขอ' }, example: 'AC-7K3M9QX2' },
    { key: 'category', type: 'text', max: 30, name: { en: 'Category', th: 'ประเภท' }, help: { en: 'The category key.', th: 'รหัสประเภทกิจกรรม' }, example: 'volunteer' },
    { key: 'on', type: 'date', name: { en: 'Date', th: 'วันที่' }, help: { en: 'The date the hours are counted on.', th: 'วันที่นับชั่วโมง' }, example: '2027-02-10' },
    { key: 'term', type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'The term holding the date.', th: 'ภาคเรียนที่ครอบคลุมวันที่' }, example: '2569-2' },
    { key: 'minutes', type: 'int', name: { en: 'Minutes', th: 'นาที' }, help: { en: 'Counted minutes.', th: 'นาทีที่นับ' }, example: '240' },
    { key: 'status', type: 'text', max: 10, name: { en: 'Status', th: 'สถานะ' }, help: { en: 'counted or revoked.', th: 'counted หรือ revoked' }, example: 'counted' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ctx) {
    const svc = serviceOf(ctx);
    const unitIds = svc.unitScope(ctx.user, ['activities.manage']);
    const rows = [];
    const keep = (list, refOf) => list.map((h) => ({ h, ref: refOf(h) }));
    for (let offset = 0; offset < EXPORT_MAX && rows.length < EXPORT_MAX; offset += PAGE) {
      const page = await ctx.db.listActivities({ ...(unitIds ? { unitIds } : {}), limit: PAGE, offset });
      const refs = new Map(page.map((a) => [a.id, a.ref]));
      if (page.length) rows.push(...keep(await allHours(ctx.db, { activityIds: [...refs.keys()] }, EXPORT_MAX - rows.length), (h) => refs.get(h.activityId)));
      if (page.length < PAGE) break;
    }
    for (let offset = 0; offset < EXPORT_MAX && rows.length < EXPORT_MAX; offset += PAGE) {
      const page = await ctx.db.listActivityClaims({ ...(unitIds ? { unitIds } : {}), limit: PAGE, offset });
      if (page.length) rows.push(...keep(await allHours(ctx.db, { claimIds: page.map((c) => c.id) }, EXPORT_MAX - rows.length), (h) => h.claimId));
      if (page.length < PAGE) break;
    }
    const names = new Map();
    const ids = [...new Set(rows.map((r) => r.h.userId))];
    for (let i = 0; i < ids.length; i += PAGE) for (const u of await ctx.db.listUsers({ ids: ids.slice(i, i + PAGE), limit: PAGE })) names.set(u.id, u.studentId || '');
    return rows.slice(0, EXPORT_MAX).map(({ h, ref }) => ({
      student_number: names.get(h.userId) || '', ref_or_claim: ref, category: h.category, on: h.on, term: h.termId || '', minutes: h.minutes, status: h.status,
    }));
  },
});

module.exports = {};
