'use strict';

const LIMIT = 5000;
const USER_LIMIT = 50000;
const IGNORE_FIELDS = ['check', 'ref', 'reason', 'until', 'unitId', 'by', 'at'];
const filled = (v) => typeof v === 'string' && v.trim() !== '';
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const byRef = (a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
const isStudent = (u) => (Array.isArray(u.roles) && u.roles.length ? u.roles.some((r) => r && r.roleId === 'student') : !u.orgUnitId && u.role === 'student');
const personLabel = (u) => `${u.studentId || ''} ${u.name || ''}`.trim();
const sectionLabel = (s) => `${s.courseCode} ${s.section} · ${s.termId}`;
const unitName = (n) => (n && typeof n === 'object' ? (filled(n.en) ? n.en : n.th || '') : '');

module.exports = function qualityJson({ data, persist, copy, ConflictError }) {
  data.qualityIgnores = data.qualityIgnores || [];
  const A = () => data.academics || {};
  const list = (k) => (Array.isArray(A()[k]) ? A()[k] : []);
  const users = () => (Array.isArray(data.users) ? data.users : []);
  const live = (u) => u && u.active !== false;

  const SOURCES = {
    students_no_advisor: (f) => users().filter((u) => live(u) && isStudent(u) && !filled(u.advisorId))
      .map((u) => ({ ref: u.id, label: personLabel(u), unitId: u.orgUnitId || f.rootId, detail: ['no_advisor'] })),
    students_advisor_unconfirmed: (f) => users().filter((u) => live(u) && isStudent(u) && filled(u.advisorId) && (u.advisorRecords || '') !== u.advisorId)
      .map((u) => ({ ref: u.id, label: personLabel(u), unitId: u.orgUnitId || f.rootId, detail: ['advisor_unconfirmed'] })),
    sections_no_teacher: (f) => {
      const terms = new Set(f.termIds || []);
      return list('sections').filter((s) => terms.has(s.termId) && !(Array.isArray(s.teacherIds) && s.teacherIds.length))
        .map((s) => ({ ref: s.id, label: sectionLabel(s), unitId: s.unitId || f.rootId, detail: ['no_teacher'] }));
    },
    terms_no_dates: (f) => list('terms').filter((t) => !filled(t.startsOn) || !filled(t.endsOn))
      .map((t) => ({ ref: t.id, label: t.id, unitId: f.rootId, detail: [...(filled(t.startsOn) ? [] : ['no_start']), ...(filled(t.endsOn) ? [] : ['no_end'])] })),
    terms_no_events: (f) => {
      const terms = new Set(f.termIds || []);
      const kinds = new Map();
      for (const e of list('events')) {
        if (!terms.has(e.termId)) continue;
        if (!kinds.has(e.termId)) kinds.set(e.termId, new Set());
        kinds.get(e.termId).add(e.kind);
      }
      return list('terms').filter((t) => terms.has(t.id)).map((t) => {
        const k = kinds.get(t.id) || new Set();
        const detail = [...(k.has('registration') ? [] : ['no_registration']), ...(k.has('midterm') || k.has('final') ? [] : ['no_exams']), ...(k.has('grade_submission') ? [] : ['no_grade_deadline'])];
        return { ref: t.id, label: t.id, unitId: f.rootId, detail };
      }).filter((r) => r.detail.length);
    },
    courses_no_english: (f) => list('courses').filter((c) => c.active !== false && !filled((c.name || {}).en))
      .map((c) => ({ ref: c.code, label: `${c.code} ${(c.name || {}).th || ''}`.trim(), unitId: c.unitId || f.rootId, detail: ['no_english_name'] })),
    curricula_no_courses: (f) => list('curricula').filter((c) => c.active !== false && !(Array.isArray(c.courses) && c.courses.length))
      .map((c) => ({ ref: c.id, label: c.code, unitId: c.unitId || f.rootId, detail: ['no_courses'] })),
    accounts_no_unit: (f) => users().filter((u) => live(u) && !u.orgUnitId)
      .map((u) => ({ ref: u.id, label: personLabel(u), unitId: f.rootId, detail: ['no_unit'] })),
    org_units_no_code: (f) => (Array.isArray(data.orgUnits) ? data.orgUnits : []).filter((u) => u.active !== false && !filled(u.code))
      .map((u) => ({ ref: u.id, label: unitName(u.name) || u.id, unitId: f.rootId, detail: ['no_code'] })),
    exam_slots_no_room: (f) => {
      const terms = new Set(f.termIds || []);
      return (Array.isArray(data.examSlots) ? data.examSlots : []).filter((s) => s.status === 'published' && terms.has(s.termId) && !(Array.isArray(s.rooms) && s.rooms.length))
        .map((s) => ({ ref: s.id, label: `${s.sectionId} · ${s.kind}`, unitId: s.unitId || f.rootId, detail: ['no_room'] }));
    },
    grades_missing: (f) => {
      const ended = new Set(list('terms').filter((t) => filled(t.endsOn) && t.endsOn < f.today && t.status !== 'closed').map((t) => t.id));
      const sheets = new Map((Array.isArray(data.gradeSheets) ? data.gradeSheets : []).map((s) => [s.sectionId, s]));
      const taught = new Set(list('enrollments').filter((e) => e.status === 'enrolled').map((e) => e.sectionId));
      return list('sections').filter((s) => ended.has(s.termId) && taught.has(s.id)).map((s) => {
        const sheet = sheets.get(s.id);
        const status = sheet ? sheet.status || 'open' : '';
        if (status === 'approved' || status === 'published') return null;
        return { ref: s.id, label: sectionLabel(s), unitId: s.unitId || f.rootId, detail: [sheet ? `sheet_${status}` : 'no_sheet'] };
      }).filter(Boolean);
    },
    fee_items_unpriced: (f) => (Array.isArray(data.feeItems) ? data.feeItems : []).filter((x) => x.active === true && Number(x.defaultSatang) === 0)
      .map((x) => ({ ref: x.id, label: x.code, unitId: x.unitId || f.rootId, detail: ['unpriced'] })),
  };

  const activeIgnore = (check, today) => {
    const out = new Map();
    for (const i of data.qualityIgnores) if (i.check === check && i.until >= today) out.set(i.ref, i);
    return out;
  };

  function matched(check, f = {}) {
    const src = SOURCES[check];
    if (!src) return null;
    const units = Array.isArray(f.unitIds) ? new Set(f.unitIds.map(String)) : null;
    const refs = Array.isArray(f.refs) ? new Set(f.refs.map(String)) : null;
    const ignores = activeIgnore(check, String(f.today || ''));
    const want = f.ignored === 'all' ? null : f.ignored === true;
    return src(f)
      .filter((r) => (!units || units.has(r.unitId)) && (!refs || refs.has(r.ref)))
      .filter((r) => want === null || ignores.has(r.ref) === want)
      .map((r) => {
        const i = ignores.get(r.ref);
        return { ...r, ignore: i ? { id: i.id, reason: i.reason, until: i.until, version: i.version } : null };
      });
  }

  const ignoreRow = (i) => i && copy(i);

  return {
    async qualityCount(check, f = {}) {
      const rows = matched(check, f);
      if (!rows) throw new ConflictError('check');
      return rows.length;
    },

    async qualityList(check, f = {}) {
      const rows = matched(check, f);
      if (!rows) throw new ConflictError('check');
      rows.sort(byRef);
      const from = off(f.offset);
      return { items: rows.slice(from, from + lim(f.limit === undefined ? 50 : f.limit)), total: rows.length };
    },

    async qualityTwoStepUsers({ roleIds = [] } = {}) {
      const ids = new Set((Array.isArray(roleIds) ? roleIds : []).map(String));
      return users()
        .filter((u) => live(u) && !(u.twoFactor && u.twoFactor.enabled))
        .filter((u) => (Array.isArray(u.roles) && u.roles.length ? u.roles.some((r) => r && ids.has(r.roleId)) : ids.has(u.role)))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, USER_LIMIT)
        .map(copy);
    },

    async getQualityIgnore(id) {
      return ignoreRow(data.qualityIgnores.find((i) => i.id === id) || null);
    },

    async findQualityIgnore(check, ref) {
      return ignoreRow(data.qualityIgnores.find((i) => i.check === check && i.ref === ref) || null);
    },

    async listQualityIgnores({ check, refs, activeOn = '', limit = LIMIT } = {}) {
      const wanted = Array.isArray(refs) ? new Set(refs.map(String)) : null;
      return data.qualityIgnores
        .filter((i) => (!check || i.check === check) && (!wanted || wanted.has(i.ref)) && (!activeOn || i.until >= activeOn))
        .sort((a, b) => (a.check < b.check ? -1 : a.check > b.check ? 1 : byRef(a, b)))
        .slice(0, Math.max(0, Math.min(USER_LIMIT, Math.floor(Number(limit) || 0))))
        .map(copy);
    },

    async saveQualityIgnore(row, { expectedVersion = 0 } = {}) {
      const i = data.qualityIgnores.findIndex((x) => x.id === row.id);
      const cur = i >= 0 ? data.qualityIgnores[i] : null;
      if (expectedVersion === 0) {
        if (cur || data.qualityIgnores.some((x) => x.check === row.check && x.ref === row.ref)) throw new ConflictError('exists');
      } else if (!cur || cur.version !== expectedVersion || cur.check !== row.check || cur.ref !== row.ref) throw new ConflictError('version');
      const next = { id: row.id };
      for (const k of IGNORE_FIELDS) next[k] = row[k] === undefined ? null : row[k];
      next.version = cur ? cur.version + 1 : 1;
      if (cur) data.qualityIgnores[i] = next;
      else data.qualityIgnores.push(next);
      await persist();
      return copy(next);
    },

    async deleteQualityIgnore(id, { expectedVersion } = {}) {
      const i = data.qualityIgnores.findIndex((x) => x.id === id);
      if (i < 0) return false;
      if (data.qualityIgnores[i].version !== expectedVersion) throw new ConflictError('version');
      data.qualityIgnores.splice(i, 1);
      await persist();
      return true;
    },
  };
};
