'use strict';

const { registerType } = require('../imports');
const AR = require('../academics/rules');

const FEATURE = 'examTimetable';
const KINDS = ['midterm', 'final', 'makeup'];
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).exams;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function examsOn(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

function campusOf(ctx, code) {
  const c = norm(code);
  if (!c) return { id: '' };
  const unit = ctx.access.tree().list.find((u) => u.kind === 'campus' && String(u.code).toLowerCase() === c.toLowerCase());
  return unit ? { id: unit.id } : null;
}

const currentSlot = async (ctx, sectionId, kind) => (await ctx.db.listExamSlots({ sectionIds: [sectionId], kind, status: ['draft', 'published'], limit: 5 }))[0] || null;

registerType('exam-slots', {
  feature: FEATURE,
  enabled: examsOn,
  permission: 'exams.manage',
  name: { en: 'Exam slots', th: 'รายการสอบ' },
  maxRows: 5000,
  hiddenIds: ['section_id'],
  columns: [
    { key: 'term_id', required: true, type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, for example 2569-1.', th: 'ปีและรหัสภาค เช่น 2569-1' }, example: '2569-1' },
    { key: 'section_id', required: true, type: 'text', max: 80, name: { en: 'Section ID', th: 'รหัสกลุ่มเรียน' }, help: { en: 'The section as term|course|section.', th: 'กลุ่มเรียนแบบ ภาค|รายวิชา|กลุ่ม' }, example: '2569-1|CS101|01' },
    { key: 'kind', required: true, type: 'enum', enum: ['midterm', 'final'], name: { en: 'Exam', th: 'การสอบ' }, help: { en: 'midterm or final.', th: 'midterm หรือ final' }, example: 'final' },
    { key: 'date', required: true, type: 'date', name: { en: 'Date', th: 'วันที่' }, help: { en: 'YYYY-MM-DD.', th: 'ปปปป-ดด-วว (ค.ศ.)' }, example: '2026-12-14' },
    { key: 'start', required: true, type: 'text', max: 5, name: { en: 'Start', th: 'เริ่ม' }, help: { en: 'HH:MM, 24 hours.', th: 'ชช:นน แบบ 24 ชั่วโมง' }, example: '09:00' },
    { key: 'end', required: true, type: 'text', max: 5, name: { en: 'End', th: 'สิ้นสุด' }, help: { en: 'HH:MM, 24 hours.', th: 'ชช:นน แบบ 24 ชั่วโมง' }, example: '12:00' },
    { key: 'room', required: true, type: 'text', max: 40, name: { en: 'Room', th: 'ห้อง' }, help: { en: 'One row per room of the same exam.', th: 'หนึ่งแถวต่อหนึ่งห้องของการสอบเดียวกัน' }, example: '301' },
    { key: 'building', type: 'text', max: 40, name: { en: 'Building', th: 'อาคาร' }, help: { en: 'The building of the room.', th: 'อาคารของห้อง' }, example: 'A' },
    { key: 'campus_code', type: 'text', max: 40, name: { en: 'Campus code', th: 'รหัสวิทยาเขต' }, help: { en: 'The code of a campus in the organisation.', th: 'รหัสวิทยาเขตในโครงสร้างองค์กร' }, example: '' },
    { key: 'capacity', required: true, type: 'int', name: { en: 'Seats', th: 'จำนวนที่นั่ง' }, help: { en: 'From 1 to 2000.', th: 'ตั้งแต่ 1 ถึง 2000' }, example: '40' },
  ],
  async parseRow(typed, ctx) {
    const termId = norm(typed.term_id);
    if (!AR.TERM_ID.test(termId)) return { errors: [{ column: 'term_id', code: 'invalid' }] };
    const section = await ctx.db.getSection(norm(typed.section_id));
    if (!section) return { errors: [{ column: 'section_id', code: 'unknown_reference' }] };
    if (!serviceOf(ctx).can(ctx.user, 'exams.manage', { unitId: section.unitId || null })) return { errors: [{ column: 'section_id', code: 'out_of_scope' }] };
    if (section.termId !== termId) return { errors: [{ column: 'section_id', code: 'unknown_reference', own: true }] };
    const kind = norm(typed.kind);
    if (!KINDS.includes(kind) || kind === 'makeup') return { errors: [{ column: 'kind', code: 'invalid' }] };
    const start = norm(typed.start);
    const end = norm(typed.end);
    if (!TIME.test(start)) return { errors: [{ column: 'start', code: 'invalid' }] };
    if (!TIME.test(end) || end <= start) return { errors: [{ column: 'end', code: 'invalid' }] };
    const capacity = Number(typed.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 2000) return { errors: [{ column: 'capacity', code: 'invalid' }] };
    const campus = campusOf(ctx, typed.campus_code);
    if (!campus) return { errors: [{ column: 'campus_code', code: 'unknown_reference' }] };
    return { value: { sectionId: section.id, kind, date: String(typed.date), start, end, room: { room: norm(typed.room), building: norm(typed.building), campusId: campus.id, capacity, assist: false } } };
  },
  async checkAll(items, ctx) {
    const seen = new Map();
    const rooms = new Map();
    const errors = [];
    for (const { line, value } of items) {
      const key = `${value.sectionId}|${value.kind}`;
      const first = seen.get(key);
      if (first && (first.date !== value.date || first.start !== value.start || first.end !== value.end)) errors.push({ line, column: 'date', code: 'duplicate' });
      if (!first) seen.set(key, value);
      const names = rooms.get(key) || new Set();
      if (names.has(value.room.room)) errors.push({ line, column: 'room', code: 'duplicate' });
      else if (names.size >= 10) errors.push({ line, column: 'room', code: 'invalid' });
      names.add(value.room.room);
      rooms.set(key, names);
    }
    const checked = new Set();
    for (const { line, value } of items) {
      const key = `${value.sectionId}|${value.kind}`;
      if (checked.has(key)) continue;
      checked.add(key);
      const have = await currentSlot(ctx, value.sectionId, value.kind);
      if (have && have.batchId && (await ctx.db.getExamBatch(have.batchId) || {}).status === 'pending') errors.push({ line, column: 'section_id', code: 'slot_in_batch' });
    }
    return errors;
  },
  summarize: (values) => ({ create: new Set(values.map((v) => `${v.sectionId}|${v.kind}`)).size, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    const groups = new Map();
    for (const { value } of items) {
      const key = `${value.sectionId}|${value.kind}`;
      if (!groups.has(key)) groups.set(key, { ...value, rooms: [] });
      groups.get(key).rooms.push(value.room);
    }
    let created = 0;
    let updated = 0;
    for (const g of groups.values()) {
      const body = { kind: g.kind, date: g.date, start: g.start, end: g.end, rooms: g.rooms.slice(0, 10) };
      const have = await currentSlot(ctx, g.sectionId, g.kind);
      if (have) {
        await svc.updateSlot(ctx.user, have.id, { ...body, kind: undefined, version: have.version });
        updated += 1;
      } else {
        await svc.createSlot(ctx.user, { sectionId: g.sectionId, ...body });
        created += 1;
      }
    }
    return { created, updated };
  },
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const termId = norm(query && typeof query.get === 'function' ? query.get('termId') : '');
    const unitIds = svc.scopeOf(ctx.user, ['exams.manage']);
    if (!AR.TERM_ID.test(termId) || (unitIds && !unitIds.length)) return [];
    const rows = [];
    const tree = ctx.access.tree();
    for (const s of await ctx.db.listExamSlots({ termId, live: true, ...(unitIds ? { unitIds } : {}), limit: 5000 })) {
      if (!s.published || s.kind === 'makeup') continue;
      for (const r of s.published.rooms || []) {
        const campus = r.campusId && tree.byId.has(r.campusId) ? tree.byId.get(r.campusId).code : '';
        rows.push({ term_id: s.termId, section_id: s.sectionId, kind: s.kind, date: s.published.date, start: s.published.start, end: s.published.end, room: r.room, building: r.building || '', campus_code: campus, capacity: r.capacity });
      }
    }
    return rows;
  },
});

registerType('exam-timetable', {
  feature: FEATURE,
  enabled: examsOn,
  permission: 'exams.manage',
  name: { en: 'Published exam timetable', th: 'ตารางสอบที่ประกาศแล้ว' },
  maxRows: 1,
  columns: [
    { key: 'term_id', type: 'text', max: 13, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code.', th: 'ปีและรหัสภาค' }, example: '2569-1' },
    { key: 'section_id', type: 'text', max: 80, name: { en: 'Section ID', th: 'รหัสกลุ่มเรียน' }, help: { en: 'The section.', th: 'กลุ่มเรียน' }, example: '2569-1|CS101|01' },
    { key: 'kind', type: 'text', max: 10, name: { en: 'Exam', th: 'การสอบ' }, help: { en: 'midterm, final or makeup.', th: 'midterm final หรือ makeup' }, example: 'final' },
    { key: 'date', type: 'text', max: 10, name: { en: 'Date', th: 'วันที่' }, help: { en: 'YYYY-MM-DD.', th: 'ปปปป-ดด-วว' }, example: '2026-12-14' },
    { key: 'start', type: 'text', max: 5, name: { en: 'Start', th: 'เริ่ม' }, help: { en: 'HH:MM.', th: 'ชช:นน' }, example: '09:00' },
    { key: 'end', type: 'text', max: 5, name: { en: 'End', th: 'สิ้นสุด' }, help: { en: 'HH:MM.', th: 'ชช:นน' }, example: '12:00' },
    { key: 'rooms', type: 'text', max: 400, name: { en: 'Rooms', th: 'ห้อง' }, help: { en: 'Rooms with their seats.', th: 'ห้องพร้อมจำนวนที่นั่ง' }, example: 'A 301 (40)' },
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const termId = norm(query && typeof query.get === 'function' ? query.get('termId') : '');
    const unitIds = svc.scopeOf(ctx.user, ['exams.manage']);
    if (!AR.TERM_ID.test(termId) || (unitIds && !unitIds.length)) return [];
    return (await ctx.db.listExamSlots({ termId, live: true, ...(unitIds ? { unitIds } : {}), limit: 5000 })).filter((s) => s.published).map((s) => ({
      term_id: s.termId, section_id: s.sectionId, kind: s.kind, date: s.published.date, start: s.published.start, end: s.published.end,
      rooms: (s.published.rooms || []).map((r) => `${r.building ? `${r.building} ` : ''}${r.room} (${r.capacity})`).join('; '),
    }));
  },
});

module.exports = { FEATURE };
