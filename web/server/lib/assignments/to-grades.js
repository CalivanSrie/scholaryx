'use strict';

const R = require('./rules');

const CHUNK = 200;

module.exports = function toGrades(svc) {
  const { db } = svc;

  async function gather(user, sectionId) {
    const g = svc.grades();
    if (!g) throw svc.fail(404, 'not_found');
    const section = await svc.teaching(user, sectionId);
    await g.assertEnter(user, section);
    const sheet = await db.getGradeSheet(section.id);
    const assignments = await db.listAssignments({ sectionId: section.id, status: ['published', 'closed'], limit: 5000 });
    const rows = await g.currentRows(section);
    const students = rows.filter((r) => r.enrollment === 'enrolled');
    const submissions = assignments.length ? await svc.allSubmissions({ assignmentIds: assignments.map((a) => a.id) }) : [];
    const components = sheet ? sheet.components || [] : [];
    const result = R.gradeValues({ assignments, submissions, userIds: students.map((r) => r.userId), components, now: svc.clock() });
    const overwrite = students.filter((r) => Object.entries(result.values.get(r.userId) || {}).some(([part, value]) => {
      const had = (r.scores || {})[part];
      return had !== undefined && had !== null && Number(had) !== value;
    })).length;
    return { g, section, sheet, students, components, result, overwrite };
  }

  svc.gradePreview = async (user, sectionId) => {
    const { sheet, students, components, result, overwrite } = await gather(user, sectionId);
    return {
      sheet: sheet ? { version: sheet.version, status: sheet.status } : null,
      students: students.length,
      overwrite,
      open: result.open,
      unscored: result.unscored,
      components: components.map((c) => {
        const list = result.assignments.filter((a) => a.gradeComponentId === c.id);
        return { id: c.id, name: c.name, max: c.max, assignments: list.length, maxScore: R.halfUp(list.reduce((n, a) => n + Number(a.maxScore), 0)) };
      }).filter((c) => c.assignments > 0),
    };
  };

  svc.sendToGrades = async (user, sectionId, body) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    for (const k of Object.keys(given)) if (k !== 'sheetVersion' && k !== 'overwrite') throw svc.invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(given.sheetVersion) || given.sheetVersion < 0) throw svc.invalid({ sheetVersion: 'invalid' });
    if (given.overwrite !== undefined && (!Number.isInteger(given.overwrite) || given.overwrite < 0)) throw svc.invalid({ overwrite: 'invalid' });
    const { g, section, sheet, students, result, overwrite } = await gather(user, sectionId);
    if (sheet && sheet.status !== 'open') throw svc.fail(409, 'sheet_locked');
    if ((sheet ? sheet.version : 0) !== given.sheetVersion) throw svc.fail(409, 'sheet_changed');
    if (result.open) throw svc.fail(409, 'still_open', { count: result.open });
    if (result.unscored) throw svc.fail(409, 'unscored', { count: result.unscored });
    if (overwrite && given.overwrite !== overwrite) throw svc.fail(409, 'overwrite_unconfirmed', { count: overwrite });
    const items = students.filter((r) => result.values.has(r.userId)).map((r) => ({ userId: r.userId, version: r.version, scores: result.values.get(r.userId) }));
    let written = 0;
    const failed = [];
    let sheetVersion = given.sheetVersion;
    for (let i = 0; i < items.length; i += CHUNK) {
      const out = await g.saveEntries(user, section.id, { sheetVersion, items: items.slice(i, i + CHUNK) });
      sheetVersion = out.sheetVersion;
      for (const r of out.results) {
        if (r.ok) written += 1;
        else failed.push({ userId: r.userId, error: r.error });
      }
    }
    if (result.assignments.length) {
      const at = svc.nowIso();
      await db.addSubmissionEvents(result.assignments.map((a) => ({ assignmentId: a.id, userId: '', what: 'sent_to_grades', late: false, from: null, to: String(written), by: user.id, at })));
    }
    svc.audit({ action: 'assignment_scores_to_grades', name: `${section.id} ${written}` }, user);
    return { written, failed };
  };
};
