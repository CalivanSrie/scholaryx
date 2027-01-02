'use strict';

const R = require('./rules');
const { holdOwnFiles } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');

const KEYS = new Set(['version', 'fileIds', 'text']);
const VIEWS = ['open', 'done', 'all'];

module.exports = function submit(svc) {
  const { db } = svc;

  const blank = (a, userId) => ({
    assignmentId: a.id, userId, sectionId: a.sectionId, attempt: 0, fileIds: [], text: '', submittedAt: null, late: false, status: 'none', resubmitUntil: null, score: null, feedback: '',
    note: '', scoredBy: null, scoredAt: null, version: 0,
  });
  const visible = (a) => a.status !== 'draft' && (!a.opensAt || Date.parse(a.opensAt) <= svc.clock());
  const isOpen = (a, s) => a.status === 'published' && !(s && s.status === 'scored') && svc.clock() <= R.lastFor(a, s);

  svc.studentScore = (a, s, locked) => {
    if (!a.scoresReleased || !s || s.status !== 'scored') return { score: null, feedback: null, locked: false };
    if (locked) return { score: null, feedback: null, locked: true };
    return { score: s.score, feedback: s.feedback, locked: false };
  };

  svc.ownView = async (a, s, locked, { files = true } = {}) => {
    const sub = s || blank(a, '');
    return {
      status: sub.status, submittedAt: sub.submittedAt, late: sub.late, attempt: sub.attempt, resubmitUntil: sub.resubmitUntil, note: sub.status === 'returned' ? sub.note : '',
      ...svc.studentScore(a, s, locked), version: sub.version,
      ...(files ? { text: sub.text, files: (await svc.filesOf(a.sectionId, [s ? s.userId : ''], sub.fileIds)).map(svc.fileView) } : {}),
      open: isOpen(a, s), lastAt: new Date(R.lastFor(a, s)).toISOString(),
    };
  };

  svc.studentOf = async (user, a) => {
    if (!svc.rights.active(user) || !visible(a)) return null;
    return svc.rights.enrolment(user.id, a.sectionId);
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const view = svc.get(query, 'status') || 'all';
    if (!VIEWS.includes(view)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const terms = typeof db.listTerms === 'function' ? await db.listTerms() : [];
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    const enr = termId ? (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status)) : [];
    const sectionIds = [...new Set(enr.map((e) => e.sectionId))];
    const list = sectionIds.length ? (await db.listAssignments({ sectionIds, status: ['published', 'closed'], limit: 5000 })).filter(visible) : [];
    const subs = new Map(list.length ? (await svc.allSubmissions({ userId: user.id, assignmentIds: list.map((a) => a.id) })).map((s) => [s.assignmentId, s]) : []);
    const rows = list.filter((a) => view === 'all' || (view === 'open') === isOpen(a, subs.get(a.id)));
    const slice = rows.slice(offset, offset + limit);
    const lock = slice.some((a) => a.scoresReleased) ? await svc.lockInfo(user.id, [...new Set(slice.map((a) => a.sectionId))]) : { locked: new Set(), link: null };
    const { locked } = lock;
    const sections = new Map();
    for (const id of new Set(slice.map((a) => a.sectionId))) sections.set(id, await db.getSection(id));
    const items = [];
    for (const a of slice) {
      const s = sections.get(a.sectionId);
      items.push({
        id: a.id, sectionId: a.sectionId, courseCode: s ? s.courseCode : '', section: s ? s.section : '', title: a.title, dueAt: a.dueAt, lateUntil: a.lateUntil,
        latePenaltyPercent: a.latePenaltyPercent, maxScore: a.maxScore, status: a.status, submission: await svc.ownView(a, subs.get(a.id) || null, locked.has(a.sectionId), { files: false }),
      });
    }
    return {
      termId, terms: terms.filter((t) => t.status !== 'planning').map((t) => ({ id: t.id, name: t.name })), items, total: rows.length,
      lockLink: items.some((i) => i.submission.locked) ? lock.link : null,
    };
  };

  svc.view = async (user, id) => {
    const a = await svc.assignmentOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    const section = await db.getSection(a.sectionId);
    if (section && await svc.rights.teaches(user, section)) {
      const counts = (await db.submissionCounts([a.id], { userIds: await svc.countedStudents(section.id) }))[0] || { submitted: 0, late: 0, returned: 0, scored: 0 };
      return { teacher: true, timezone: svc.timezone(), assignment: await svc.fullAssignment(a, section), counts };
    }
    if (!section || !(await svc.studentOf(user, a))) throw svc.fail(404, 'not_found');
    const s = await db.getSubmission(a.id, user.id);
    const lock = a.scoresReleased && s && s.status === 'scored' ? await svc.lockInfo(user.id, [a.sectionId]) : { locked: new Set(), link: null };
    const locked = lock.locked.has(a.sectionId);
    const full = await svc.fullAssignment(a, section);
    delete full.gradeComponentId;
    delete full.scoresReleased;
    return { teacher: false, section: { courseCode: section.courseCode, section: section.section }, assignment: full, submission: await svc.ownView(a, s, locked), lockLink: locked ? lock.link : null };
  };

  svc.submitWork = async (user, id, body) => {
    const a = await svc.assignmentOf(id);
    if (!a || !(await svc.studentOf(user, a))) throw svc.fail(404, 'not_found');
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!KEYS.has(k)) fields[k] = 'unknown_setting';
    if (!Number.isInteger(given.version) || given.version < 0) fields.version = 'invalid';
    const fileIds = given.fileIds === undefined ? [] : given.fileIds;
    if (!Array.isArray(fileIds) || fileIds.length > a.maxFiles || new Set(fileIds).size !== fileIds.length || fileIds.some((f) => typeof f !== 'string' || !R.FILE_ID.test(f))) fields.fileIds = 'invalid';
    const rawText = given.text === undefined ? '' : given.text;
    const text = typeof rawText === 'string' ? svc.longText(rawText, R.LIMITS.text + 1) : null;
    if (text === null || Array.from(text).length > R.LIMITS.text || (text && !a.allowText)) fields.text = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const now = svc.clock();
    if (a.opensAt && now < Date.parse(a.opensAt)) throw svc.fail(409, 'not_open');
    if (a.status !== 'published') throw svc.fail(409, 'closed');
    const cur = await db.getSubmission(a.id, user.id);
    if (cur && cur.status === 'scored') throw svc.fail(409, 'already_scored');
    if (now > R.lastFor(a, cur)) throw svc.fail(409, 'closed');
    if ((cur ? cur.version : 0) !== given.version) throw svc.fail(409, 'submission_changed');
    for (const f of fileIds) if (!svc.files || !(await svc.files.meta(a.sectionId, user.id, f))) throw svc.invalid({ fileIds: 'invalid' });
    if (!fileIds.length && !text) throw svc.invalid({ text: 'empty' });
    const attempt = (cur ? cur.attempt : 0) + 1;
    if (attempt > R.LIMITS.attempts) throw svc.fail(409, 'too_many_attempts');
    const revising = Boolean(cur && cur.status === 'returned' && cur.resubmitUntil && now <= Date.parse(cur.resubmitUntil));
    const late = !revising && now > Date.parse(a.dueAt);
    const at = svc.nowIso();
    let saved;
    try {
      saved = await db.saveSubmission({
        ...(cur || blank(a, user.id)), userId: user.id, sectionId: a.sectionId, attempt, fileIds: [...fileIds], text, submittedAt: at, late, status: 'submitted', resubmitUntil: null, note: '',
        score: null, feedback: cur ? cur.feedback || '' : '',
      }, { expectedVersion: cur ? cur.version : 0, event: { what: attempt === 1 ? 'submitted' : 'resubmitted', late, by: user.id, at } });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'submission_changed');
      throw err;
    }
    return { submission: await svc.ownView(a, saved, false) };
  };

  svc.upload = async (user, sectionId, buffer, name) => {
    const section = await svc.sectionOf(sectionId);
    if (!section || !svc.files) throw svc.fail(404, 'not_found');
    const teacher = await svc.rights.teaches(user, section);
    if (!teacher && !(svc.rights.active(user) && await svc.rights.enrolment(user.id, section.id))) throw svc.fail(404, 'not_found');
    if (!(await svc.termOpen(section))) throw svc.fail(409, 'term_closed');
    const room = async () => {
      if (await svc.unusedCount(user, section.id) >= R.LIMITS.unused) throw svc.fail(409, 'too_many_files');
    };
    await room();
    const file = await svc.files.save(section.id, user.id, buffer, name, { room, turn: turnFor(svc.uploads, user, buffer) });
    return { file };
  };

  svc.download = async (user, id, fileId) => {
    const a = await svc.assignmentOf(id);
    if (!a || typeof fileId !== 'string' || !R.FILE_ID.test(fileId) || !svc.files) throw svc.fail(404, 'not_found');
    const section = await db.getSection(a.sectionId);
    if (!section) throw svc.fail(404, 'not_found');
    const teacher = await svc.rights.teaches(user, section);
    let owners = null;
    if ((a.attachmentIds || []).includes(fileId)) {
      if (teacher || await svc.studentOf(user, a)) owners = svc.attachmentOwners(a, section);
    } else if (teacher) {
      const s = (await svc.allSubmissions({ assignmentId: a.id })).find((x) => (x.fileIds || []).includes(fileId));
      if (s) owners = [s.userId];
    } else if (await svc.studentOf(user, a)) {
      const s = await db.getSubmission(a.id, user.id);
      if (s && (s.fileIds || []).includes(fileId)) owners = [user.id];
    }
    if (!owners) throw svc.fail(404, 'not_found');
    const [m] = await svc.filesOf(section.id, owners, [fileId]);
    const file = m ? await svc.files.read(section.id, m.owner, fileId) : null;
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  holdOwnFiles(svc, ['submitWork']);
};
