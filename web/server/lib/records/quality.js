'use strict';

const languages = require('../languages');
const { allAccounts } = require('../account-facts');
const F = require('./fields');
const R = require('./rights');

const CHUNK = 500;
const MAX_PAGE = 100;

function requiredKeys(settings) {
  return F.REQUIRED.filter((key) => {
    const lang = key.startsWith('name.') ? key.slice(5) : '';
    return !lang || languages.isEnabled(lang, settings);
  });
}

function createQuality({ db, access, settings, store, keep = () => true }) {
  async function report(viewer, { limit, offset } = {}) {
    const size = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(limit)) || 50));
    const from = Math.max(0, Math.floor(Number(offset)) || 0);
    const required = requiredKeys(settings);
    const counts = Object.fromEntries(required.map((key) => [key, 0]));
    const students = (await allAccounts(db, { active: true }, (u) => u.id !== viewer.id && R.hasRecord(access, u) && access.can(viewer, 'records.manage', R.targetOf(u)) && keep(u)))
      .sort((a, b) => String(a.studentId).localeCompare(String(b.studentId)));
    const items = [];
    let readable = 0;
    for (let i = 0; i < students.length; i += CHUNK) {
      const part = students.slice(i, i + CHUNK);
      const rows = new Map((await db.listStudentRecords({ userIds: part.map((u) => u.id), limit: CHUNK })).map((r) => [r.userId, r]));
      for (const student of part) {
        const seen = R.visibleKeys(access, viewer, student);
        if (!required.some((key) => seen.has(key))) continue;
        readable += 1;
        const { values } = store.recordOf(rows.get(student.id) || null, student);
        const missing = required.filter((key) => seen.has(key) && F.isEmpty(values[key]) && !(key === 'registered.province' && F.foreignAddress(values, 'registered') && !F.isEmpty(values['registered.city'])));
        if (!missing.length) continue;
        for (const key of missing) counts[key] += 1;
        items.push({ student: { id: student.id, name: student.name, studentId: student.studentId }, missing });
      }
    }
    return { required, total: readable, incomplete: items.length, counts, items: items.slice(from, from + size), limit: size, offset: from };
  }

  return { report };
}

module.exports = { createQuality, requiredKeys };
