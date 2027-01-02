'use strict';

const crypto = require('node:crypto');
const { registerType } = require('../imports');
const R = require('./rules');
const enrolmentHistory = require('../registration/history');
const guards = require('./section-guards');
const { currentTermId } = require('./index');
const { requiredLang, enabled } = require('../languages');

const FEATURE = 'academics';
const PERMISSION = 'academics.manage';
const VIEW_PERMISSION = 'academics.view';
const FIELD_CODES = { unknown: 'unknown_reference', before_start: 'before_start', credits_differ: 'credits_differ', self: 'prerequisite_cycle', cycle: 'prerequisite_cycle', name_required: 'required', below_categories: 'invalid', overlap: 'invalid', unknown_category: 'unknown_reference' };

const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const reason = (code) => FIELD_CODES[String(code).split(':')[0]] || (String(code).startsWith('unknown') ? 'unknown_reference' : ['required', 'invalid', 'too_many'].includes(code) ? code : 'invalid');

const mainColumn = (base, ctx) => `${base}_${requiredLang(ctx && ctx.settings)}`;

function fieldErrors(err, columns, ctx) {
  if (!err || !err.fields) throw err;
  return Object.entries(err.fields).map(([field, code]) => {
    const column = String(columns[field] || '');
    return { column: column.endsWith('_*') ? mainColumn(column.slice(0, -2), ctx) : column, code: reason(code) };
  });
}

function prepareUnits(ctx) {
  const tree = ctx.access.tree();
  const loaded = ctx.access.loaded();
  ctx.state.tree = tree;
  ctx.state.unitByCode = new Map(loaded ? tree.list.map((u) => [u.code, u]) : []);
  ctx.state.codeOf = (id) => (id && tree.byId.has(id) ? tree.byId.get(id).code : '');
  ctx.state.canManage = (unitId) => ctx.access.can(ctx.user, PERMISSION, { unitId: unitId || tree.rootId });
  ctx.state.canRead = (unitId) => ctx.state.canManage(unitId) || ctx.access.can(ctx.user, VIEW_PERMISSION, { unitId: unitId || tree.rootId });
}

function unitFrom(code, ctx) {
  const c = norm(code).toLowerCase();
  if (!c) return { id: null };
  const u = ctx.state.unitByCode.get(c);
  if (!u) return { error: 'unknown_reference' };
  return { id: u.id === ctx.state.tree.rootId ? null : u.id };
}

function hiddenBy(raw, current, ctx) {
  const unit = unitFrom(raw.unit_code, ctx);
  return [...(current ? [current.unitId] : []), ...(unit.error ? [] : [unit.id])].some((id) => !ctx.state.canRead(id));
}

const sectionKey = (row) => `${norm(row.term_id)}|${norm(row.course_code).toUpperCase()}|${norm(row.section)}`;

function scheduleOptions(ctx) {
  const campuses = new Map([...ctx.state.unitByCode].filter(([, u]) => u.kind === 'campus').map(([code, u]) => [code, u.id]));
  return { campusOf: (code) => campuses.get(String(code).toLowerCase()) || '', codeOf: ctx.state.codeOf };
}

const YES = new Set(['true', 'yes', 'y', '1', 'ใช่', 'จริง']);
const pair = (en, th) => ({ en: norm(en), th: norm(th) });

async function noteClosedTerms(ctx, terms) {
  ctx.state.closed = new Set((terms || await ctx.db.listTerms()).filter((t) => t.status === 'closed').map((t) => t.id));
}

const TERM_COLUMNS = [
  { key: 'year', required: true, type: 'int', name: { en: 'Year', th: 'ปีการศึกษา' }, help: { en: 'The academic year, written in the era chosen in the settings (2569 or 2026).', th: 'ปีการศึกษา ตามรูปแบบปีที่ตั้งไว้ (2569 หรือ 2026)' }, example: '2569' },
  { key: 'code', required: true, type: 'text', max: 8, name: { en: 'Term code', th: 'รหัสภาค' }, help: { en: '1, 2, summer, q1 and so on: lower-case letters and digits. Year and code together name the term (2569-1).', th: '1, 2, summer, q1 เป็นต้น ใช้อักษรอังกฤษตัวเล็กและตัวเลข ปีกับรหัสภาครวมกันเป็นชื่อภาค (2569-1)' }, example: '1' },
  { key: 'name_en', lang: 'en', required: true, type: 'text', max: 160, name: { en: 'Name in English', th: 'ชื่อภาษาอังกฤษ' }, help: { en: 'For example Semester 1/2569.', th: 'เช่น Semester 1/2569' }, example: 'Semester 1/2569' },
  { key: 'name_th', lang: 'th', required: true, type: 'text', max: 160, name: { en: 'Name in Thai', th: 'ชื่อภาษาไทย' }, help: { en: 'For example ภาคเรียนที่ 1/2569.', th: 'เช่น ภาคเรียนที่ 1/2569' }, example: 'ภาคเรียนที่ 1/2569' },
  { key: 'kind', type: 'enum', enum: R.TERM_KINDS, name: { en: 'Kind', th: 'ประเภท' }, help: { en: 'regular or summer. Empty means regular.', th: 'regular (ภาคปกติ) หรือ summer (ภาคฤดูร้อน) ว่าง = ภาคปกติ' }, example: 'regular' },
  { key: 'starts_on', required: true, type: 'date', name: { en: 'First day', th: 'วันเริ่มภาค' }, help: { en: 'YYYY-MM-DD.', th: 'YYYY-MM-DD (ค.ศ.)' }, example: '2026-06-15' },
  { key: 'ends_on', required: true, type: 'date', name: { en: 'Last day', th: 'วันสิ้นสุดภาค' }, help: { en: 'YYYY-MM-DD, not before the first day.', th: 'YYYY-MM-DD (ค.ศ.) ไม่ก่อนวันเริ่มภาค' }, example: '2026-10-20' },
  { key: 'status', type: 'enum', enum: R.TERM_STATUSES, name: { en: 'Stage', th: 'สถานะ' }, help: { en: 'planning, registration, teaching, grading or closed. Empty means planning.', th: 'planning (วางแผน), registration (เปิดลงทะเบียน), teaching (ระหว่างเรียน), grading (ส่งเกรด) หรือ closed (ปิดภาค) ว่าง = วางแผน' }, example: 'planning' },
];
const TERM_FIELDS = { year: 'year', code: 'code', name: 'name_*', kind: 'kind', status: 'status', startsOn: 'starts_on', endsOn: 'ends_on' };

const termRow = (t) => ({
  year: t.year, code: t.code, name_en: t.name.en || '', name_th: t.name.th || '', kind: t.kind, starts_on: t.startsOn || '', ends_on: t.endsOn || '', status: t.status,
});

async function realSection(ctx) {
  prepareUnits(ctx);
  const termId = await currentTermId(ctx.db, ctx.settings);
  const found = termId ? (await ctx.db.listSections({ termId, unitIds: ctx.access.scopeUnits(ctx.user, PERMISSION), limit: 1 }))[0] : null;
  if (found) return { termId, section: found };
  const [course] = await ctx.db.listCourses({ active: true, unitIds: ctx.access.scopeUnits(ctx.user, PERMISSION), limit: 1 });
  return { termId, courseCode: course ? course.code : '' };
}

const placeOf = ({ termId, courseCode }) => ({ ...(termId ? { term_id: termId } : {}), ...(courseCode ? { course_code: courseCode } : {}) });

registerType('terms', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Terms', th: 'ภาคเรียน' },
  maxRows: 500,
  columns: TERM_COLUMNS,
  scopeColumn: 'code',
  unitsOf: () => [null],
  async prepare(ctx) {
    prepareUnits(ctx);
    ctx.state.terms = new Map((await ctx.db.listTerms()).map((t) => [t.id, t]));
  },
  isHidden: () => false,
  currentRow(raw, ctx) {
    const t = ctx.state.terms.get(`${norm(raw.year)}-${norm(raw.code).toLowerCase()}`);
    return t ? { name_en: t.name.en || '', name_th: t.name.th || '' } : null;
  },
  isUnchanged(raw, ctx) {
    const t = ctx.state.terms.get(`${norm(raw.year)}-${norm(raw.code).toLowerCase()}`);
    return Boolean(t) && norm(raw.name_en) === (t.name.en || '') && norm(raw.name_th) === (t.name.th || '') && (norm(raw.kind) || 'regular') === t.kind
      && norm(raw.starts_on) === (t.startsOn || '') && norm(raw.ends_on) === (t.endsOn || '') && (norm(raw.status) || 'planning') === t.status;
  },
  parseRow(typed, ctx) {
    if (!ctx.state.canManage(null)) return { errors: [{ column: 'code', code: 'out_of_scope' }] };
    try {
      return { value: R.readTerm({ year: typed.year, code: typed.code, name: pair(typed.name_en, typed.name_th), kind: typed.kind, status: typed.status, startsOn: typed.starts_on, endsOn: typed.ends_on }, { settings: ctx.settings }) };
    } catch (err) {
      return { errors: fieldErrors(err, TERM_FIELDS, ctx) };
    }
  },
  checkAll(items, ctx) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (seen.has(value.id)) out.push({ line, column: 'code', code: 'duplicate_in_file' });
      seen.add(value.id);
      const current = ctx.state.terms.get(value.id);
      if (current && current.status === 'closed' && value.status === 'closed') out.push({ line, column: 'status', code: 'term_closed' });
    }
    return out;
  },
  summarize: (values, ctx) => {
    const update = values.filter((v) => ctx.state.terms.has(v.id)).length;
    return { create: values.length - update, update };
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      const current = ctx.state.terms.get(value.id);
      await ctx.db.saveTerm({ ...value, importedAt: current ? current.importedAt || null : null });
      if (current) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  change: (value, ctx) => {
    const now = ctx.state.terms.get(value.id);
    return { before: now ? termRow(now) : null, after: termRow(value), label: value.id };
  },
  exportRows: async (ctx) => (await ctx.db.listTerms()).map(termRow),
});

const EVENT_COLUMNS = [
  { key: 'id', type: 'text', max: 40, name: { en: 'Event id', th: 'รหัสรายการ' }, help: { en: 'Leave empty for a new date. A file you exported keeps the id, so importing it again changes those dates instead of adding them twice.', th: 'เว้นว่างสำหรับรายการใหม่ ไฟล์ที่ส่งออกจะมีรหัสนี้ นำเข้ากลับจึงเป็นการแก้ไข ไม่ใช่เพิ่มซ้ำ' }, example: '' },
  { key: 'term_id', required: true, type: 'text', max: 20, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, such as 2569-1.', th: 'ปีและรหัสภาค เช่น 2569-1' }, example: '2569-1' },
  { key: 'kind', required: true, type: 'enum', enum: R.EVENT_KINDS, name: { en: 'Kind of date', th: 'ประเภทวัน' }, help: { en: 'registration, add_drop, withdraw, classes, midterm, final, grade_submission, grade_release, holiday or other.', th: 'registration (ลงทะเบียน), add_drop (เพิ่ม-ถอน), withdraw (ถอนรายวิชา), classes (เปิดเรียน), midterm (สอบกลางภาค), final (สอบปลายภาค), grade_submission (ส่งเกรด), grade_release (ประกาศเกรด), holiday (วันหยุด) หรือ other (อื่น ๆ)' }, example: 'registration' },
  { key: 'name_en', lang: 'en', type: 'text', max: 160, name: { en: 'Name in English', th: 'ชื่อภาษาอังกฤษ' }, help: { en: 'Needed for "other" (in English while English is on); otherwise the kind is shown.', th: 'ต้องกรอกเมื่อเป็น other (เป็นภาษาอังกฤษเมื่อเปิดใช้ภาษาอังกฤษ) นอกนั้นแสดงตามประเภท' }, example: 'Registration' },
  { key: 'name_th', lang: 'th', type: 'text', max: 160, name: { en: 'Name in Thai', th: 'ชื่อภาษาไทย' }, help: { en: 'The Thai name.', th: 'ชื่อภาษาไทย' }, example: 'ลงทะเบียนเรียน' },
  { key: 'starts_on', required: true, type: 'date', name: { en: 'First day', th: 'วันเริ่ม' }, help: { en: 'YYYY-MM-DD.', th: 'YYYY-MM-DD (ค.ศ.)' }, example: '2026-06-01' },
  { key: 'ends_on', required: true, type: 'date', name: { en: 'Last day', th: 'วันสิ้นสุด' }, help: { en: 'YYYY-MM-DD, not before the first day.', th: 'YYYY-MM-DD (ค.ศ.) ไม่ก่อนวันเริ่ม' }, example: '2026-06-10' },
  { key: 'unit_code', type: 'text', max: 30, name: { en: 'Unit code', th: 'รหัสหน่วยงาน' }, help: { en: 'Only for one faculty or department. Empty means the whole university.', th: 'เฉพาะคณะหรือสาขาเดียว ว่าง = ทั้งมหาวิทยาลัย' }, example: '' },
];
const EVENT_FIELDS = { termId: 'term_id', kind: 'kind', name: 'name_*', startsOn: 'starts_on', endsOn: 'ends_on', unitId: 'unit_code' };
function sameEvent(raw, ctx) {
  const unit = unitFrom(raw.unit_code, ctx);
  if (unit.error) return null;
  const absent = ctx.state.keptColumns || new Set();
  const langs = enabled(ctx.settings).filter((l) => !absent.has(`name_${l}`));
  return [...ctx.state.events.values()].find((e) => e.termId === norm(raw.term_id) && e.kind === norm(raw.kind) && (e.unitId || null) === (unit.id || null)
    && e.startsOn === norm(raw.starts_on) && e.endsOn === norm(raw.ends_on) && langs.every((l) => norm(raw[`name_${l}`]) === norm(e.name[l]))) || null;
}

const eventRow = (e, ctx) => ({
  id: e.id, term_id: e.termId, kind: e.kind, name_en: e.name.en || '', name_th: e.name.th || '', starts_on: e.startsOn, ends_on: e.endsOn, unit_code: ctx.state.codeOf(e.unitId),
});

const eventKey = (e) => [e.termId, e.kind, e.unitId || '', e.startsOn, e.endsOn, (e.name && e.name.en) || '', (e.name && e.name.th) || ''].join('|');

registerType('calendar-events', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Academic calendar', th: 'ปฏิทินการศึกษา' },
  maxRows: 2000,
  columns: EVENT_COLUMNS,
  scopeColumn: 'unit_code',
  hiddenIds: ['id'],
  unitsOf: (value, ctx) => [value.unitId || null, ...(value.id && ctx.state.events.has(value.id) ? [ctx.state.events.get(value.id).unitId || null] : [])],
  async prepare(ctx) {
    prepareUnits(ctx);
    const terms = await ctx.db.listTerms();
    ctx.state.termIds = new Set(terms.map((t) => t.id));
    await noteClosedTerms(ctx, terms);
    const events = await ctx.db.listCalendarEvents({});
    ctx.state.events = new Map(events.map((e) => [e.id, e]));
    ctx.state.keys = new Set(events.map(eventKey));
  },
  isHidden: (raw, ctx) => hiddenBy(raw, ctx.state.events.get(norm(raw.id)), ctx),
  parseRow(typed, ctx) {
    const unit = unitFrom(typed.unit_code, ctx);
    if (unit.error) return { errors: [{ column: 'unit_code', code: unit.error }] };
    let event;
    try {
      event = R.readEvent({ termId: typed.term_id, kind: typed.kind, name: pair(typed.name_en, typed.name_th), startsOn: typed.starts_on, endsOn: typed.ends_on, unitId: unit.id || '' }, { settings: ctx.settings, tree: ctx.state.tree, termIds: ctx.state.termIds });
    } catch (err) {
      return { errors: fieldErrors(err, EVENT_FIELDS, ctx) };
    }
    const id = norm(typed.id);
    const current = id ? ctx.state.events.get(id) : null;
    if (id && !current) return { errors: [{ column: 'id', code: 'not_found' }] };
    if (!ctx.state.canManage(event.unitId) || (current && !ctx.state.canManage(current.unitId))) return { errors: [{ column: 'unit_code', code: 'out_of_scope' }] };
    return { value: { ...event, id: id || '' } };
  },
  currentRow(raw, ctx) {
    const e = norm(raw.id) ? ctx.state.events.get(norm(raw.id)) : sameEvent(raw, ctx);
    return e ? { name_en: e.name.en || '', name_th: e.name.th || '' } : null;
  },
  isUnchanged(raw, ctx) {
    const unit = unitFrom(raw.unit_code, ctx);
    if (unit.error) return false;
    const key = eventKey({ termId: norm(raw.term_id), kind: norm(raw.kind), unitId: unit.id, startsOn: norm(raw.starts_on), endsOn: norm(raw.ends_on), name: pair(raw.name_en, raw.name_th) });
    const id = norm(raw.id);
    return id ? Boolean(ctx.state.events.get(id)) && eventKey(ctx.state.events.get(id)) === key : ctx.state.keys.has(key);
  },
  checkAll(items, ctx) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      const key = value.id || eventKey(value);
      if (seen.has(key)) out.push({ line, column: value.id ? 'id' : 'kind', code: 'duplicate_in_file' });
      seen.add(key);
      const before = value.id ? ctx.state.events.get(value.id) : null;
      if (ctx.state.closed.has(value.termId) || (before && ctx.state.closed.has(before.termId))) out.push({ line, column: 'term_id', code: 'term_closed' });
    }
    return out;
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      await ctx.db.saveCalendarEvent({ ...value, id: value.id || `ev_${crypto.randomBytes(8).toString('hex')}` });
      if (value.id) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  change(value, ctx) {
    const now = value.id ? ctx.state.events.get(value.id) : null;
    return { before: now ? eventRow(now, ctx) : null, after: eventRow(value, ctx), label: value.id };
  },
  async examples(ctx) {
    prepareUnits(ctx);
    const termId = await currentTermId(ctx.db, ctx.settings);
    if (!termId) return {};
    const now = (await ctx.db.listCalendarEvents({ termId })).find((e) => ctx.state.canManage(e.unitId));
    return now ? eventRow(now, ctx) : { term_id: termId };
  },
  async exportRows(ctx) {
    prepareUnits(ctx);
    return (await ctx.db.listCalendarEvents({})).filter((e) => ctx.state.canManage(e.unitId) || ctx.access.can(ctx.user, 'academics.view', { unitId: e.unitId || ctx.state.tree.rootId })).map((e) => eventRow(e, ctx));
  },
});

const COURSE_COLUMNS = [
  { key: 'code', required: true, type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'Capital letters, digits and -. An existing code changes that course.', th: 'อักษรอังกฤษตัวใหญ่ ตัวเลข และ - รหัสที่มีอยู่แล้วคือการแก้ไขวิชานั้น' }, example: 'CS101' },
  { key: 'name_en', lang: 'en', required: true, type: 'text', max: 160, name: { en: 'Name in English', th: 'ชื่อภาษาอังกฤษ' }, help: { en: 'The English name. Needed while English is on.', th: 'ชื่อภาษาอังกฤษ ต้องกรอกเมื่อเปิดใช้ภาษาอังกฤษ' }, example: 'Introduction to Programming' },
  { key: 'name_th', lang: 'th', required: true, type: 'text', max: 160, name: { en: 'Name in Thai', th: 'ชื่อภาษาไทย' }, help: { en: 'The Thai name.', th: 'ชื่อภาษาไทย' }, example: 'การเขียนโปรแกรมเบื้องต้น' },
  { key: 'credits', required: true, type: 'number', name: { en: 'Credits', th: 'หน่วยกิต' }, help: { en: 'A number such as 3 or 1.5.', th: 'ตัวเลข เช่น 3 หรือ 1.5' }, example: '3' },
  { key: 'credit_pattern', type: 'text', max: 20, name: { en: 'Credit pattern', th: 'รูปแบบหน่วยกิต' }, help: { en: 'Such as 3(2-2-5): credits (lecture-practice-self study hours). The first number must equal the credits.', th: 'เช่น 3(2-2-5) คือ หน่วยกิต(ชั่วโมงบรรยาย-ปฏิบัติ-ศึกษาด้วยตนเอง) ตัวเลขแรกต้องเท่ากับหน่วยกิต' }, example: '3(2-2-5)' },
  { key: 'unit_code', type: 'text', max: 30, name: { en: 'Unit code', th: 'รหัสหน่วยงาน' }, help: { en: 'The faculty or department that owns the course. Empty means the whole university.', th: 'คณะหรือสาขาที่ดูแลวิชา ว่าง = ทั้งมหาวิทยาลัย' }, example: '' },
  { key: 'prerequisites', type: 'text', max: 400, name: { en: 'Courses needed first', th: 'วิชาบังคับก่อน' }, help: { en: 'Course codes separated by spaces or ;. Each must already exist or be in this file. All must be passed first.', th: 'รหัสวิชาคั่นด้วยเว้นวรรคหรือ ; ต้องมีอยู่แล้วหรืออยู่ในไฟล์นี้ ต้องผ่านทุกวิชาก่อน' }, example: '' },
  { key: 'description_en', lang: 'en', type: 'text', max: 2000, name: { en: 'Description in English', th: 'คำอธิบายภาษาอังกฤษ' }, help: { en: 'Optional.', th: 'ไม่บังคับ' }, example: '' },
  { key: 'description_th', lang: 'th', type: 'text', max: 2000, name: { en: 'Description in Thai', th: 'คำอธิบายภาษาไทย' }, help: { en: 'Optional.', th: 'ไม่บังคับ' }, example: '' },
  { key: 'active', type: 'bool', name: { en: 'In use', th: 'ใช้งาน' }, help: { en: 'true or empty = offered; false = no longer offered (kept).', th: 'true หรือว่าง = เปิดสอน · false = ไม่เปิดสอนแล้ว (ข้อมูลยังอยู่)' }, example: 'true' },
];
const COURSE_FIELDS = { code: 'code', name: 'name_*', credits: 'credits', creditPattern: 'credit_pattern', unitId: 'unit_code', prerequisites: 'prerequisites', description: 'description_*' };

function courseRow(c, codeOf) {
  return {
    code: c.code, name_en: c.name.en || '', name_th: c.name.th || '', credits: String(c.credits), credit_pattern: c.creditPattern || '', unit_code: codeOf(c.unitId),
    prerequisites: (c.prerequisites || []).join(' '), description_en: (c.description && c.description.en) || '', description_th: (c.description && c.description.th) || '',
    active: c.active !== false ? 'true' : 'false',
  };
}

registerType('courses', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Courses', th: 'รายวิชา' },
  maxRows: 10000,
  columns: COURSE_COLUMNS,
  scopeColumn: 'unit_code',
  unitsOf: (value, ctx) => [value.unitId || null, ...(ctx.state.courses.has(value.code) ? [ctx.state.courses.get(value.code).unitId || null] : [])],
  async prepare(ctx) {
    prepareUnits(ctx);
    ctx.state.courses = new Map((await ctx.db.listCourses({ limit: 1000000 })).map((c) => [c.code, c]));
  },
  isHidden: (raw, ctx) => hiddenBy(raw, ctx.state.courses.get(norm(raw.code).toUpperCase()), ctx),
  currentRow(raw, ctx) {
    const c = ctx.state.courses.get(norm(raw.code).toUpperCase());
    return c ? courseRow(c, ctx.state.codeOf) : null;
  },
  isUnchanged(raw, ctx) {
    const c = ctx.state.courses.get(norm(raw.code).toUpperCase());
    if (!c) return false;
    const now = courseRow(c, ctx.state.codeOf);
    const active = norm(raw.active).toLowerCase();
    return ['name_en', 'name_th', 'credit_pattern', 'description_en', 'description_th'].every((k) => norm(raw[k]) === norm(now[k]))
      && Number(norm(raw.credits)) === c.credits && norm(raw.unit_code).toLowerCase() === now.unit_code
      && R.codeList(raw.prerequisites, 50).join(' ') === now.prerequisites
      && (active === '' || ['true', 'yes', 'y', '1', 'ใช่', 'จริง'].includes(active)) === (c.active !== false);
  },
  parseRow(typed, ctx) {
    const unit = unitFrom(typed.unit_code, ctx);
    if (unit.error) return { errors: [{ column: 'unit_code', code: unit.error }] };
    let course;
    try {
      course = R.readCourse({
        code: typed.code, name: pair(typed.name_en, typed.name_th), credits: typed.credits, creditPattern: typed.credit_pattern, unitId: unit.id || '',
        prerequisites: typed.prerequisites, description: pair(typed.description_en, typed.description_th), active: typed.active !== false,
      }, { settings: ctx.settings, tree: ctx.state.tree });
    } catch (err) {
      return { errors: fieldErrors(err, COURSE_FIELDS, ctx) };
    }
    const current = ctx.state.courses.get(course.code);
    for (const [l, words] of Object.entries((current && current.description) || {})) {
      if (l in course.description && norm(course.description[l]) === norm(words)) course.description[l] = words;
    }
    if (!ctx.state.canManage(course.unitId) || (current && !ctx.state.canManage(current.unitId))) return { errors: [{ column: 'unit_code', code: 'out_of_scope' }] };
    return { value: course };
  },
  checkAll(items, ctx) {
    const out = [];
    const inFile = new Map();
    for (const { line, value } of items) {
      if (inFile.has(value.code)) out.push({ line, column: 'code', code: 'duplicate_in_file' });
      else inFile.set(value.code, value);
    }
    const lookup = (code) => inFile.get(code) || ctx.state.courses.get(code) || null;
    for (const { line, value } of items) {
      if (value.prerequisites.some((p) => !lookup(p))) {
        out.push({ line, column: 'prerequisites', code: 'unknown_reference' });
        continue;
      }
      const seen = new Set();
      const stack = [...value.prerequisites];
      while (stack.length) {
        const code = stack.pop();
        if (code === value.code) {
          out.push({ line, column: 'prerequisites', code: 'prerequisite_cycle' });
          break;
        }
        if (seen.has(code)) continue;
        seen.add(code);
        const c = lookup(code);
        if (c) stack.push(...(c.prerequisites || []));
      }
    }
    return out;
  },
  summarize: (values, ctx) => {
    const update = values.filter((v) => ctx.state.courses.has(v.code)).length;
    return { create: values.length - update, update };
  },
  change(value, ctx) {
    const now = ctx.state.courses.get(value.code);
    return { before: now ? courseRow(now, ctx.state.codeOf) : null, after: courseRow(value, ctx.state.codeOf), label: value.code };
  },
  async warnings(items, ctx) {
    const closing = items.filter(({ value }) => value.active === false && ctx.state.courses.has(value.code) && ctx.state.courses.get(value.code).active !== false);
    if (!closing.length) return [];
    const open = new Map();
    const terms = new Set((await ctx.db.listTerms()).filter((t) => t.status !== 'closed').map((t) => t.id));
    for (const s of await ctx.db.listSections({ limit: 1000000 })) if (terms.has(s.termId)) open.set(s.courseCode, (open.get(s.courseCode) || 0) + 1);
    return closing.filter(({ value }) => open.has(value.code)).map(({ line, value }) => ({ line, code: 'course_has_sections', value: String(open.get(value.code)) }));
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      const current = ctx.state.courses.get(value.code);
      await ctx.db.saveCourse(current ? { ...value, faculty: current.faculty || '' } : value);
      if (current) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  async exportRows(ctx) {
    prepareUnits(ctx);
    const scope = scopeOf(ctx);
    return (await ctx.db.listCourses({ unitIds: scope, limit: 1000000 })).map((c) => courseRow(c, ctx.state.codeOf));
  },
});

function scopeOf(ctx) {
  const lists = ['academics.manage', 'academics.view'].filter((p) => ctx.access.can(ctx.user, p)).map((p) => ctx.access.scopeUnits(ctx.user, p));
  if (lists.some((l) => l === null)) return null;
  return [...new Set(lists.flat())];
}

const CURRICULUM_COLUMNS = [
  { key: 'code', required: true, type: 'text', max: 40, name: { en: 'Curriculum code', th: 'รหัสหลักสูตร' }, help: { en: 'One row for each course in the curriculum; rows with the same code are one curriculum. An existing code is replaced by the rows in this file.', th: 'หนึ่งแถวต่อหนึ่งวิชาในหลักสูตร แถวที่รหัสเดียวกันคือหลักสูตรเดียวกัน รหัสที่มีอยู่แล้วจะถูกแทนด้วยแถวในไฟล์นี้' }, example: 'CS-2565' },
  { key: 'name_en', lang: 'en', required: true, type: 'text', max: 160, name: { en: 'Name in English', th: 'ชื่อภาษาอังกฤษ' }, help: { en: 'The same on every row of the curriculum.', th: 'เหมือนกันทุกแถวของหลักสูตร' }, example: 'Bachelor of Science Program in Computer Science' },
  { key: 'name_th', lang: 'th', required: true, type: 'text', max: 160, name: { en: 'Name in Thai', th: 'ชื่อภาษาไทย' }, help: { en: 'The same on every row of the curriculum.', th: 'เหมือนกันทุกแถวของหลักสูตร' }, example: 'หลักสูตรวิทยาศาสตรบัณฑิต สาขาวิชาวิทยาการคอมพิวเตอร์' },
  { key: 'degree_en', lang: 'en', type: 'text', max: 160, name: { en: 'Degree in English', th: 'ชื่อปริญญาภาษาอังกฤษ' }, help: { en: 'Such as Bachelor of Science (Computer Science).', th: 'เช่น Bachelor of Science (Computer Science)' }, example: 'Bachelor of Science (Computer Science)' },
  { key: 'degree_th', lang: 'th', type: 'text', max: 160, name: { en: 'Degree in Thai', th: 'ชื่อปริญญาภาษาไทย' }, help: { en: 'Such as วิทยาศาสตรบัณฑิต (วิทยาการคอมพิวเตอร์).', th: 'เช่น วิทยาศาสตรบัณฑิต (วิทยาการคอมพิวเตอร์)' }, example: 'วิทยาศาสตรบัณฑิต (วิทยาการคอมพิวเตอร์)' },
  { key: 'year', required: true, type: 'int', name: { en: 'Curriculum year', th: 'ปีหลักสูตร' }, help: { en: 'The year of the curriculum, such as 2565.', th: 'ปีของหลักสูตร เช่น 2565' }, example: '2565' },
  { key: 'unit_code', type: 'text', max: 30, name: { en: 'Unit code', th: 'รหัสหน่วยงาน' }, help: { en: 'The department or program that runs it.', th: 'สาขาหรือหลักสูตรที่ดูแล' }, example: '' },
  { key: 'total_credits', required: true, type: 'number', name: { en: 'Total credits', th: 'หน่วยกิตรวม' }, help: { en: 'Credits needed to finish.', th: 'หน่วยกิตที่ต้องเรียนให้ครบ' }, example: '128' },
  { key: 'category_key', required: true, type: 'text', max: 30, name: { en: 'Group key', th: 'รหัสหมวดวิชา' }, help: { en: 'Short key of the course group, such as general or core.', th: 'รหัสสั้นของหมวดวิชา เช่น general หรือ core' }, example: 'core' },
  { key: 'category_name_en', lang: 'en', type: 'text', max: 160, name: { en: 'Group name in English', th: 'ชื่อหมวดภาษาอังกฤษ' }, help: { en: 'Needed on at least one row of each group (in English while English is on).', th: 'ต้องกรอกอย่างน้อยหนึ่งแถวของแต่ละหมวด (เป็นภาษาอังกฤษเมื่อเปิดใช้ภาษาอังกฤษ)' }, example: 'Core courses' },
  { key: 'category_name_th', lang: 'th', type: 'text', max: 160, name: { en: 'Group name in Thai', th: 'ชื่อหมวดภาษาไทย' }, help: { en: 'The Thai name of the group.', th: 'ชื่อหมวดภาษาไทย' }, example: 'วิชาแกน' },
  { key: 'category_min_credits', type: 'number', name: { en: 'Group minimum credits', th: 'หน่วยกิตขั้นต่ำของหมวด' }, help: { en: 'Credits needed in this group.', th: 'หน่วยกิตขั้นต่ำที่ต้องเรียนในหมวดนี้' }, example: '30' },
  { key: 'course_code', type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'A course that already exists. Empty for a group with no listed courses.', th: 'รหัสวิชาที่มีอยู่แล้ว เว้นว่างได้สำหรับหมวดที่ยังไม่ระบุวิชา' }, example: 'CS101' },
  { key: 'required', type: 'bool', name: { en: 'Required course', th: 'วิชาบังคับ' }, help: { en: 'true = everyone must pass it; false or empty = elective.', th: 'true = ทุกคนต้องเรียน · false หรือว่าง = วิชาเลือก' }, example: 'true' },
];

registerType('curricula', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Curricula', th: 'หลักสูตร' },
  maxRows: 20000,
  columns: CURRICULUM_COLUMNS,
  scopeColumn: 'unit_code',
  unitsOf: (value, ctx) => [value.unitId || null, ...(ctx.state.curricula.has(value.code) ? [ctx.state.curricula.get(value.code).unitId || null] : [])],
  async prepare(ctx) {
    prepareUnits(ctx);
    ctx.state.curricula = new Map((await ctx.db.listCurricula({})).map((c) => [c.code, c]));
    ctx.state.courseCodes = new Set((await ctx.db.listCourses({ limit: 1000000 })).map((c) => c.code));
    ctx.state.same = new Map();
  },
  groupOf: (raw) => norm(raw.code) || null,
  isHidden: (raw, ctx) => hiddenBy(raw, ctx.state.curricula.get(norm(raw.code)), ctx),
  currentRow(raw, ctx) {
    const c = ctx.state.curricula.get(norm(raw.code));
    if (!c) return null;
    const cat = c.categories.find((x) => x.key === norm(raw.category_key).toLowerCase());
    return {
      name_en: c.name.en || '', name_th: c.name.th || '', degree_en: c.degree.en || '', degree_th: c.degree.th || '',
      category_name_en: cat ? cat.name.en || '' : '', category_name_th: cat ? cat.name.th || '' : '',
    };
  },
  isUnchanged(raw, ctx) {
    const c = ctx.state.curricula.get(norm(raw.code));
    if (!c) return false;
    const number = (v) => (norm(v) === '' ? NaN : Number(norm(v)));
    const head = norm(raw.unit_code).toLowerCase() === ctx.state.codeOf(c.unitId) && norm(raw.name_en) === (c.name.en || '') && norm(raw.name_th) === (c.name.th || '')
      && norm(raw.degree_en) === (c.degree.en || '') && norm(raw.degree_th) === (c.degree.th || '') && norm(raw.year) === String(c.year) && number(raw.total_credits) === c.totalCredits;
    if (!head) return false;
    const key = norm(raw.category_key).toLowerCase();
    const cat = c.categories.find((x) => x.key === key);
    if (!cat || norm(raw.category_name_en) !== (cat.name.en || '') || norm(raw.category_name_th) !== (cat.name.th || '') || number(raw.category_min_credits) !== cat.minCredits) return false;
    const courseCode = norm(raw.course_code).toUpperCase();
    const required = YES.has(norm(raw.required).toLowerCase());
    if (courseCode && !c.courses.some((x) => x.courseCode === courseCode && x.categoryKey === key && x.required === required)) return false;
    if (!ctx.state.same.has(c.code)) ctx.state.same.set(c.code, []);
    ctx.state.same.get(c.code).push({ category: { key, name: { ...cat.name }, minCredits: cat.minCredits }, course: courseCode ? { courseCode, categoryKey: key, required } : null });
    return true;
  },
  parseRow(typed, ctx) {
    const unit = unitFrom(typed.unit_code, ctx);
    if (unit.error) return { errors: [{ column: 'unit_code', code: unit.error }] };
    const code = norm(typed.code);
    if (!R.CURRICULUM_CODE.test(code)) return { errors: [{ column: 'code', code: 'invalid' }] };
    const key = norm(typed.category_key).toLowerCase();
    if (!R.CATEGORY_KEY.test(key)) return { errors: [{ column: 'category_key', code: 'invalid' }] };
    const courseCode = norm(typed.course_code).toUpperCase();
    if (courseCode && !R.COURSE_CODE.test(courseCode)) return { errors: [{ column: 'course_code', code: 'invalid' }] };
    if (courseCode && !ctx.state.courseCodes.has(courseCode)) return { errors: [{ column: 'course_code', code: 'unknown_reference' }] };
    const current = ctx.state.curricula.get(code);
    if (!ctx.state.canManage(unit.id) || (current && !ctx.state.canManage(current.unitId))) return { errors: [{ column: 'unit_code', code: 'out_of_scope' }] };
    return {
      value: {
        code, unitId: unit.id, name: pair(typed.name_en, typed.name_th), degree: pair(typed.degree_en, typed.degree_th), year: typed.year, totalCredits: typed.total_credits,
        category: { key, name: pair(typed.category_name_en, typed.category_name_th), minCredits: typed.category_min_credits },
        course: courseCode ? { courseCode, categoryKey: key, required: typed.required === true } : null,
      },
    };
  },
  checkAll(items, ctx) {
    const out = [];
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.value.code)) groups.set(item.value.code, []);
      groups.get(item.value.code).push(item);
    }
    ctx.state.built = new Map();
    for (const [code, list] of groups) {
      const first = list[0].value;
      const kept = list.find((x) => Array.isArray(x.value.keep)) ? list.find((x) => Array.isArray(x.value.keep)).value.keep : (ctx.state.same && ctx.state.same.get(code)) || [];
      first.keep = kept;
      const same = (v) => JSON.stringify([v.unitId, v.name, v.degree, v.year, v.totalCredits]) === JSON.stringify([first.unitId, first.name, first.degree, first.year, first.totalCredits]);
      const categories = new Map();
      const courses = [];
      let bad = false;
      for (const k of kept) {
        const c = categories.get(k.category.key) || { key: k.category.key, name: { en: '', th: '' }, minCredits: null };
        for (const lang of ['en', 'th']) if (k.category.name[lang]) c.name[lang] = k.category.name[lang];
        c.minCredits = k.category.minCredits;
        categories.set(c.key, c);
        if (k.course && !courses.some((x) => x.courseCode === k.course.courseCode)) courses.push(k.course);
      }
      for (const { line, value } of list) {
        if (!same(value)) {
          out.push({ line, column: mainColumn('name', ctx), code: 'different_in_file' });
          bad = true;
          continue;
        }
        const c = categories.get(value.category.key) || { key: value.category.key, name: { en: '', th: '' }, minCredits: null };
        for (const lang of ['en', 'th']) {
          if (value.category.name[lang] && c.name[lang] && c.name[lang] !== value.category.name[lang]) {
            out.push({ line, column: `category_name_${lang}`, code: 'different_in_file' });
            bad = true;
          } else if (value.category.name[lang]) c.name[lang] = value.category.name[lang];
        }
        if (value.category.minCredits !== null) {
          if (c.minCredits !== null && c.minCredits !== value.category.minCredits) {
            out.push({ line, column: 'category_min_credits', code: 'different_in_file' });
            bad = true;
          } else c.minCredits = value.category.minCredits;
        }
        categories.set(c.key, c);
        if (value.course) {
          if (courses.some((x) => x.courseCode === value.course.courseCode)) {
            out.push({ line, column: 'course_code', code: 'duplicate_in_file' });
            bad = true;
          } else courses.push(value.course);
        }
      }
      if (bad) continue;
      try {
        const built = R.readCurriculum({
          code, unitId: first.unitId || '', name: first.name, degree: first.degree, year: first.year, totalCredits: first.totalCredits,
          categories: [...categories.values()].map((c) => ({ ...c, minCredits: c.minCredits === null ? 0 : c.minCredits })), courses,
        }, { settings: ctx.settings, tree: ctx.state.tree });
        ctx.state.built.set(code, built);
      } catch (err) {
        const fields = err.fields || {};
        const column = fields.name ? mainColumn('name', ctx) : fields.degree ? mainColumn('degree', ctx) : fields.categories ? mainColumn('category_name', ctx) : fields.totalCredits ? 'total_credits' : fields.year ? 'year' : fields.courses ? 'course_code' : 'code';
        for (const { line } of list) out.push({ line, column, code: reason(Object.values(fields)[0] || 'invalid') });
      }
    }
    return out;
  },
  summarize: (values, ctx) => {
    const codes = [...new Set(values.map((v) => v.code))];
    const update = codes.filter((c) => ctx.state.curricula.has(c)).length;
    return { create: codes.length - update, update };
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    const codes = [...new Set(items.map((i) => i.value.code))];
    for (const code of codes) {
      const built = ctx.state.built && ctx.state.built.get(code);
      if (!built) continue;
      const current = ctx.state.curricula.get(code);
      await ctx.db.saveCurriculum({ ...built, active: current ? current.active !== false : true, id: current ? current.id : `cur_${crypto.randomBytes(8).toString('hex')}` });
      if (current) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  async exportRows(ctx) {
    prepareUnits(ctx);
    const rows = [];
    for (const c of await ctx.db.listCurricula({ unitIds: scopeOf(ctx) })) {
      const base = {
        code: c.code, name_en: c.name.en || '', name_th: c.name.th || '', degree_en: c.degree.en || '', degree_th: c.degree.th || '', year: c.year,
        unit_code: ctx.state.codeOf(c.unitId), total_credits: String(c.totalCredits),
      };
      for (const cat of c.categories) {
        const head = { ...base, category_key: cat.key, category_name_en: cat.name.en || '', category_name_th: cat.name.th || '', category_min_credits: String(cat.minCredits) };
        const list = c.courses.filter((x) => x.categoryKey === cat.key);
        if (!list.length) rows.push({ ...head, course_code: '', required: '' });
        for (const x of list) rows.push({ ...head, course_code: x.courseCode, required: x.required ? 'true' : 'false' });
      }
    }
    return rows;
  },
});

const SECTION_COLUMNS = [
  { key: 'term_id', required: true, type: 'text', max: 20, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, such as 2569-1.', th: 'ปีและรหัสภาค เช่น 2569-1' }, example: '2569-1' },
  { key: 'course_code', required: true, type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'A course that already exists.', th: 'รหัสวิชาที่มีอยู่แล้ว' }, example: 'CS101' },
  { key: 'section', required: true, type: 'text', max: 10, name: { en: 'Section', th: 'กลุ่มเรียน' }, help: { en: 'Such as 01. Term, course and section together name the section; an existing one is changed.', th: 'เช่น 01 ภาค วิชา และกลุ่มรวมกันเป็นชื่อกลุ่มเรียน ถ้ามีอยู่แล้วคือการแก้ไข' }, example: '01' },
  { key: 'teacher_ids', type: 'text', max: 400, name: { en: 'Teachers', th: 'อาจารย์ผู้สอน' }, help: { en: 'Account numbers of the teachers, separated by ;.', th: 'รหัสบัญชีของอาจารย์ คั่นด้วย ;' }, example: '' },
  { key: 'seats', type: 'int', name: { en: 'Seats', th: 'จำนวนที่นั่ง' }, help: { en: 'Empty means no limit.', th: 'ว่าง = ไม่จำกัด' }, example: '40' },
  { key: 'schedule', type: 'text', max: 600, name: { en: 'Class times', th: 'เวลาเรียน' }, help: { en: 'Meetings separated by ;, each as day start-end room. Day 1 = Monday to 7 = Sunday. Such as 1 09:00-12:00 EN-301; 3 13:00-15:00 EN-302. Optionally after the room: |kind|campus code|building|room type, with kind C lecture, L lab, R meeting, S self study or T tutorial, such as 1 09:00-12:00 EN-301|L|main|B3|Computer lab.', th: 'แต่ละคาบคั่นด้วย ; เขียนเป็น วัน เวลาเริ่ม-เวลาจบ ห้อง วัน 1 = จันทร์ ถึง 7 = อาทิตย์ เช่น 1 09:00-12:00 EN-301; 3 13:00-15:00 EN-302 ต่อท้ายห้องได้ว่า |ประเภท|รหัสวิทยาเขต|อาคาร|ประเภทห้อง โดยประเภทคือ C บรรยาย, L ปฏิบัติ, R ประชุม, S เรียนด้วยตนเอง, T ติว เช่น 1 09:00-12:00 EN-301|L|main|B3|ห้องคอมพิวเตอร์' }, example: '1 09:00-12:00 EN-301' },
  { key: 'unit_code', type: 'text', max: 30, name: { en: 'Unit code', th: 'รหัสหน่วยงาน' }, help: { en: 'Empty means the unit of the course.', th: 'ว่าง = หน่วยงานของรายวิชา' }, example: '' },
];
const SECTION_FIELDS = { termId: 'term_id', courseCode: 'course_code', section: 'section', seats: 'seats', schedule: 'schedule', unitId: 'unit_code' };

async function numbersOf(ids, ctx) {
  const out = [];
  for (const id of ids) {
    if (!ctx.state.numbers.has(id)) {
      const u = await ctx.db.findUserById(id);
      ctx.state.numbers.set(id, u ? String(u.studentId) : id);
    }
    out.push(ctx.state.numbers.get(id));
  }
  return out;
}

const sectionRow = async (s, ctx) => ({
  term_id: s.termId, course_code: s.courseCode, section: s.section, teacher_ids: (await numbersOf(s.teacherIds, ctx)).join(';'),
  seats: Number.isInteger(s.seats) ? String(s.seats) : '', schedule: R.scheduleText(s.schedule, scheduleOptions(ctx)), unit_code: ctx.state.codeOf(s.unitId),
});

registerType('sections', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Sections', th: 'กลุ่มเรียน' },
  maxRows: 10000,
  columns: SECTION_COLUMNS,
  scopeColumn: 'unit_code',
  async unitsOf(value, ctx) {
    const current = await ctx.db.getSection(value.id);
    return [value.unitId || null, ...(current ? [current.unitId || null] : [])];
  },
  async prepare(ctx) {
    prepareUnits(ctx);
    const terms = await ctx.db.listTerms();
    ctx.state.termIds = new Set(terms.map((t) => t.id));
    await noteClosedTerms(ctx, terms);
    ctx.state.courses = new Map((await ctx.db.listCourses({ limit: 1000000 })).map((c) => [c.code, c]));
    ctx.state.teachers = new Map();
    ctx.state.sections = new Map((await ctx.db.listSections({ limit: 1000000 })).map((x) => [x.id, x]));
    ctx.state.numbers = new Map();
  },
  isHidden(raw, ctx) {
    const current = ctx.state.sections.get(sectionKey(raw));
    if (norm(raw.unit_code)) return hiddenBy(raw, current, ctx);
    const owner = current || ctx.state.courses.get(norm(raw.course_code).toUpperCase());
    return Boolean(owner) && !ctx.state.canRead(owner.unitId);
  },
  async isUnchanged(raw, ctx) {
    const current = ctx.state.sections.get(sectionKey(raw));
    if (!current) return false;
    const options = scheduleOptions(ctx);
    const schedule = R.parseSchedule(raw.schedule, options);
    if (!schedule || R.scheduleText(schedule, options) !== R.scheduleText(current.schedule, options)) return false;
    if (norm(raw.seats) !== (Number.isInteger(current.seats) ? String(current.seats) : '')) return false;
    if (norm(raw.unit_code).toLowerCase() !== ctx.state.codeOf(current.unitId)) return false;
    const numbers = await numbersOf(current.teacherIds, ctx);
    return norm(raw.teacher_ids).split(/[;|,\s]+/).filter(Boolean).join(';').toLowerCase() === numbers.join(';').toLowerCase();
  },
  async parseRow(typed, ctx) {
    const unit = unitFrom(typed.unit_code, ctx);
    if (unit.error) return { errors: [{ column: 'unit_code', code: unit.error }] };
    const schedule = R.parseSchedule(typed.schedule, scheduleOptions(ctx));
    if (!schedule) return { errors: [{ column: 'schedule', code: 'invalid' }] };
    let s;
    try {
      s = R.readSection({ termId: typed.term_id, courseCode: typed.course_code, section: typed.section, seats: typed.seats, schedule, unitId: unit.id || '' }, { tree: ctx.state.tree });
    } catch (err) {
      return { errors: fieldErrors(err, SECTION_FIELDS, ctx) };
    }
    if (!ctx.state.termIds.has(s.termId)) return { errors: [{ column: 'term_id', code: 'unknown_reference' }] };
    const course = ctx.state.courses.get(s.courseCode);
    if (!course) return { errors: [{ column: 'course_code', code: 'unknown_reference' }] };
    const teacherIds = [];
    for (const num of norm(typed.teacher_ids).split(/[;|,\s]+/).filter(Boolean)) {
      const key = num.toLowerCase();
      if (!ctx.state.teachers.has(key)) ctx.state.teachers.set(key, await ctx.db.findUserByLogin(num));
      const t = ctx.state.teachers.get(key);
      if (!t || !ctx.access.is.teacher(t) || t.active === false) return { errors: [{ column: 'teacher_ids', code: 'not_a_teacher' }] };
      if (!teacherIds.includes(t.id)) teacherIds.push(t.id);
    }
    if (teacherIds.length > R.LIMITS.teachers) return { errors: [{ column: 'teacher_ids', code: 'too_many' }] };
    const current = await ctx.db.getSection(s.id);
    const unitId = norm(typed.unit_code) ? unit.id : current ? current.unitId : course.unitId || null;
    if (!ctx.state.canManage(unitId) || (current && !ctx.state.canManage(current.unitId))) return { errors: [{ column: 'unit_code', code: 'out_of_scope' }] };
    return { value: { ...s, unitId, teacherIds, existed: Boolean(current) } };
  },
  async checkAll(items, ctx) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (seen.has(value.id)) out.push({ line, column: 'section', code: 'duplicate_in_file' });
      seen.add(value.id);
      if (ctx.state.closed.has(value.termId)) out.push({ line, column: 'term_id', code: 'term_closed' });
      const now = ctx.state.sections.get(value.id);
      const course = ctx.state.courses.get(value.courseCode);
      if (!now && course && course.active === false) out.push({ line, column: 'course_code', code: 'course_inactive' });
      if (now && Number.isInteger(value.seats) && value.seats !== now.seats && value.seats < await guards.enrolledIn(ctx.db, value.id)) out.push({ line, column: 'seats', code: 'below_enrolled' });
    }
    return out;
  },
  summarize: (values) => {
    const update = values.filter((v) => v.existed).length;
    return { create: values.length - update, update };
  },
  async change(value, ctx) {
    const now = ctx.state.sections.get(value.id);
    return { before: now ? await sectionRow(now, ctx) : null, after: await sectionRow(value, ctx), label: `${value.courseCode} ${value.section}` };
  },
  warnings(items, ctx) {
    const next = new Map(ctx.state.sections);
    for (const { value } of items) next.set(value.id, value);
    const clashes = guards.clashFinder([...next.values()]);
    return items.flatMap(({ line, value }) => {
      const found = clashes(value, ctx.state.sections.get(value.id) || null);
      return found.length ? [{ line, code: 'section_clash', value: found.map((c) => `${c.courseCode} ${c.section}`).join(', ') }] : [];
    });
  },
  async examples(ctx) {
    const real = await realSection(ctx);
    ctx.state.numbers = new Map();
    return real.section ? sectionRow(real.section, ctx) : placeOf(real);
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      const { existed, ...s } = value;
      const current = await ctx.db.getSection(s.id);
      await ctx.db.saveSection(s);
      if (current) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  async exportRows(ctx, query) {
    prepareUnits(ctx);
    const termId = R.termParam(query && typeof query.get === 'function' ? query.get('termId') : '') || undefined;
    ctx.state.numbers = new Map();
    const rows = [];
    for (const s of await ctx.db.listSections({ termId, unitIds: scopeOf(ctx), limit: 1000000 })) rows.push(await sectionRow(s, ctx));
    return rows;
  },
});

const ENROLLMENT_COLUMNS = [
  { key: 'term_id', required: true, type: 'text', max: 20, name: { en: 'Term', th: 'ภาคเรียน' }, help: { en: 'Year and term code, such as 2569-1.', th: 'ปีและรหัสภาค เช่น 2569-1' }, example: '2569-1' },
  { key: 'course_code', required: true, type: 'text', max: 20, name: { en: 'Course code', th: 'รหัสวิชา' }, help: { en: 'The course of the section.', th: 'รหัสวิชาของกลุ่มเรียน' }, example: 'CS101' },
  { key: 'section', required: true, type: 'text', max: 10, name: { en: 'Section', th: 'กลุ่มเรียน' }, help: { en: 'A section that already exists.', th: 'กลุ่มเรียนที่มีอยู่แล้ว' }, example: '01' },
  { key: 'student_id', required: true, type: 'text', max: 80, name: { en: 'Student number', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '' },
  { key: 'status', type: 'enum', enum: R.ENROLLMENT_STATUSES, name: { en: 'Status', th: 'สถานะ' }, help: { en: 'enrolled, waitlisted, withdrawn or audit. Empty means enrolled.', th: 'enrolled (ลงทะเบียน), waitlisted (รอที่นั่ง), withdrawn (ถอน) หรือ audit (ร่วมฟัง) ว่าง = ลงทะเบียน' }, example: 'enrolled' },
];

async function enrollmentOf(row, ctx) {
  const id = sectionKey(row);
  if (!ctx.state.sections.has(id)) {
    const s = await ctx.db.getSection(id);
    ctx.state.sections.set(id, s ? { s, list: await ctx.db.listSectionEnrollments({ sectionId: id }) } : null);
  }
  const key = norm(row.student_id).toLowerCase();
  if (key && !ctx.state.students.has(key)) ctx.state.students.set(key, await ctx.db.findUserByLogin(norm(row.student_id)));
  return { id, found: ctx.state.sections.get(id), student: key ? ctx.state.students.get(key) : null };
}

registerType('enrollments', {
  feature: FEATURE,
  permission: PERMISSION,
  name: { en: 'Enrolments', th: 'รายชื่อในกลุ่มเรียน' },
  maxRows: 20000,
  columns: ENROLLMENT_COLUMNS,
  scopeColumn: 'section',
  hiddenIds: ['section'],
  async unitsOf(value, ctx) {
    const section = await ctx.db.getSection(value.sectionId);
    return [section ? section.unitId || null : null];
  },
  async prepare(ctx) {
    prepareUnits(ctx);
    await noteClosedTerms(ctx);
    ctx.state.sections = new Map();
    ctx.state.students = new Map();
    ctx.state.courses = new Map();
  },
  async isHidden(raw, ctx) {
    const { found } = await enrollmentOf(raw, ctx);
    const code = norm(raw.course_code).toUpperCase();
    if (!found && !ctx.state.courses.has(code)) ctx.state.courses.set(code, await ctx.db.getCourse(code));
    const owner = found ? found.s : ctx.state.courses.get(code);
    return Boolean(owner) && !ctx.state.canRead(owner.unitId);
  },
  async isUnchanged(raw, ctx) {
    const { id, found, student } = await enrollmentOf(raw, ctx);
    if (!found || !student) return false;
    const current = found.list.find((e) => e.userId === student.id);
    return Boolean(current) && current.sectionId === id && current.status === (norm(raw.status) || 'enrolled');
  },
  async parseRow(typed, ctx) {
    const { id, found, student } = await enrollmentOf(typed, ctx);
    if (!found) return { errors: [{ column: 'section', code: 'unknown_reference' }] };
    if (!ctx.state.canManage(found.s.unitId)) return { errors: [{ column: 'section', code: 'out_of_scope' }] };
    if (!student) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
    if (!ctx.access.is.student(student)) return { errors: [{ column: 'student_id', code: 'not_a_student' }] };
    const status = typed.status || 'enrolled';
    const current = found.list.find((e) => e.userId === student.id);
    if (student.id === ctx.user.id) return { errors: [{ column: 'student_id', code: 'own_request' }] };
    return { value: { sectionId: id, termId: found.s.termId, userId: student.id, status, existed: Boolean(current), same: Boolean(current) && current.status === status } };
  },
  async change(value, ctx) {
    const { s, list } = ctx.state.sections.get(value.sectionId);
    const now = list.find((e) => e.userId === value.userId);
    const person = await ctx.db.findUserById(value.userId);
    const row = { term_id: s.termId, course_code: s.courseCode, section: s.section, student_id: person ? person.studentId : '' };
    return { before: now ? { ...row, status: now.status } : null, after: { ...row, status: value.status }, label: `${row.student_id} · ${s.courseCode} ${s.section}` };
  },
  async examples(ctx) {
    const real = await realSection(ctx);
    return real.section ? { term_id: real.termId, course_code: real.section.courseCode, section: real.section.section } : placeOf(real);
  },
  checkAll(items, ctx) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      const key = `${value.sectionId}\n${value.userId}`;
      if (seen.has(key)) out.push({ line, column: 'student_id', code: 'duplicate_in_file' });
      seen.add(key);
      if (ctx.state.closed.has(value.termId)) out.push({ line, column: 'term_id', code: 'term_closed' });
      if (value.userId === ctx.user.id) out.push({ line, column: 'student_id', code: 'own_request' });
    }
    return out;
  },
  summarize: (values) => {
    const update = values.filter((v) => v.existed).length;
    return { create: values.length - update, update };
  },
  async commit(items, ctx) {
    const out = { created: 0, updated: 0 };
    for (const { value } of items) {
      if (value.same) continue;
      const known = ctx.state.sections.get(value.sectionId);
      const before = known ? known.list.find((e) => e.userId === value.userId) || null : null;
      await ctx.db.setEnrollment({ sectionId: value.sectionId, userId: value.userId, status: value.status, source: 'import', by: ctx.user.id });
      await enrolmentHistory.record(ctx.db, { userId: value.userId, section: known ? known.s : await ctx.db.getSection(value.sectionId), change: 'import', fromStatus: before ? before.status : null, toStatus: value.status, source: 'import', by: ctx.user.id });
      if (value.existed) out.updated += 1;
      else out.created += 1;
    }
    return out;
  },
  async exportRows(ctx, query) {
    prepareUnits(ctx);
    const termId = R.termParam(query && typeof query.get === 'function' ? query.get('termId') : '') || undefined;
    const scope = scopeOf(ctx);
    const sections = new Map((await ctx.db.listSections({ termId, unitIds: scope, limit: 1000000 })).map((s) => [s.id, s]));
    const list = (await ctx.db.listSectionEnrollments({ termId })).filter((e) => sections.has(e.sectionId));
    const numbers = new Map();
    const rows = [];
    for (const e of list) {
      if (!numbers.has(e.userId)) {
        const u = await ctx.db.findUserById(e.userId);
        numbers.set(e.userId, u ? u.studentId : '');
      }
      const s = sections.get(e.sectionId);
      rows.push({ term_id: s.termId, course_code: s.courseCode, section: s.section, student_id: numbers.get(e.userId), status: e.status });
    }
    return rows;
  },
});

module.exports = { scopeOf };
