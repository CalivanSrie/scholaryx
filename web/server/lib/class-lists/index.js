'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { writeXlsx } = require('../imports/xlsx');
const F = require('../records/fields');
const { customLists } = require('../records/lists');
const { buildDocx } = require('./docx');
const languages = require('../languages');
const AR = require('../academics/rules');

const DB_METHODS = ['listClassList', 'addClassListView', 'addRecordViews', 'getStudentRecord'];
const PAGE_MAX = 200;
const STUDENT_PAGE = 50;
const EXPORT_MAX = 5000;
const UNIT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CODE = /^[A-Za-z0-9._-]{1,80}$/;
const YEAR = /^\d{4}$/;
const SORTS = new Set(['studentId', 'name']);
const SHOWN_YEARS = 12;
const OFFICE_SUBTYPES = new Set(['division', 'institute']);

const statusText = (code, name) => (!code ? '' : !name ? code : /^\d/.test(code) ? `${code} ${name}` : name);
const fail = (status, code) => new HttpError(status, code);
const invalid = (fields) => {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
};

function maskId(id) {
  const s = String(id || '');
  if (s.length <= 4) return `${s.slice(0, 1)}${'*'.repeat(Math.max(0, s.length - 1))}`;
  return `${s.slice(0, 2)}${'*'.repeat(s.length - 4)}${s.slice(-2)}`;
}

function maskName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] || '';
  return `${parts[0]} ${Array.from(parts[parts.length - 1])[0]}.`;
}

function createClassLists({ db, settings, access, features = null, log = console }) {
  const on = () => DB_METHODS.every((m) => typeof db[m] === 'function') && (!features || typeof features.on !== 'function' || features.on('classLists'));
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const staff = (user) => Boolean(user) && user.active !== false && !held(user) && access.can(user, 'records.view');
  const lists = () => customLists(settings);
  const get = (query, k) => (query && typeof query.get === 'function' ? String(query.get(k) || '') : '');

  async function ownCohort(user) {
    if (!user || !access.is.student(user)) return null;
    const rec = await db.getStudentRecord(user.id);
    const open = rec && rec.open ? rec.open : {};
    if (typeof open.curriculumId !== 'string' || !open.curriculumId || open['admission.year'] === undefined || open['admission.year'] === null) return null;
    return { curriculumId: open.curriculumId, admissionYear: String(open['admission.year']) };
  }

  function scopeUnits(user) {
    const s = access.scopeUnits(user, 'records.view');
    return s === null ? null : s;
  }

  function unitFilter(user, query) {
    const tree = access.tree();
    let units = scopeUnits(user);
    for (const key of ['campusId', 'facultyId']) {
      const id = get(query, key);
      if (!id) continue;
      if (!UNIT_ID.test(id) || !tree.byId.has(id)) throw invalid({ [key]: 'invalid' });
      const below = tree.descendants(id);
      const next = units === null ? [...below] : units.filter((u) => below.has(u));
      if (!next.length) throw fail(404, 'not_found');
      units = next;
    }
    return units;
  }

  function majorOf(v) {
    try {
      return F.cleanValue(F.BY_KEY.get('majorId'), v);
    } catch {
      return null;
    }
  }

  function staffFilter(user, query) {
    const out = { unitIds: unitFilter(user, query) };
    for (const key of ['level', 'programType', 'curriculumId', 'majorId']) {
      const v = get(query, key);
      if (!v) continue;
      const clean = key === 'majorId' ? majorOf(v) : CODE.test(v) ? v : null;
      if (typeof clean !== 'string' || !clean) throw invalid({ [key]: 'invalid' });
      out[key] = clean;
    }
    const year = get(query, 'admissionYear');
    if (year) {
      if (!YEAR.test(year)) throw invalid({ admissionYear: 'invalid' });
      out.admissionYear = year;
    }
    const sort = get(query, 'sort') || 'studentId';
    if (!SORTS.has(sort)) throw invalid({ sort: 'invalid' });
    out.sort = sort;
    return out;
  }

  const pageOf = (query, max) => ({
    limit: Math.max(1, Math.min(max, Math.floor(Number(get(query, 'limit'))) || Math.min(50, max))),
    offset: Math.max(0, Math.min(1000000, Math.floor(Number(get(query, 'offset'))) || 0)),
  });

  const publicFilter = (f) => Object.fromEntries(Object.entries(f).filter(([k, v]) => k !== 'unitIds' && v !== undefined && v !== ''));

  async function logView(user, filter, count, what) {
    try {
      await db.addClassListView({ id: crypto.randomUUID(), viewerId: user.id, filter: publicFilter(filter), count, what });
    } catch (err) {
      log.warn(`[class-lists] could not log a view (${err.code || 'failed'})`);
    }
  }

  async function filters(user) {
    if (staff(user)) {
      const tree = access.tree();
      const scope = scopeUnits(user);
      const inScope = (u) => scope === null || scope.includes(u.id) || [...tree.descendants(u.id)].some((id) => scope.includes(id));
      const units = (kind) => tree.list.filter((u) => u.kind === kind && u.active !== false && inScope(u));
      const option = (u) => ({ id: u.id, code: u.code, name: u.name });
      const hasStudents = async (u) => {
        const below = tree.descendants(u.id);
        const unitIds = scope === null ? [...below] : scope.filter((id) => below.has(id));
        return (await db.listClassList({ unitIds, limit: 1 })).total > 0;
      };
      const faculties = [];
      for (const u of units('faculty')) {
        if (!OFFICE_SUBTYPES.has(u.subtype) || await hasStudents(u)) faculties.push(option(u));
      }
      const curricula = typeof db.listCurricula === 'function' ? await db.listCurricula({}) : [];
      const year = new Date().getUTCFullYear();
      return {
        role: 'staff',
        campuses: units('campus').map(option),
        faculties,
        levels: F.listOf('level', lists()),
        programTypes: F.listOf('programType', lists()),
        statuses: F.listOf('studentStatus', lists()),
        curricula: curricula.map((c) => ({ id: c.id, code: c.code, name: c.name })),
        years: Array.from({ length: SHOWN_YEARS }, (_, i) => year - i),
      };
    }
    const own = await ownCohort(user);
    if (!own) throw fail(403, 'forbidden');
    const curriculum = typeof db.getCurriculum === 'function' ? await db.getCurriculum(own.curriculumId) : null;
    return { role: 'student', curriculum: curriculum ? { id: curriculum.id, code: curriculum.code, name: curriculum.name } : { id: own.curriculumId, code: own.curriculumId, name: null }, admissionYear: Number(own.admissionYear) };
  }

  async function list(user, query) {
    if (staff(user)) {
      const filter = staffFilter(user, query);
      const { limit, offset } = pageOf(query, PAGE_MAX);
      const out = await db.listClassList({ ...filter, limit, offset });
      await logView(user, filter, out.items.length, 'view');
      const statuses = new Map(F.listOf('studentStatus', lists()).map((s) => [s.key, s.name]));
      return {
        role: 'staff',
        total: out.total,
        items: out.items.map((r, i) => ({ seq: offset + i + 1, userId: r.userId, studentId: r.studentId, name: r.name, status: r.status, statusName: r.status ? statuses.get(r.status) || null : null, cohortGroup: r.cohortGroup })),
      };
    }
    const own = await ownCohort(user);
    if (!own) throw fail(403, 'forbidden');
    const sort = get(query, 'sort') || 'studentId';
    if (!SORTS.has(sort)) throw invalid({ sort: 'invalid' });
    const { limit, offset } = pageOf(query, STUDENT_PAGE);
    const out = await db.listClassList({ curriculumId: own.curriculumId, admissionYear: own.admissionYear, sort, limit, offset });
    return {
      role: 'student',
      total: out.total,
      items: out.items.map((r, i) => ({ seq: offset + i + 1, studentId: maskId(r.studentId), name: { en: maskName(r.name.en), th: maskName(r.name.th) }, cohortGroup: r.cohortGroup })),
    };
  }

  async function exportRows(user, query, what) {
    if (!staff(user)) throw fail(403, 'forbidden');
    const filter = staffFilter(user, query);
    const out = await db.listClassList({ ...filter, limit: EXPORT_MAX, offset: 0 });
    if (out.total > EXPORT_MAX) throw fail(409, 'too_many_rows');
    await logView(user, filter, out.items.length, what);
    await db.addRecordViews(out.items.map((r) => ({ id: crypto.randomUUID(), recordUserId: r.userId, viewerId: user.id, what: 'class_list' })));
    const lang = languages.askedOr(get(query, 'lang'), settings);
    const statuses = new Map(F.listOf('studentStatus', lists()).map((s) => [s.key, s.name[lang] || s.name.en]));
    const head = lang === 'en' ? ['No.', 'Student ID', 'Name', 'Status', 'Group'] : ['ลำดับ', 'รหัสนักศึกษา', 'ชื่อ-นามสกุล', 'สถานภาพ', 'กลุ่ม'];
    const rows = out.items.map((r, i) => [String(i + 1), r.studentId, r.name[lang] || r.name.en, statusText(r.status, statuses.get(r.status)), r.cohortGroup || '']);
    return { head, rows, lang, count: rows.length };
  }

  async function exportXlsx(user, query) {
    const t = await exportRows(user, query, 'export_xlsx');
    return { buffer: writeXlsx([{ name: t.lang === 'en' ? 'Class list' : 'ทะเบียนรายชื่อ', rows: [t.head, ...t.rows] }]), name: 'class-list.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }

  async function exportDocx(user, query) {
    const t = await exportRows(user, query, 'export_docx');
    const title = t.lang === 'en' ? 'Class list' : 'ทะเบียนรายชื่อ';
    const when = languages.printedTime(new Date(), t.lang, AR.settingsOf(settings).timezone);
    const printed = t.lang === 'en' ? `Printed at ${when} · ${t.count} ${t.count === 1 ? 'student' : 'students'}` : `พิมพ์เมื่อ ${when} · ${t.count} คน`;
    return { buffer: buildDocx({ title, lines: [printed], head: t.head, rows: t.rows }), name: 'class-list.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  }

  async function session(user) {
    return { own: Boolean(await ownCohort(user)), staff: staff(user) };
  }

  return { on, filters, list, exportXlsx, exportDocx, session, staff, maskId, maskName };
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createClassLists({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features }));
  return made.get(ctx.db);
}

module.exports = { createClassLists, forCtx, maskId, maskName, EXPORT_MAX };
