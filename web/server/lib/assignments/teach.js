'use strict';

const R = require('./rules');
const { holdOwnFiles } = require('../keyed-lock');
const { dutiesOutside, unitNameOf } = require('../academics/outside');

const FIELDS = ['title', 'instructions', 'attachmentIds', 'opensAt', 'dueAt', 'lateUntil', 'latePenaltyPercent', 'maxScore', 'maxFiles', 'allowText', 'gradeComponentId'];
const PUBLISHED_FIELDS = new Set(['title', 'instructions', 'attachmentIds', 'dueAt', 'lateUntil', 'latePenaltyPercent', 'gradeComponentId', 'maxScore']);
const FILTERS = ['none', 'submitted', 'returned', 'scored', 'late', 'missing'];
const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

module.exports = function teach(svc) {
  const { db } = svc;
  const plain = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});

  svc.pubAssignment = (a) => ({
    id: a.id, sectionId: a.sectionId, termId: a.termId, title: a.title, instructions: a.instructions, attachmentIds: a.attachmentIds, opensAt: a.opensAt, dueAt: a.dueAt, lateUntil: a.lateUntil,
    latePenaltyPercent: a.latePenaltyPercent, maxScore: a.maxScore, maxFiles: a.maxFiles, allowText: a.allowText, gradeComponentId: a.gradeComponentId, scoresReleased: a.scoresReleased,
    status: a.status, version: a.version, publishedAt: a.publishedAt, updatedAt: a.updatedAt,
  });

  svc.sheetOf = async (section) => {
    if (!svc.grades() || typeof db.getGradeSheet !== 'function') return null;
    return db.getGradeSheet(section.id);
  };
  svc.componentsOf = async (section) => {
    const sheet = await svc.sheetOf(section);
    return sheet ? (sheet.components || []).map((c) => ({ id: c.id, name: c.name, max: c.max })) : null;
  };

  async function readFields(user, section, body, { current = null, components = null, scored = 0 } = {}) {
    const given = plain(body);
    const fields = {};
    for (const k of Object.keys(given)) if (!FIELDS.includes(k) && k !== 'version') fields[k] = 'unknown_setting';
    const locked = current && current.status !== 'draft';
    if (locked) {
      for (const k of FIELDS) if (given[k] !== undefined && !PUBLISHED_FIELDS.has(k) && !same(given[k], current[k])) fields[k] = 'locked';
    }
    const pick = (k, fallback) => (given[k] !== undefined ? given[k] : current ? current[k] : fallback);
    const out = {};
    const title = svc.text(pick('title', ''), R.LIMITS.title + 1);
    if (!title || Array.from(title).length > R.LIMITS.title) fields.title = 'invalid';
    else out.title = title;
    const instructions = pick('instructions', '');
    if (typeof instructions !== 'string' || Array.from(svc.longText(instructions, R.LIMITS.instructions + 1)).length > R.LIMITS.instructions) fields.instructions = 'invalid';
    else out.instructions = svc.longText(instructions, R.LIMITS.instructions);
    const attachments = pick('attachmentIds', []);
    if (!Array.isArray(attachments) || attachments.length > R.LIMITS.attachments || new Set(attachments).size !== attachments.length || attachments.some((id) => typeof id !== 'string' || !R.FILE_ID.test(id))) {
      fields.attachmentIds = 'invalid';
    } else {
      const had = new Set(current ? current.attachmentIds || [] : []);
      for (const id of attachments) {
        if (had.has(id)) continue;
        if (!svc.files || !(await svc.files.meta(section.id, user.id, id))) fields.attachmentIds = 'invalid';
      }
      out.attachmentIds = [...attachments];
    }
    const opensRaw = pick('opensAt', null);
    out.opensAt = opensRaw === null || opensRaw === '' ? null : R.instant(opensRaw);
    if (opensRaw !== null && opensRaw !== '' && !out.opensAt) fields.opensAt = 'invalid';
    out.dueAt = R.instant(pick('dueAt', ''));
    if (!out.dueAt) fields.dueAt = 'invalid';
    const lateRaw = pick('lateUntil', null);
    out.lateUntil = lateRaw === null || lateRaw === '' ? null : R.instant(lateRaw);
    if (lateRaw !== null && lateRaw !== '' && !out.lateUntil) fields.lateUntil = 'invalid';
    if (out.dueAt && out.lateUntil && (Date.parse(out.lateUntil) < Date.parse(out.dueAt) || Date.parse(out.lateUntil) > Date.parse(out.dueAt) + R.LIMITS.lateDays * R.DAY)) fields.lateUntil = 'invalid';
    if (out.dueAt && out.opensAt && Date.parse(out.opensAt) >= Date.parse(out.dueAt)) fields.opensAt = 'invalid';
    if (locked && out.dueAt && Date.parse(out.dueAt) < Date.parse(current.dueAt)) fields.dueAt = 'not_earlier';
    if (locked && current.lateUntil && (!out.lateUntil || Date.parse(out.lateUntil) < Date.parse(current.lateUntil))) fields.lateUntil = 'not_earlier';
    const penalty = pick('latePenaltyPercent', 0);
    if (!Number.isInteger(penalty) || penalty < 0 || penalty > 100) fields.latePenaltyPercent = 'invalid';
    else out.latePenaltyPercent = penalty;
    const maxScore = pick('maxScore', 0);
    if (!R.twoDp(maxScore) || maxScore < 0 || maxScore > R.LIMITS.maxScore) fields.maxScore = 'invalid';
    else out.maxScore = maxScore;
    if (current && scored > 0 && out.maxScore !== undefined && out.maxScore !== Number(current.maxScore)) fields.maxScore = 'already_scored';
    const maxFiles = pick('maxFiles', 1);
    if (!Number.isInteger(maxFiles) || maxFiles < 0 || maxFiles > R.LIMITS.files) fields.maxFiles = 'invalid';
    else out.maxFiles = maxFiles;
    const allowText = pick('allowText', false);
    if (typeof allowText !== 'boolean') fields.allowText = 'invalid';
    else out.allowText = allowText;
    if (out.maxFiles === 0 && out.allowText === false) fields.maxFiles = 'nothing_to_hand_in';
    const comp = pick('gradeComponentId', null);
    if (comp === null || comp === '') out.gradeComponentId = null;
    else if (current && comp === current.gradeComponentId && given.gradeComponentId === undefined) out.gradeComponentId = comp;
    else if (typeof comp !== 'string' || !components || !components.some((c) => c.id === comp)) fields.gradeComponentId = 'invalid';
    else out.gradeComponentId = comp;
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return out;
  }

  const saving = async (a, expected) => {
    try {
      return await db.saveAssignment(a, { expectedVersion: expected });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'assignment_changed');
      throw err;
    }
  };
  const versionOf = (body) => {
    const v = plain(body).version;
    if (!Number.isInteger(v) || v < 1) throw svc.invalid({ version: 'invalid' });
    return v;
  };
  const editors = (a, user) => [...new Set([...(a.editors || []), user.id])];

  svc.owned = async (user, id) => {
    const a = await svc.assignmentOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    const section = await svc.teaching(user, a.sectionId);
    return { a, section };
  };

  svc.teachingList = async (user, query) => {
    if (!svc.rights.mayTeach(user)) return { termId: '', items: [] };
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const items = [];
    const outside = [];
    if (!termId) return { termId: '', items };
    for (const s of await db.listSections({ teacherId: user.id, termId, limit: 200 })) {
      if (!(await svc.rights.teaches(user, s))) {
        if (dutiesOutside(svc, user, s).includes('assignments')) outside.push({ sectionId: s.id, courseCode: s.courseCode, courseName: await svc.courseName(s.courseCode), section: s.section, unit: unitNameOf(svc.access, s) });
        continue;
      }
      items.push({
        sectionId: s.id, courseCode: s.courseCode, courseName: await svc.courseName(s.courseCode), section: s.section, termId: s.termId,
        students: (await db.listSectionEnrollments({ sectionId: s.id, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status)).length,
        assignments: await db.countAssignments({ sectionId: s.id }),
      });
    }
    return { termId, items, ...(outside.length ? { outside } : {}) };
  };

  svc.sectionView = async (user, sectionId, query) => {
    const section = await svc.teaching(user, sectionId);
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    if (status && !R.STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const filter = { sectionId: section.id, ...(status ? { status } : {}) };
    const list = await db.listAssignments({ ...filter, limit, offset });
    const total = await db.countAssignments(filter);
    const enrolled = await svc.countedStudents(section.id);
    const counts = new Map((await db.submissionCounts(list.map((a) => a.id), { userIds: enrolled })).map((c) => [c.assignmentId, c]));
    const students = enrolled.length;
    const g = svc.grades();
    const sheet = await svc.sheetOf(section);
    return {
      section: { id: section.id, courseCode: section.courseCode, courseName: await svc.courseName(section.courseCode), section: section.section, termId: section.termId },
      timezone: svc.timezone(),
      items: list.map((a) => {
        const c = counts.get(a.id) || { submitted: 0, late: 0, scored: 0, returned: 0 };
        return { ...svc.pubAssignment(a), counts: { students, submitted: c.submitted, late: c.late, returned: c.returned, missing: Math.max(0, students - c.submitted), scored: c.scored } };
      }),
      total,
      components: sheet ? (sheet.components || []).map((c) => ({ id: c.id, name: c.name, max: c.max })) : null,
      sheet: g && sheet ? { version: sheet.version, status: sheet.status } : null,
      canSendToGrades: Boolean(g && await g.rights.canEnter(user, section)),
    };
  };

  svc.create = async (user, sectionId, body) => {
    const section = await svc.teaching(user, sectionId);
    if (plain(body).version !== undefined) throw svc.invalid({ version: 'unknown_setting' });
    const values = await readFields(user, section, body, { components: await svc.componentsOf(section) });
    const now = svc.nowIso();
    const a = await saving({
      ...values, sectionId: section.id, termId: section.termId, unitId: section.unitId || null, scoresReleased: false, releasedAt: null, status: 'draft', editors: [user.id],
      createdBy: user.id, createdAt: now, publishedAt: null,
    }, 0);
    return { assignment: await svc.fullAssignment(a, section) };
  };

  svc.fullAssignment = async (a, section) => ({
    ...svc.pubAssignment(a),
    attachments: (await svc.filesOf(a.sectionId, svc.attachmentOwners(a, section), a.attachmentIds)).map(svc.fileView),
  });

  svc.update = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    if (version !== a.version) throw svc.fail(409, 'assignment_changed');
    const scored = a.status === 'draft' ? 0 : ((await db.submissionCounts([a.id]))[0] || {}).scored || 0;
    const values = await readFields(user, section, body, { current: a, components: await svc.componentsOf(section), scored });
    const saved = await saving({ ...a, ...values, editors: editors(a, user) }, a.version);
    return { assignment: await svc.fullAssignment(saved, section) };
  };

  svc.publish = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    if (a.status !== 'draft') throw svc.fail(409, 'not_draft');
    if (version !== a.version) throw svc.fail(409, 'assignment_changed');
    if (Date.parse(a.dueAt) <= svc.clock()) throw svc.fail(409, 'due_in_past');
    if (!(await svc.termOpen(section))) throw svc.fail(409, 'term_closed');
    const now = svc.nowIso();
    const saved = await saving({ ...a, status: 'published', publishedAt: now, editors: editors(a, user) }, a.version);
    svc.audit({ action: 'assignment_published', name: `${saved.id} ${section.id}` }, user);
    return { assignment: await svc.fullAssignment(saved, section) };
  };

  svc.closeAssignment = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    if (a.status !== 'published') throw svc.fail(409, 'not_published');
    if (version !== a.version) throw svc.fail(409, 'assignment_changed');
    const saved = await saving({ ...a, status: 'closed', editors: editors(a, user) }, a.version);
    return { assignment: await svc.fullAssignment(saved, section) };
  };

  svc.reopenAssignment = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    if (a.status !== 'closed') throw svc.fail(409, 'not_closed');
    if (version !== a.version) throw svc.fail(409, 'assignment_changed');
    if (!(await svc.termOpen(section))) throw svc.fail(409, 'term_closed');
    const saved = await saving({ ...a, status: 'published', editors: editors(a, user) }, a.version);
    svc.audit({ action: 'assignment_reopened', name: `${saved.id} ${section.id}` }, user);
    return { assignment: await svc.fullAssignment(saved, section) };
  };

  svc.remove = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    if (a.status !== 'draft') throw svc.fail(409, 'not_draft');
    try {
      await db.deleteAssignment(a.id, { expectedVersion: version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, err.field === 'not_draft' ? 'not_draft' : 'assignment_changed');
      throw err;
    }
    if (svc.files) {
      const used = await svc.usedFiles(section.id);
      for (const f of await svc.filesOf(section.id, svc.attachmentOwners(a, section), a.attachmentIds)) {
        if (!used.has(f.id)) await svc.files.remove(section.id, f.owner, f.id, async () => (await svc.usedFiles(section.id)).has(f.id));
      }
    }
    return { deleted: true };
  };

  svc.release = async (user, id, body) => {
    const { a, section } = await svc.owned(user, id);
    const version = versionOf(body);
    const released = plain(body).released;
    if (typeof released !== 'boolean') throw svc.invalid({ released: 'invalid' });
    if (a.status === 'draft') throw svc.fail(409, 'not_published');
    if (version !== a.version) throw svc.fail(409, 'assignment_changed');
    const saved = await saving({ ...a, scoresReleased: released, releasedAt: released ? svc.nowIso() : a.releasedAt, editors: editors(a, user) }, a.version);
    return { assignment: await svc.fullAssignment(saved, section) };
  };

  svc.submissionsView = async (user, id, query) => {
    const { a, section } = await svc.owned(user, id);
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    if (status && !FILTERS.includes(status)) throw svc.invalid({ status: 'invalid' });
    const subs = new Map((await svc.allSubmissions({ assignmentId: a.id })).map((s) => [s.userId, s]));
    const roster = (await svc.enrolments(section.id)).filter((e) => R.COUNTED.includes(e.status) || (e.status === 'withdrawn' && subs.has(e.userId)))
      .sort((x, y) => (x.userId < y.userId ? -1 : x.userId > y.userId ? 1 : 0));
    const keep = (e) => {
      const s = subs.get(e.userId);
      const st = s ? s.status : 'none';
      if (!status) return true;
      if (status === 'late') return Boolean(s && s.submittedAt && s.late);
      if (status === 'missing') return !(s && s.submittedAt) && st !== 'scored';
      return st === status;
    };
    const rows = roster.filter(keep);
    const slice = rows.slice(offset, offset + limit);
    const names = await svc.namesOf(slice.map((e) => e.userId));
    const items = [];
    for (const e of slice) {
      const s = subs.get(e.userId) || null;
      const u = names.get(e.userId);
      items.push({
        userId: e.userId, studentId: u ? u.studentId || '' : '', name: u ? u.name || '' : '', enrollment: e.status, readOnly: !R.COUNTED.includes(e.status),
        status: s ? s.status : 'none', submittedAt: s ? s.submittedAt : null, late: Boolean(s && s.late), attempt: s ? s.attempt : 0,
        files: s ? (await svc.filesOf(section.id, [e.userId], s.fileIds)).map(svc.fileView) : [], text: s ? s.text : '', score: s ? s.score : null, feedback: s ? s.feedback : '',
        note: s ? s.note : '', resubmitUntil: s ? s.resubmitUntil : null, version: s ? s.version : 0,
      });
    }
    return { assignment: svc.pubAssignment(a), items, total: rows.length };
  };

  holdOwnFiles(svc, ['create', 'update']);
};
