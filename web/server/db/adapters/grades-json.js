'use strict';

const crypto = require('node:crypto');
const { newestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const SHEET_FIELDS = ['termId', 'courseCode', 'unitId', 'mode', 'components', 'cutoffs', 'showScores', 'status', 'round', 'digest', 'scale', 'caseId', 'returned', 'signatures', 'editors', 'deciders', 'releaseOn', 'publishedAt', 'publishedBy'];
const GRADE_FIELDS = ['userId', 'termId', 'sectionId', 'courseCode', 'courseName', 'credits', 'creditPattern', 'letter', 'points', 'gpa', 'earn', 'register', 'scaleVersion', 'source', 'status', 'publishedAt', 'publishedBy', 'caseId', 'unitId'];
const GRADE_PATCH = ['letter', 'points', 'gpa', 'earn', 'register', 'scaleVersion', 'source', 'status', 'caseId', 'publishedAt', 'publishedBy'];

function sheetRow(s, version, now, createdAt) {
  const out = { sectionId: s.sectionId };
  for (const k of SHEET_FIELDS) out[k] = s[k] === undefined ? null : JSON.parse(JSON.stringify(s[k]));
  out.mode = out.mode || 'letter';
  out.components = Array.isArray(out.components) ? out.components : [];
  out.cutoffs = out.cutoffs && typeof out.cutoffs === 'object' ? out.cutoffs : {};
  out.showScores = out.showScores === true;
  out.status = out.status || 'open';
  out.round = Number(out.round) || 0;
  out.signatures = Array.isArray(out.signatures) ? out.signatures : [];
  out.editors = Array.isArray(out.editors) ? out.editors : [];
  out.deciders = out.deciders && typeof out.deciders === 'object' ? out.deciders : {};
  out.version = version;
  out.createdAt = createdAt || now;
  out.updatedAt = now;
  return out;
}

function gradeRow(g) {
  const out = { id: g.id || `gr_${crypto.randomBytes(12).toString('base64url')}` };
  for (const k of GRADE_FIELDS) out[k] = g[k] === undefined ? null : JSON.parse(JSON.stringify(g[k]));
  out.status = out.status || 'current';
  out.gpa = out.gpa === true;
  out.earn = out.earn === true;
  out.register = out.register === true;
  out.version = Number(g.version) || 1;
  return out;
}

module.exports = function gradesJson({ data, persist, copy, ConflictError }) {
  data.gradeSheets = data.gradeSheets || [];
  data.gradeEntries = data.gradeEntries || [];
  data.grades = data.grades || [];
  data.gradeChanges = data.gradeChanges || [];
  data.gradeAudit = data.gradeAudit || [];
  data.gradeViews = data.gradeViews || [];
  const nowIso = () => new Date().toISOString();
  const auditRow = (r) => ({
    id: r.id || crypto.randomUUID(), at: r.at || nowIso(), by: r.by || 'system', sectionId: r.sectionId || null, userId: r.userId || null, what: r.what,
    from: r.from === undefined || r.from === null ? null : String(r.from), to: r.to === undefined || r.to === null ? null : String(r.to), reason: r.reason || '', caseId: r.caseId || null,
  });
  const sheetOf = (id) => data.gradeSheets.find((s) => s.sectionId === id) || null;
  const sheetMatches = ({ termId, unitIds, status, sectionIds } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const ids = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    const statuses = asList(status);
    return (s) => (!termId || s.termId === termId) && (!units || units.has(s.unitId)) && (!ids || ids.has(s.sectionId)) && (!statuses || statuses.includes(s.status));
  };
  const gradeMatches = ({ userId, termId, sectionId, courseCode, unitIds, studentUnitIds, letter, status = 'current' } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const homes = Array.isArray(studentUnitIds) ? new Set(studentUnitIds) : null;
    const homeOf = homes ? new Map((data.users || []).map((u) => [u.id, u.orgUnitId || null])) : null;
    const statuses = asList(status);
    return (g) => (!userId || g.userId === userId) && (!termId || g.termId === termId) && (sectionId === undefined || sectionId === null || g.sectionId === sectionId)
      && (!courseCode || g.courseCode === courseCode) && (!units || units.has(g.unitId)) && (!homes || homes.has(homeOf.get(g.userId))) && (!letter || g.letter === letter)
      && (!statuses || statuses.includes(g.status));
  };
  const duplicate = (g, ignore = null) => g.status === 'current' && data.grades.some((x) => x !== ignore && x.status === 'current' && x.userId === g.userId && x.termId === g.termId && x.courseCode === g.courseCode);
  const sectionUnits = () => new Map((data.academics && data.academics.sections ? data.academics.sections : []).map((s) => [s.id, s.unitId || null]));
  const changeMatches = ({ kind, sectionId, userId, status, createdBy, caseId, unitIds, importUnitIds, mine } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const importUnits = Array.isArray(importUnitIds) ? new Set(importUnitIds) : null;
    const byUnit = Boolean(units || importUnits);
    const unitOf = byUnit ? sectionUnits() : null;
    const caseUnits = byUnit ? new Map((data.cases || []).map((x) => [x.id, x.unitId || null])) : null;
    const placeOf = (c) => (c.sectionId ? unitOf.get(c.sectionId) || null : (c.caseId && caseUnits.get(c.caseId)) || null);
    const inUnits = (c) => (c.kind === 'import' && importUnits ? importUnits.has(placeOf(c)) : !units || units.has(placeOf(c)));
    const own = mine && mine.userId ? { id: String(mine.userId), sections: new Set(Array.isArray(mine.sectionIds) ? mine.sectionIds : []) } : null;
    const isMine = (c) => Boolean(own) && ((c.createdBy === own.id
      && (own.sections.has(c.sectionId) || (c.kind === 'appeal' && (c.items || []).some((i) => i && i.userId === own.id))))
      || (c.kind === 'appeal' && own.sections.has(c.sectionId)));
    const reach = (c) => (!byUnit && !own) || (byUnit && inUnits(c)) || isMine(c);
    return (c) => (!kind || c.kind === kind) && (!sectionId || c.sectionId === sectionId) && (!createdBy || c.createdBy === createdBy) && (!caseId || c.caseId === caseId)
      && (!statuses || statuses.includes(c.status)) && (!userId || (c.items || []).some((i) => i && i.userId === userId)) && reach(c);
  };
  const auditMatches = ({ sectionId, userId, unitIds, except } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const unitOf = units ? sectionUnits() : null;
    const notUser = except && except.userId ? except.userId : null;
    const notSections = new Set(except && Array.isArray(except.sectionIds) ? except.sectionIds : []);
    return (a) => (!sectionId || a.sectionId === sectionId) && (!userId || a.userId === userId) && (!units || !a.sectionId || units.has(unitOf.get(a.sectionId)))
      && (!notUser || a.userId !== notUser) && (!a.sectionId || !notSections.has(a.sectionId));
  };

  return {
    async getGradeSheet(sectionId) {
      const s = sheetOf(sectionId);
      return s ? copy(s) : null;
    },

    async listGradeSheets({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.gradeSheets.filter(sheetMatches(filter)).sort((a, b) => a.courseCode.localeCompare(b.courseCode) || a.sectionId.localeCompare(b.sectionId));
      return page(list, limit, offset).map(copy);
    },

    async saveGradeSheet(sheet, { expectedVersion = 0 } = {}) {
      const i = data.gradeSheets.findIndex((s) => s.sectionId === sheet.sectionId);
      const cur = i >= 0 ? data.gradeSheets[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const saved = sheetRow(sheet, (cur ? cur.version : 0) + 1, nowIso(), cur ? cur.createdAt : null);
      if (cur) data.gradeSheets[i] = saved;
      else data.gradeSheets.push(saved);
      await persist();
      return copy(saved);
    },

    async listGradeEntries(sectionId) {
      return data.gradeEntries.filter((e) => e.sectionId === sectionId).sort((a, b) => a.userId.localeCompare(b.userId)).map(copy);
    },

    async saveGradeEntries(sectionId, { sheetVersion, items = [], editor = null } = {}) {
      const sheet = sheetOf(sectionId);
      if (!sheet || sheet.version !== Number(sheetVersion) || sheet.status !== 'open') throw new ConflictError('sheet');
      const out = [];
      const at = nowIso();
      for (const { entry, expectedVersion, audit = [] } of items) {
        const i = data.gradeEntries.findIndex((e) => e.sectionId === sectionId && e.userId === entry.userId);
        const cur = i >= 0 ? data.gradeEntries[i] : null;
        if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) {
          out.push({ userId: entry.userId, ok: false, error: 'entry_changed', current: cur ? copy(cur) : null });
          continue;
        }
        const saved = {
          sectionId, userId: entry.userId, scores: copy(entry.scores || {}), total: entry.total === undefined ? null : entry.total, proposed: entry.proposed || null,
          letter: entry.letter || null, override: entry.override === true, reason: entry.reason || '', version: (cur ? cur.version : 0) + 1, updatedAt: at, updatedBy: entry.updatedBy || editor || '',
        };
        if (cur) data.gradeEntries[i] = saved;
        else data.gradeEntries.push(saved);
        data.gradeAudit.push(...audit.map(auditRow));
        out.push({ userId: entry.userId, ok: true, version: saved.version });
      }
      if (editor && out.some((r) => r.ok) && !sheet.editors.includes(editor)) sheet.editors.push(editor);
      await persist();
      return out;
    },

    async publishGrades(sectionId, { sheetVersion, grades = [], at, by } = {}) {
      const sheet = sheetOf(sectionId);
      if (!sheet || sheet.version !== Number(sheetVersion) || sheet.status !== 'approved') throw new ConflictError('version');
      const rows = grades.map(gradeRow);
      const keys = new Set();
      for (const g of rows) {
        const key = `${g.userId}|${g.termId}|${g.courseCode}`;
        if (keys.has(key) || duplicate(g)) throw new ConflictError('duplicate');
        keys.add(key);
      }
      data.grades.push(...rows);
      sheet.status = 'published';
      sheet.publishedAt = at || nowIso();
      sheet.publishedBy = by || 'system';
      sheet.version += 1;
      sheet.updatedAt = nowIso();
      await persist();
      return { sheet: copy(sheet), grades: rows.map(copy) };
    },

    async createGrades(list, { audit = null } = {}) {
      const created = [];
      const duplicates = [];
      (Array.isArray(list) ? list : []).forEach((g, index) => {
        const row = gradeRow(g);
        if (duplicate(row) || data.grades.some((x) => x.id === row.id)) {
          duplicates.push(index);
          return;
        }
        data.grades.push(row);
        created.push(copy(row));
      });
      if (audit) {
        data.gradeAudit.push(...created.map((g) => ({
          id: crypto.randomUUID(), at: nowIso(), by: audit.by || 'system', sectionId: g.sectionId || null, userId: g.userId, what: 'grade', from: null, to: g.letter, reason: audit.reason || '', caseId: audit.caseId || null,
        })));
      }
      await persist();
      return { created, duplicates };
    },

    async getGrade(id) {
      const g = data.grades.find((x) => x.id === id);
      return g ? copy(g) : null;
    },

    async listGrades({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.grades.filter(gradeMatches(filter))
        .sort((a, b) => a.userId.localeCompare(b.userId) || a.termId.localeCompare(b.termId) || a.courseCode.localeCompare(b.courseCode) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async updateGrade(id, patch, { expectedVersion } = {}) {
      const g = data.grades.find((x) => x.id === id);
      if (!g || g.version !== Number(expectedVersion)) throw new ConflictError('version');
      const next = { ...g };
      for (const k of GRADE_PATCH) if (patch[k] !== undefined) next[k] = patch[k];
      if (duplicate(next, g)) throw new ConflictError('duplicate');
      Object.assign(g, next, { version: g.version + 1 });
      await persist();
      return copy(g);
    },

    async updateGrades(list) {
      const given = Array.isArray(list) ? list : [];
      const staged = new Map();
      const now = (x) => staged.get(x.id) || x;
      const out = given.map(({ id, patch, expectedVersion }) => {
        const g = data.grades.find((x) => x.id === id);
        const cur = g && now(g);
        if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
        const next = { ...cur };
        for (const k of GRADE_PATCH) if (patch && patch[k] !== undefined) next[k] = patch[k];
        next.version = cur.version + 1;
        if (next.status === 'current' && data.grades.some((x) => x.id !== id && now(x).status === 'current' && now(x).userId === next.userId && now(x).termId === next.termId && now(x).courseCode === next.courseCode)) throw new ConflictError('duplicate');
        staged.set(id, next);
        return copy(next);
      });
      for (const g of data.grades) if (staged.has(g.id)) Object.assign(g, staged.get(g.id));
      await persist();
      return out;
    },

    async countGrades({ termId, unitIds, courseCode } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const counts = new Map();
      for (const g of data.grades) {
        if (g.status !== 'current' || (termId && g.termId !== termId) || (courseCode && g.courseCode !== courseCode) || (units && !units.has(g.unitId))) continue;
        const key = `${g.sectionId || ''}\n${g.letter}`;
        const c = counts.get(key) || { count: 0, gpaCount: 0, gpaPoints: 0 };
        c.count += 1;
        if (g.gpa === true && typeof g.points === 'number' && Number.isFinite(g.points)) {
          c.gpaCount += 1;
          c.gpaPoints += Math.round(g.points * 100);
        }
        counts.set(key, c);
      }
      return [...counts.entries()].map(([key, c]) => {
        const [sectionId, letter] = key.split('\n');
        return { sectionId: sectionId || null, letter, ...c };
      }).sort((a, b) => String(a.sectionId).localeCompare(String(b.sectionId)) || a.letter.localeCompare(b.letter));
    },

    async gradeTracker({ termId, unitIds, status, limit = 50, offset = 0 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const sheets = new Map(data.gradeSheets.filter((s) => s.termId === termId).map((s) => [s.sectionId, s.status]));
      const all = (data.academics && data.academics.sections ? data.academics.sections : [])
        .filter((s) => s.termId === termId && (!units || units.has(s.unitId)))
        .map((s) => ({ s, status: sheets.get(s.id) || 'open' }));
      const counts = { open: 0, submitted: 0, approved: 0, published: 0 };
      for (const x of all) counts[x.status] = (counts[x.status] || 0) + 1;
      const list = all.filter((x) => !status || x.status === status)
        .sort((a, b) => a.s.courseCode.localeCompare(b.s.courseCode) || String(a.s.section).localeCompare(String(b.s.section)) || a.s.id.localeCompare(b.s.id));
      const picked = page(list, limit, offset);
      const ids = new Set(picked.map((x) => x.s.id));
      const enrolled = new Map();
      for (const e of data.academics.enrollments || []) if (ids.has(e.sectionId) && e.status === 'enrolled') enrolled.set(e.sectionId, (enrolled.get(e.sectionId) || 0) + 1);
      return { items: picked.map((x) => ({ section: copy(x.s), status: x.status, students: enrolled.get(x.s.id) || 0 })), total: list.length, counts };
    },

    async createGradeChange(c) {
      if (data.gradeChanges.some((x) => x.id === c.id)) throw new ConflictError('id');
      const row = {
        id: c.id, kind: c.kind, sectionId: c.sectionId || null, unitId: c.unitId || null, createdBy: c.createdBy, items: copy(c.items || []), reason: c.reason || '', status: c.status || 'pending',
        caseId: c.caseId || null, digest: c.digest || '', createdAt: c.createdAt || nowIso(), decidedAt: c.decidedAt || null,
      };
      data.gradeChanges.push(row);
      await persist();
      return copy(row);
    },

    async getGradeChange(id) {
      const c = data.gradeChanges.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async listGradeChanges({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.gradeChanges.filter(changeMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return page(list, limit, offset).map(copy);
    },

    async countGradeChanges(filter = {}) {
      return data.gradeChanges.filter(changeMatches(filter)).length;
    },

    async updateGradeChange(id, patch, { from } = {}) {
      const c = data.gradeChanges.find((x) => x.id === id);
      if (!c) return null;
      const allowed = asList(from);
      if (allowed && !allowed.includes(c.status)) return null;
      for (const k of ['status', 'caseId', 'decidedAt']) if (patch[k] !== undefined) c[k] = patch[k];
      await persist();
      return copy(c);
    },

    async addGradeAudit(rows) {
      const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean).map(auditRow);
      data.gradeAudit.push(...list);
      if (list.length) await persist();
      return list.map(copy);
    },

    async listGradeAudit({ limit = 200, offset = 0, ...filter } = {}) {
      const list = newestWrittenFirst(data.gradeAudit.filter(auditMatches(filter)), (a, b) => b.at.localeCompare(a.at));
      return page(list, limit, offset).map(copy);
    },

    async countGradeAudit(filter = {}) {
      return data.gradeAudit.filter(auditMatches(filter)).length;
    },

    async addGradeView(v) {
      const row = { id: v.id || crypto.randomUUID(), studentId: v.studentId, viewerId: v.viewerId, at: v.at || nowIso(), what: v.what };
      data.gradeViews.push(row);
      await persist();
      return copy(row);
    },

    async addGradeViews(list) {
      const at = nowIso();
      const rows = (Array.isArray(list) ? list : []).map((v) => ({ id: v.id || crypto.randomUUID(), studentId: v.studentId, viewerId: v.viewerId, at: v.at || at, what: v.what }));
      if (!rows.length) return 0;
      data.gradeViews.push(...rows);
      await persist();
      return rows.length;
    },

    async listGradeViews({ studentId, limit = 200 } = {}) {
      return data.gradeViews.filter((v) => v.studentId === studentId).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
        .slice(0, Math.max(0, Math.min(1000, Number(limit) || 0))).map(copy);
    },

    async countGradeViewsBefore({ before }) {
      return data.gradeViews.filter((v) => v.at < before).length;
    },

    async deleteGradeViewsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.gradeViews = data.gradeViews.filter((v) => {
        if (removed >= max || !(v.at < before)) return true;
        removed += 1;
        return false;
      });
      if (removed) await persist();
      return removed;
    },
  };
};
