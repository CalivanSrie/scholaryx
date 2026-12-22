'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const str = (v) => (v === undefined || v === null ? '' : String(v));

function nameOf(user, open) {
  const th = str(open['name.th']);
  const en = str(open['name.en']);
  return { en: en || th || str(user.name), th: th || en || str(user.name) };
}

module.exports = function classListsJson({ data, persist, copy }) {
  data.classListViews = data.classListViews || [];
  data.recordViews = data.recordViews || [];

  function matches(f) {
    const units = Array.isArray(f.unitIds) ? new Set(f.unitIds) : null;
    const year = f.admissionYear === undefined || f.admissionYear === null || f.admissionYear === '' ? null : str(f.admissionYear);
    return (u, open) => u.active !== false
      && (!units || units.has(u.orgUnitId || null))
      && (!f.level || str(open.level) === f.level)
      && (!f.programType || str(open.programType) === f.programType)
      && (!f.curriculumId || str(open.curriculumId) === f.curriculumId)
      && (!f.majorId || str(open.majorId) === f.majorId)
      && (year === null || str(open['admission.year']) === year);
  }

  return {
    async listClassList(filter = {}) {
      const users = new Map((data.users || []).map((u) => [u.id, u]));
      const ok = matches(filter);
      const found = [];
      for (const r of data.studentRecords || []) {
        const u = users.get(r.userId);
        const open = r.open || {};
        if (!u || !ok(u, open)) continue;
        found.push({ userId: u.id, studentId: str(u.studentId), name: nameOf(u, open), status: open.status ? str(open.status) : null, cohortGroup: open.cohortGroup ? str(open.cohortGroup) : null });
      }
      const byName = filter.sort === 'name';
      found.sort((a, b) => (byName ? a.name.th.localeCompare(b.name.th, 'th') || a.studentId.localeCompare(b.studentId) : a.studentId.localeCompare(b.studentId) || a.userId.localeCompare(b.userId)));
      return { items: page(found, filter.limit === undefined ? 50 : filter.limit, filter.offset).map(copy), total: found.length };
    },

    async addClassListView(v) {
      const row = { id: v.id || crypto.randomUUID(), viewerId: str(v.viewerId), at: v.at || new Date().toISOString(), filter: copy(v.filter || {}), count: Number(v.count) || 0, what: v.what };
      data.classListViews.push(row);
      await persist();
      return copy(row);
    },

    async listClassListViews({ viewerId, limit = 200, offset = 0 } = {}) {
      const list = data.classListViews.filter((v) => !viewerId || v.viewerId === viewerId).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      return page(list, limit, offset).map(copy);
    },

    async addRecordViews(list) {
      const at = new Date().toISOString();
      const rows = (Array.isArray(list) ? list : []).map((v) => ({ id: v.id || crypto.randomUUID(), recordUserId: v.recordUserId, viewerId: v.viewerId, at: v.at || at, what: v.what }));
      if (!rows.length) return 0;
      data.recordViews.push(...rows);
      await persist();
      return rows.length;
    },
  };
};
