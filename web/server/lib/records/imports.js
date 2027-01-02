'use strict';

const geo = require('../geo');
const { registerType } = require('../imports');
const { createProof } = require('../proof');
const { allAccounts } = require('../account-facts');
const { customLists } = require('./lists');
const { lacking } = require('./consent');
const F = require('./fields');
const R = require('./rights');
const academics = require('../academics/rules');

const EXPORT_PURPOSE = 'records.export';
const CLEAR = '-';
const ABROAD = /^(abroad|ต่างประเทศ)\s*:\s*(.+)$/i;
const THAI = /[฀-๿]/;
const RESULTS_DATE = { key: 'results_as_of', type: 'date', past: true };
const { BE_OFFSET } = F;
const BE_FROM = 2300;

const snake = (key) => key.replace(/\./g, '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const IMPORTED = F.FIELDS.filter((f) => !f.source);
const COLUMN_OF = new Map(IMPORTED.map((f) => [f.key, snake(f.key)]));
const FIELD_OF = new Map(IMPORTED.map((f) => [snake(f.key), f]));

const HELP = {
  text2: { en: 'Thai | English, separated by a vertical bar. Empty leaves the value as it is, - clears it.', th: 'ไทย | อังกฤษ คั่นด้วยขีดตั้ง ว่าง = คงค่าเดิม, - = ลบค่า' },
  select: { en: 'A value from the list (its key or its name). Empty leaves the value as it is, - clears it.', th: 'ค่าจากรายการ (รหัสหรือชื่อ) ว่าง = คงค่าเดิม, - = ลบค่า' },
  place: { en: 'The name or number of the place; abroad: <place> for a place outside Thailand. Empty leaves the value as it is, - clears it.', th: 'ชื่อหรือรหัสพื้นที่ ต่างประเทศ: <สถานที่> สำหรับนอกประเทศไทย ว่าง = คงค่าเดิม, - = ลบค่า' },
  other: { en: 'Empty leaves the value as it is, - clears it.', th: 'ว่าง = คงค่าเดิม, - = ลบค่า' },
  date: { en: 'A date as year-month-day in the Christian era (2024-05-31), not a Buddhist-era year. Empty leaves the value as it is, - clears it.', th: 'วันที่แบบ ปี-เดือน-วัน เป็นปี ค.ศ. (2024-05-31) ไม่ใช่ปี พ.ศ. ว่าง = คงค่าเดิม, - = ลบค่า' },
  phone: { en: 'With the country code (+66 81 234 5678); a Thai number may start with 0. Empty leaves the value as it is, - clears it.', th: 'พร้อมรหัสประเทศ (+66 81 234 5678) เบอร์ไทยขึ้นต้นด้วย 0 ได้ ว่าง = คงค่าเดิม, - = ลบค่า' },
};

function helpOf(f) {
  if (f.type === 'text2') return HELP.text2;
  if (f.type.startsWith('select:') || f.type === 'yesno') return HELP.select;
  if (['province', 'district', 'subdistrict'].includes(f.type)) return HELP.place;
  if (f.type === 'date') return HELP.date;
  if (f.type === 'phone') return HELP.phone;
  return HELP.other;
}

const columns = [
  { key: 'student_id', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' },
  ...IMPORTED.map((f) => ({ key: COLUMN_OF.get(f.key), type: 'text', max: 1000, name: { ...f.name }, help: helpOf(f), example: '' })),
  { key: 'results_as_of', type: 'text', max: 10, name: { en: 'Results as of', th: 'ผลการศึกษา ณ วันที่' }, help: { en: 'The date the credits and GPAX are from; needed with them.', th: 'วันที่ของหน่วยกิตและคะแนนเฉลี่ยสะสม ต้องกรอกเมื่อนำเข้าค่าเหล่านั้น' }, example: '' },
];

const recordsOf = (ctx) => require('../approvals').flowFor(ctx.db).records;
const FROM_GRADES = ['creditsCounted', 'creditsEarned', 'gpax'];
function gradesOn(ctx) {
  try {
    return require('../approvals').flowFor(ctx.db).grades.on();
  } catch {
    return false;
  }
}

function placeOf(text, level, parentId) {
  const m = ABROAD.exec(text);
  if (m) return { abroad: true, typed: m[2].trim() };
  if (/^\d{1,6}$/.test(text)) return Number(text);
  const key = text.normalize('NFC').trim().toLowerCase();
  const pool = level === 'province' ? geo.provinces() : level === 'district' ? (parentId ? geo.districtsOf(parentId) || [] : []) : (parentId ? geo.subdistrictsOf(parentId) || [] : []);
  const hit = pool.find((x) => x.th.toLowerCase() === key || x.en.toLowerCase() === key);
  return hit ? hit.id : text;
}

function selectOf(text, f, custom) {
  const name = F.listName(f);
  const list = F.listOf(name, custom) || [];
  const key = text.toLowerCase();
  const hit = list.find((x) => x.key.toLowerCase() === key || x.name.en.toLowerCase() === key || x.name.th === text);
  if (hit) return hit.key;
  return F.OTHER_LISTS.has(name) ? { other: text } : text;
}

function text2Of(text) {
  const bar = text.indexOf('|');
  if (bar < 0) return THAI.test(text) ? { th: text.trim(), en: '' } : { th: '', en: text.trim() };
  return { th: text.slice(0, bar).trim(), en: text.slice(bar + 1).trim() };
}

function readCellValue(f, text, row, custom) {
  if (f.key === 'admission.year' && /^\d{4}$/.test(text) && Number(text) > BE_FROM) return Number(text) - BE_OFFSET;
  if (f.type === 'text2') return text2Of(text);
  if (f.type.startsWith('select:') || f.type === 'yesno') return selectOf(text, f, custom);
  if (f.type === 'province') return placeOf(text, 'province');
  if (f.type === 'district') return placeOf(text, 'district', typeof row.province === 'number' ? row.province : null);
  if (f.type === 'subdistrict') return placeOf(text, 'subdistrict', typeof row.district === 'number' ? row.district : null);
  return text;
}

async function prepare(ctx) {
  const users = await allAccounts(ctx.db);
  ctx.state.byId = new Map(users.map((u) => [String(u.studentId || '').toLowerCase(), u]));
}

function allowedFor(ctx, student) {
  const keys = recordsOf(ctx).staffMay(ctx.user, student);
  const seen = R.visibleKeys(ctx.access, ctx.user, student);
  for (const f of F.FIELDS) if (f.edit === 'C' && seen.has(f.key)) keys.add(f.key);
  return keys;
}

async function parseRow(typed, ctx) {
  const student = ctx.state.byId.get(String(typed.student_id || '').toLowerCase());
  if (!student || !R.hasRecord(ctx.access, student)) return { errors: [{ column: 'student_id', code: 'unknown_student' }] };
  if (!ctx.access.can(ctx.user, 'records.manage', R.targetOf(student))) return { errors: [{ column: 'student_id', code: 'out_of_scope' }] };
  if (student.id === ctx.user.id) return { errors: [{ column: 'student_id', code: 'own_record' }] };
  const allowed = allowedFor(ctx, student);
  const custom = customLists(ctx.settings);
  const values = {};
  const errors = [];
  const places = { registered: {}, current: {} };
  const ordered = [...IMPORTED].sort((a, b) => ['province', 'district', 'subdistrict'].indexOf(a.type) - ['province', 'district', 'subdistrict'].indexOf(b.type));
  for (const f of ordered) {
    const column = COLUMN_OF.get(f.key);
    const raw = typed[column];
    const text = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!text) continue;
    if (!allowed.has(f.key)) {
      errors.push({ column, code: 'not_allowed' });
      continue;
    }
    if (text === CLEAR) {
      values[f.key] = null;
      continue;
    }
    const prefix = f.key.split('.')[0];
    const row = places[prefix] || {};
    try {
      values[f.key] = F.cleanValue(f, readCellValue(f, text, row, custom), custom);
      if (places[prefix] && ['province', 'district'].includes(f.type)) row[f.type] = values[f.key];
    } catch (err) {
      if (!(err instanceof F.FieldError)) throw err;
      errors.push({ column, code: err.code });
    }
  }
  const results = Object.keys(values).some((k) => F.BY_KEY.get(k).group === 'results');
  if (gradesOn(ctx)) for (const k of FROM_GRADES) if (k in values) errors.push({ column: COLUMN_OF.get(k), code: 'results_from_grades' });
  const asOfText = typed.results_as_of === null || typed.results_as_of === undefined ? '' : String(typed.results_as_of).trim();
  let asOf = null;
  if (results && !asOfText) errors.push({ column: 'results_as_of', code: 'required' });
  else if (asOfText) {
    try {
      asOf = F.cleanValue(RESULTS_DATE, asOfText);
    } catch (err) {
      if (!(err instanceof F.FieldError)) throw err;
      errors.push({ column: 'results_as_of', code: err.code });
    }
  }
  if (errors.length) return { errors };
  if (!Object.keys(values).length) return { errors: [{ column: '', code: 'nothing_to_change' }] };
  const records = recordsOf(ctx);
  const rec = await records.readRecord(student);
  const merged = { ...rec.values };
  for (const [k, v] of Object.entries(values)) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  try {
    F.checkAddresses(merged);
  } catch (err) {
    if (!(err instanceof F.FieldError)) throw err;
    return { errors: [{ column: COLUMN_OF.get(err.field) || '', code: err.code }] };
  }
  const problems = lacking(rec, values).map((key) => ({ column: COLUMN_OF.get(key), code: 'consent_required' }));
  const badCurriculum = !F.same(rec.values.curriculumId, values.curriculumId) && (await records.curriculumProblem(values));
  if (badCurriculum) problems.push({ column: COLUMN_OF.get('curriculumId'), code: badCurriculum });
  if (problems.length) return { errors: problems };
  return { value: { userId: student.id, sealed: records.seal({ values, resultsAsOf: results ? asOf : null }) } };
}

function checkAll(items) {
  const seen = new Set();
  const errors = [];
  for (const { line, value } of items) {
    if (seen.has(value.userId)) errors.push({ line, column: 'student_id', code: 'duplicate_in_file' });
    seen.add(value.userId);
  }
  return errors;
}

async function commit(items, ctx) {
  const records = recordsOf(ctx);
  const user = (await ctx.db.findUserById(ctx.user.id)) || ctx.user;
  const list = [];
  const errors = [];
  for (const { line, value } of items) {
    const student = await ctx.db.findUserById(value.userId);
    if (!student || student.id === user.id || !R.hasRecord(ctx.access, student) || !ctx.access.can(user, 'records.manage', R.targetOf(student))) {
      errors.push({ line, column: 'student_id', code: 'out_of_scope' });
      continue;
    }
    const { values, resultsAsOf } = records.unseal(value.sealed);
    const allowed = allowedFor({ ...ctx, user }, student);
    const keys = Object.keys(values || {});
    const denied = keys.find((key) => !allowed.has(key));
    const unagreed = lacking(await records.readRecord(student), values || {})[0];
    if (!keys.length || denied || unagreed) {
      errors.push({ line, column: COLUMN_OF.get(denied || unagreed) || '', code: denied ? 'not_allowed' : unagreed ? 'consent_required' : 'nothing_to_change' });
      continue;
    }
    list.push({ student, values, resultsAsOf });
  }
  const out = await records.importBatch(user, list);
  return { created: 0, updated: 0, pending: out.pending, caseId: out.caseId, reference: out.reference || null, cases: out.cases || [], errors };
}

function placeText(v, level) {
  if (v && typeof v === 'object') return `abroad: ${v.typed}`;
  const found = level === 'province' ? geo.province(v) : level === 'district' ? geo.district(v) : geo.subdistrict(v);
  return found ? found.th : '';
}

function cellOf(f, v) {
  if (v === null || v === undefined) return '';
  if (f.type === 'text2') {
    if (v.en) return `${v.th || ''} | ${v.en}`;
    return !v.th || THAI.test(v.th) ? String(v.th || '') : `${v.th} |`;
  }
  if (['province', 'district', 'subdistrict'].includes(f.type)) return placeText(v, f.type);
  if (v && typeof v === 'object' && v.other) return String(v.other);
  return String(v);
}

const PARENT_LEVEL = { district: 'province', subdistrict: 'district' };

function exportCell(f, values, era) {
  const v = values[f.key];
  if (f.year && typeof v === 'number') return F.yearShown(v, era);
  const parent = PARENT_LEVEL[f.type];
  if (parent && typeof v === 'number' && typeof values[`${f.key.split('.')[0]}.${parent}`] !== 'number') return String(v);
  return cellOf(f, v);
}

async function exportRows(ctx) {
  await createProof({ db: ctx.db, auth: ctx.auth, audit: () => {} }).proveWithToken(ctx.req, ctx.user, EXPORT_PURPOSE);
  const records = recordsOf(ctx);
  const era = academics.settingsOf(ctx.settings).yearEra;
  const users = await allAccounts(ctx.db, { active: true }, (u) => R.hasRecord(ctx.access, u) && u.id !== ctx.user.id && ctx.access.can(ctx.user, 'records.manage', R.targetOf(u)));
  const terms = typeof ctx.db.listTerms === 'function' ? await ctx.db.listTerms() : null;
  const out = [];
  for (const u of users) {
    const got = await records.exportValues(ctx.user, u, { terms });
    if (!got) continue;
    const row = { student_id: u.studentId, results_as_of: got.keys.has('gpax') && got.resultsAsOf ? got.resultsAsOf : '' };
    for (const f of IMPORTED) row[COLUMN_OF.get(f.key)] = got.keys.has(f.key) ? exportCell(f, got.values, era) : '';
    out.push(row);
    await ctx.db.addRecordView({ recordUserId: u.id, viewerId: ctx.user.id, at: new Date().toISOString(), what: 'record' }).catch(() => {});
  }
  return out.sort((a, b) => String(a.student_id).localeCompare(String(b.student_id)));
}

registerType('student-records', {
  feature: 'studentRecords',
  permission: 'records.manage',
  name: { en: 'Student records', th: 'ระเบียนประวัตินักศึกษา' },
  maxRows: 5000,
  columns,
  hiddenIds: ['student_id'],
  prepare,
  parseRow,
  checkAll,
  summarize: (values) => ({ records: values.length }),
  commit,
  exportRows,
});

module.exports = { EXPORT_PURPOSE, COLUMN_OF, FIELD_OF, columns };
