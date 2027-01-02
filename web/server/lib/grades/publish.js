'use strict';

const crypto = require('node:crypto');
const S = require('./scale');
const { sealOk, signingKey } = require('./digest');
const { saveAll } = require('../workflow/start-with');

function createPublish(svc) {
  const { db } = svc;
  const reported = new Set();

  async function sendBack(section, sheet) {
    const reopened = await svc.reopenFrom(sheet.caseId, { by: 'system', returned: { at: svc.nowIso(), stepId: 'system', byName: 'system', note: 'sheet_changed' } });
    if (!reopened) return { published: false, reason: 'changed' };
    const info = await svc.infoOf(section);
    svc.audit({ action: 'grade_sheet_returned', name: `${info.courseCode} ${info.section} ${info.termId}: sheet_changed` });
    for (const t of await svc.teachersOf(section)) svc.mails.sheetReturned(t, info, { system: true });
    return { published: false, reason: 'sheet_changed' };
  }

  async function release(sectionId, { by = 'system' } = {}) {
    return svc.serial(`sheet:${sectionId}`, async () => {
      const section = await db.getSection(sectionId);
      const sheet = section ? await db.getGradeSheet(sectionId) : null;
      if (!section || !sheet || sheet.status !== 'approved') return { published: false, reason: 'not_approved' };
      const rows = await svc.currentRows(section);
      const digest = await svc.digestOf(section, sheet, sheet.scale, rows);
      const key = signingKey(svc.settings);
      const sigs = sheet.signatures || [];
      const steps = new Set(sigs.map((s) => s.step));
      const sealed = Boolean(key) && svc.SEALED_STEPS.every((s) => steps.has(s))
        && sigs.every((s) => s.digest === sheet.digest && sealOk(key, s, { sectionId, round: sheet.round }));
      if (digest !== sheet.digest || !sealed) return sendBack(section, sheet);
      const course = await db.getCourse(section.courseCode);
      const at = svc.nowIso();
      const scale = sheet.scale;
      const grades = rows.filter((r) => r.letter).map((r) => {
        const f = S.flagsOf(scale, r.letter) || { points: null, gpa: false, earn: false, register: false };
        return {
          id: `gr_${crypto.randomBytes(12).toString('base64url')}`, userId: r.userId, termId: section.termId, sectionId, courseCode: section.courseCode,
          courseName: course ? course.name : { en: section.courseCode, th: section.courseCode }, credits: course ? Number(course.credits) : 0,
          creditPattern: course ? course.creditPattern || '' : '', letter: r.letter, points: f.points, gpa: f.gpa, earn: f.earn, register: f.register,
          scaleVersion: svc.config().scaleVersion, source: 'sheet', status: 'current', version: 1, publishedAt: at, publishedBy: by, caseId: sheet.caseId,
          unitId: section.unitId || null,
        };
      });
      try {
        await saveAll(db, [
          ['publishGrades', sectionId, { sheetVersion: sheet.version, grades, at, by }],
          ['addGradeAudit', [{ by, sectionId, what: 'sheet', from: 'approved', to: 'published', caseId: sheet.caseId }]],
        ]);
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        svc.log.warn(`[grades] could not publish ${sectionId} (${err.field || 'conflict'})`);
        if (err.field === 'duplicate') throw svc.fail(409, 'grade_duplicate');
        return { published: false, reason: err.field || 'conflict' };
      }
      const info = await svc.infoOf(section);
      svc.audit({ action: 'grade_sheet_published', name: `${info.courseCode} ${info.section} ${info.termId}: ${grades.length}` });
      const students = await svc.namesOf(grades.map((g) => g.userId));
      for (const g of grades) svc.mails.resultsPublished(students.get(g.userId), info);
      return { published: true, count: grades.length };
    });
  }

  async function releaseDue() {
    const out = { published: 0, returned: 0 };
    const today = svc.today();
    const due = [];
    for (let offset = 0; ; offset += 500) {
      const list = await db.listGradeSheets({ status: 'approved', limit: 500, offset });
      for (const s of list) if (!s.releaseOn || s.releaseOn <= today) due.push(s.sectionId);
      if (list.length < 500) break;
    }
    for (const id of due) {
      let r;
      try {
        r = await release(id, { by: 'system' });
      } catch (err) {
        out.failed = (out.failed || 0) + 1;
        if (!reported.has(id)) {
          reported.add(id);
          if (!err || err.code !== 'grade_duplicate') svc.log.warn(`[grades] release of ${id} failed (${(err && (err.code || err.message)) || 'failed'})`);
          const section = await db.getSection(id);
          const info = section ? await svc.infoOf(section) : { courseCode: id, section: '', termId: '' };
          svc.audit({ action: 'grade_sheet_publish_failed', name: `${info.courseCode} ${info.section} ${info.termId}: ${(err && err.code) || 'failed'}` });
        }
        continue;
      }
      reported.delete(id);
      if (r.published) out.published += 1;
      else if (r.reason === 'sheet_changed') out.returned += 1;
    }
    return out;
  }

  return { release, releaseDue };
}

module.exports = { createPublish };
