'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const crypto = require('node:crypto');
const AR = require('../academics/rules');
const store = require('../records/store');
const { createAcademics } = require('../academics');
const { createBase, sha, addDays, daysBetween, readIntSettings } = require('../exams/common');
const { createLive, personal } = require('../exams/live');
const { createFileArea } = require('../assistance/files');
const { turnFor } = require('../upload-quota');

const TYPES = { class: 'absences.class', makeup: 'absences.makeup', termleave: 'absences.termleave' };
const KINDS = ['class', 'missed_exam', 'term_leave'];
const REASONS = ['sick', 'personal', 'activity', 'family', 'other'];
const DEFAULTS = { missedExamDays: 7, classLeaveDaysBefore: 0, classLeaveDaysAfter: 7, termLeaveMaxTerms: 4 };
const LIMITS = { missedExamDays: [1, 60], classLeaveDaysBefore: [0, 60], classLeaveDaysAfter: [0, 60], termLeaveMaxTerms: [1, 12] };
const KEYS = new Set(['kind', 'termId', 'from', 'to', 'sectionIds', 'examSlotId', 'reasonCode', 'note', 'shareNote', 'evidenceIds']);
const REQUEST_ID = /^abs_[0-9a-f-]{36}$/;
const COUNTED = new Set(['enrolled', 'audit']);
const OPEN_TERM = new Set(['planning', 'registration']);
const DB_METHODS = ['getAbsenceRequest', 'listAbsenceRequests', 'countAbsenceRequests', 'saveAbsenceRequest', 'getSection', 'listSections', 'listSectionEnrollments', 'listTerms'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const typeOfKind = (kind) => (kind === 'class' ? TYPES.class : kind === 'missed_exam' ? TYPES.makeup : TYPES.termleave);

function readSettings(given) {
  return readIntSettings(given, DEFAULTS, LIMITS, (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  });
}

async function termLeaveBlock({ db, studentId, termId }) {
  if (typeof db.countAbsenceRequests !== 'function') return null;
  const n = await db.countAbsenceRequests({ userId: studentId, termId, kind: 'term_leave', status: 'approved' });
  return n ? { code: 'term_leave', link: { href: '/absences', label: { en: 'Leave of absence', th: 'การลาพักการศึกษา' } } } : null;
}

(function registerBlock() {
  let blocks = null;
  try {
    blocks = require('../registration/blocks');
  } catch {
    blocks = null;
  }
  if (blocks && typeof blocks.useBlock === 'function') blocks.useBlock({ key: 'term_leave', feature: 'absences', blocked: termLeaveBlock });
}());

function overall(entries) {
  const list = entries.map((e) => e.status);
  if (!list.length || list.some((s) => s === 'pending')) return 'pending';
  const approved = list.filter((s) => s === 'approved').length;
  if (approved === list.length) return 'approved';
  if (approved) return 'partly_approved';
  if (list.every((s) => s === 'withdrawn')) return 'withdrawn';
  if (list.some((s) => s === 'returned')) return 'returned';
  return list.some((s) => s === 'rejected') ? 'rejected' : 'withdrawn';
}

function createAbsenceService({ db, settings, access, features = null, engine = () => null, mail = null, uploads = null, exams = () => null, records = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, mail, log, feature: 'absences', tag: 'absences' });
  const live = createLive({ db, access });
  const files = uploads && uploads.dir ? createFileArea(uploads.dir, 'absence-evidence') : null;
  const locks = new Map();
  const baseOn = svc.on;
  svc.on = () => supported(db) && baseOn();
  svc.academics = createAcademics({ db, settings, access });
  svc.config = () => svc.settingsOf('absences', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.termLeaveBlock = termLeaveBlock;
  const serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };

  const digestOf = (r) => sha({ id: r.id, userId: r.userId, kind: r.kind, termId: r.termId, from: r.from, to: r.to, sectionIds: r.sectionIds, examSlotId: r.examSlotId, reasonCode: r.reasonCode, sealed: r.sealed, evidenceIds: r.evidenceIds });
  const noteOf = (r) => {
    if (!r.sealed) return '';
    try {
      return store.unseal(r.sealed).note || '';
    } catch {
      return '';
    }
  };
  const out = (r, { note = false } = {}) => ({
    id: r.id, kind: r.kind, termId: r.termId, from: r.from, to: r.to, sectionIds: r.sectionIds, examSlotId: r.examSlotId, reasonCode: r.reasonCode, shareNote: r.shareNote,
    evidenceIds: note ? r.evidenceIds : [], status: r.status, caseIds: r.caseIds, makeupSlotId: r.makeupSlotId, createdAt: r.createdAt, decidedAt: r.decidedAt, ...(note ? { note: noteOf(r) } : {}),
  });
  const requestOr404 = async (id) => {
    const r = typeof id === 'string' && REQUEST_ID.test(id) ? await db.getAbsenceRequest(id) : null;
    if (!r) throw svc.fail(404, 'not_found');
    return r;
  };
  const examSvc = () => {
    const x = exams();
    return x && typeof x.on === 'function' && x.on() ? x : null;
  };

  svc.saveEvidence = async (user, buffer) => {
    if (!svc.isStudent(user) || !files) throw svc.fail(404, 'not_found');
    store.requireKey();
    try {
      const ref = await files.save(user.id, buffer, { turn: turnFor(uploads, user, buffer) });
      return { evidence: { id: ref.id, size: ref.size, type: ref.ext } };
    } catch (err) {
      if (err.code === 'records_key_missing') throw svc.fail(503, 'records_key_missing');
      if (err.code === 'too_many_files') throw svc.fail(409, 'too_many_files');
      throw err;
    }
  };

  svc.me = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const list = await db.listAbsenceRequests({ userId: user.id, limit: 200 });
    const termId = await svc.academics.currentTermId();
    const terms = (await db.listTerms()).map((t) => ({ id: t.id, name: t.name, status: t.status, startsOn: t.startsOn, endsOn: t.endsOn }));
    const sections = [];
    if (termId) {
      for (const e of (await db.listSectionEnrollments({ userId: user.id, termId })).filter((x) => COUNTED.has(x.status))) {
        const s = await db.getSection(e.sectionId);
        if (s) sections.push({ id: s.id, courseCode: s.courseCode, section: s.section });
      }
    }
    const x = examSvc();
    const slots = [];
    if (x && termId) {
      const today = svc.today();
      for (const s of await db.listExamSlots({ userId: user.id, termId, live: true, limit: 200 })) {
        if (!s.published || !s.published.date || s.published.date > today || daysBetween(s.published.date, today) > svc.config().missedExamDays) continue;
        const section = await db.getSection(s.sectionId);
        slots.push({ id: s.id, kind: s.kind, date: s.published.date, courseCode: section ? section.courseCode : '' });
      }
    }
    return { requests: list.map((r) => out(r, { note: true })), termId, terms, sections, missable: slots, settings: svc.config(), reasons: REASONS };
  };

  async function readCommon(body, fields) {
    const reasonCode = body.reasonCode;
    if (!REASONS.includes(reasonCode)) fields.reasonCode = 'invalid';
    if (body.note !== undefined && typeof body.note !== 'string') fields.note = 'invalid';
    const note = svc.longText(body.note || '', 1000);
    if (body.shareNote !== undefined && typeof body.shareNote !== 'boolean') fields.shareNote = 'invalid';
    return { reasonCode, note, shareNote: body.shareNote === true };
  }

  svc.create = async (user, body) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!KEYS.has(k)) fields[k] = 'unknown_setting';
    if (!KINDS.includes(body.kind)) throw svc.invalid({ ...fields, kind: 'invalid' });
    const common = await readCommon(body, fields);
    const evidenceIds = Array.isArray(body.evidenceIds) ? [...new Set(body.evidenceIds)] : body.evidenceIds === undefined ? [] : null;
    if (!evidenceIds || evidenceIds.length > 5 || evidenceIds.some((id) => typeof id !== 'string' || !files || !files.find(user.id, id))) fields.evidenceIds = 'invalid';
    const cfg = svc.config();
    const today = svc.today();
    const req = { id: `abs_${crypto.randomUUID()}`, userId: user.id, kind: body.kind, termId: null, from: null, to: null, sectionIds: [], examSlotId: null, ...common, evidenceIds: evidenceIds || [] };
    const contexts = [];
    if (body.kind === 'class') {
      const term = typeof body.termId === 'string' && AR.TERM_ID.test(body.termId) ? await svc.termById(body.termId) : null;
      if (!term) fields.termId = 'invalid';
      if (!AR.validDate(body.from)) fields.from = 'invalid';
      if (!AR.validDate(body.to) || (AR.validDate(body.from) && (body.to < body.from || daysBetween(body.from, body.to) > 60))) fields.to = 'invalid';
      const ids = Array.isArray(body.sectionIds) ? [...new Set(body.sectionIds)] : [];
      if (!ids.length || ids.length > 12) fields.sectionIds = 'invalid';
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const mine = new Set((await db.listSectionEnrollments({ userId: user.id, termId: term.id })).filter((e) => COUNTED.has(e.status)).map((e) => e.sectionId));
      for (const id of ids) {
        const s = mine.has(id) ? await db.getSection(id) : null;
        if (!s) throw svc.invalid({ sectionIds: 'not_enrolled' });
        contexts.push({ sectionId: s.id, teachers: [...(s.teacherIds || [])], unitId: s.unitId || null });
      }
      if (today < addDays(body.from, -cfg.classLeaveDaysBefore) || today > addDays(body.from, cfg.classLeaveDaysAfter)) throw svc.fail(409, 'leave_window_closed');
      Object.assign(req, { termId: term.id, from: body.from, to: body.to, sectionIds: ids });
    } else if (body.kind === 'missed_exam') {
      const x = examSvc();
      if (!x) throw svc.fail(409, 'exams_unavailable');
      const slot = typeof body.examSlotId === 'string' && /^exs_[0-9a-f-]{36}$/.test(body.examSlotId) ? await db.getExamSlot(body.examSlotId) : null;
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const seated = slot && slot.published && slot.status !== 'cancelled' ? (await db.listExamSeats({ slotId: slot.id, userId: user.id })).length > 0 : false;
      if (!slot || !seated) throw svc.invalid({ examSlotId: 'invalid' });
      const date = slot.published.date;
      if (today < date || daysBetween(date, today) > cfg.missedExamDays) throw svc.fail(409, 'missed_exam_window_closed');
      const open = await db.listAbsenceRequests({ userId: user.id, kind: 'missed_exam', status: ['pending', 'approved', 'partly_approved'], limit: 200 });
      if (open.some((r) => r.examSlotId === slot.id)) throw svc.fail(409, 'request_exists');
      const section = await db.getSection(slot.sectionId);
      contexts.push({ sectionId: slot.sectionId, teachers: section ? [...(section.teacherIds || [])] : [], unitId: section ? section.unitId || null : null });
      Object.assign(req, { termId: slot.termId, from: date, to: date, sectionIds: [slot.sectionId], examSlotId: slot.id });
    } else {
      const term = typeof body.termId === 'string' && AR.TERM_ID.test(body.termId) ? await svc.termById(body.termId) : null;
      if (!term) fields.termId = 'invalid';
      if (Object.keys(fields).length) throw svc.invalid(fields);
      if (!OPEN_TERM.has(term.status)) throw svc.fail(409, 'term_started');
      const mine = await db.listAbsenceRequests({ userId: user.id, kind: 'term_leave', limit: 200 });
      if (mine.some((r) => r.termId === term.id && ['pending', 'approved'].includes(r.status))) throw svc.fail(409, 'request_exists');
      if (mine.filter((r) => r.status === 'approved' || r.status === 'pending').length >= cfg.termLeaveMaxTerms) throw svc.fail(409, 'term_leave_limit');
      contexts.push({ sectionId: null, teachers: [], unitId: null });
      Object.assign(req, { termId: term.id, from: term.startsOn || null, to: term.endsOn || null });
    }
    if (req.note || req.evidenceIds.length) store.requireKey();
    const e = svc.requireEngine();
    const { note, ...rest } = req;
    const row = { ...rest, sealed: note ? store.seal({ note }) : null, status: 'pending', caseIds: contexts.map((c) => ({ sectionId: c.sectionId, caseId: `wf_${crypto.randomBytes(12).toString('base64url')}`, status: 'pending' })), makeupSlotId: null, decidedAt: null };
    const saved = await db.saveAbsenceRequest(row, { expectedVersion: 0 });
    const digest = digestOf(saved);
    const started = [];
    try {
      for (let i = 0; i < contexts.length; i += 1) {
        const c = contexts[i];
        const entry = saved.caseIds[i];
        const what = { class: { en: 'Class leave', th: 'ลาเรียน' }, missed_exam: { en: 'Missed exam', th: 'ขาดสอบ' }, term_leave: { en: 'Leave of absence', th: 'ลาพักการศึกษา' } }[req.kind];
        await e.start({
          id: entry.caseId, type: typeOfKind(req.kind), subjectUserId: user.id, createdBy: user.id, unitId: user.orgUnitId || null,
          title: { en: `${what.en} ${req.termId}`, th: `${what.th} ${req.termId}` },
          payload: { absenceId: saved.id, ...(c.sectionId ? { sectionId: c.sectionId } : {}), count: contexts.length, digest },
          ...(c.teachers.length ? { context: { teachers: c.teachers } } : {}),
        });
        started.push(entry.caseId);
      }
    } catch (err) {
      for (const id of started) await e.cancel(id, user.id, { authorised: true }).catch(() => {});
      const now = await db.getAbsenceRequest(saved.id);
      if (now) await db.saveAbsenceRequest({ ...now, status: 'withdrawn', caseIds: now.caseIds.map((x) => ({ ...x, status: 'withdrawn' })) }, { expectedVersion: now.version }).catch(() => {});
      throw err;
    }
    return { request: out(await db.getAbsenceRequest(saved.id), { note: true }) };
  };

  svc.withdraw = async (user, id) => {
    const r = await requestOr404(id);
    if (r.userId !== user.id) throw svc.fail(404, 'not_found');
    if (r.status !== 'pending') throw svc.fail(409, 'case_closed');
    const e = svc.requireEngine();
    for (const x of r.caseIds.filter((c) => c.status === 'pending')) {
      const c = await db.getCase(x.caseId);
      if (c && c.status === 'pending') await e.cancel(c.id, user.id, { authorised: true });
    }
    await serial(r.id, async () => {
      const now = await db.getAbsenceRequest(r.id);
      const caseIds = now.caseIds.map((x) => (x.status === 'pending' ? { ...x, status: 'withdrawn' } : x));
      await db.saveAbsenceRequest({ ...now, caseIds, status: overall(caseIds), decidedAt: svc.nowIso() }, { expectedVersion: now.version });
    });
    return { request: out(await db.getAbsenceRequest(r.id), { note: true }) };
  };

  async function teachesAny(user, r) {
    if (svc.held(user) || user.active === false) return [];
    const mine = [];
    for (const id of r.sectionIds || []) {
      const s = await db.getSection(id);
      if (s && (s.teacherIds || []).includes(user.id)) mine.push(id);
    }
    return mine;
  }

  async function approverOf(user, r) {
    if (svc.held(user) || user.active === false) return null;
    for (const x of r.caseIds.filter((e) => e.status === 'pending')) {
      const c = await db.getCase(x.caseId);
      if (c && c.status === 'pending' && (await svc.eligible(c, user, null))) return c;
    }
    return null;
  }

  const seesEvidence = (c) => c.steps.filter((s) => s.status === 'active').some((s) => !personal(s));

  svc.view = async (user, id) => {
    const r = await requestOr404(id);
    if (r.userId === user.id) return { request: out(r, { note: true }), role: 'own' };
    const student = await db.findUserById(r.userId);
    if (!student) throw svc.fail(404, 'not_found');
    const person = svc.person(student);
    if (svc.can(user, 'absences.manage', student)) return { request: out(r, { note: true }), student: person, role: 'office' };
    if (r.kind !== 'term_leave' && (await teachesAny(user, r)).length) return { request: { ...out(r), ...(r.shareNote ? { note: noteOf(r) } : {}) }, student: person, role: 'teacher' };
    if (isConfirmedAdvisor(user, student) && !svc.held(user)) return { request: out(r), student: person, role: 'advisor' };
    const c = await approverOf(user, r);
    if (c) return { request: { ...out(r, { note: false }), evidenceIds: seesEvidence(c) ? r.evidenceIds : [], ...(r.shareNote ? { note: noteOf(r) } : {}) }, student: person, role: 'approver' };
    throw svc.fail(404, 'not_found');
  };

  svc.evidence = async (user, id, fileId) => {
    const r = await requestOr404(id);
    const own = r.userId === user.id;
    if (!own) {
      const student = await db.findUserById(r.userId);
      if (!student) throw svc.fail(404, 'not_found');
      let allowed = svc.can(user, 'absences.manage', student);
      if (!allowed) {
        const c = await approverOf(user, r);
        allowed = Boolean(c) && seesEvidence(c);
      }
      if (!allowed) throw svc.fail(404, 'not_found');
    }
    if (!files || typeof fileId !== 'string' || !r.evidenceIds.includes(fileId)) throw svc.fail(404, 'not_found');
    const file = await files.read(r.userId, fileId);
    if (!file) throw svc.fail(404, 'not_found');
    if (!own) svc.audit({ action: 'absence_evidence_viewed', name: `${r.id} ${fileId}` }, user);
    return file;
  };

  const FROM_STATUS = { studying: ['leave'], leave: ['studying', null] };

  function latestLeaves(list, terms) {
    const latest = new Map();
    for (const r of list) {
      const t = terms.get(r.termId);
      const prev = latest.get(r.userId);
      if (!prev || String((terms.get(prev.termId) || {}).startsOn || prev.termId) < String((t || {}).startsOn || r.termId)) latest.set(r.userId, r);
    }
    return [...latest.values()];
  }

  function followUpOf(r, term, rec) {
    const target = term && (term.status === 'closed' || term.status === 'grading') ? 'studying' : 'leave';
    const current = rec && rec.open && typeof rec.open.status === 'string' ? rec.open.status : null;
    return current !== target && FROM_STATUS[target].includes(current) ? { target, current } : null;
  }

  async function followUps(user, unitIds) {
    if (!features || typeof features.on !== 'function' || !features.on('studentRecords') || typeof db.getStudentRecord !== 'function') return [];
    const terms = new Map((await db.listTerms()).map((t) => [t.id, t]));
    const list = await db.listAbsenceRequests({ kind: 'term_leave', status: 'approved', ...(unitIds ? { unitIds } : {}), limit: 500 });
    const latest = latestLeaves(list, terms).filter((r) => r.userId !== user.id);
    const records = new Map();
    if (typeof db.listStudentRecords === 'function') {
      for (let i = 0; i < latest.length; i += 500) for (const rec of await db.listStudentRecords({ userIds: latest.slice(i, i + 500).map((r) => r.userId), limit: 500 })) records.set(rec.userId, rec);
    }
    const found = [];
    for (const r of latest) {
      const row = followUpOf(r, terms.get(r.termId), records.get(r.userId));
      if (row) found.push({ r, ...row });
    }
    const users = await svc.namesOf(found.slice(0, 200).map((x) => x.r.userId));
    const rows = [];
    for (const x of found.slice(0, 200)) {
      const student = users.get(x.r.userId);
      if (student) rows.push({ absenceId: x.r.id, termId: x.r.termId, student: svc.person(student), current: x.current, target: x.target });
    }
    return rows;
  }

  svc.office = async (user, query) => {
    if (!svc.can(user, 'absences.manage')) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['absences.manage'], svc.get(query, 'unitId'));
    const kind = svc.get(query, 'kind');
    const status = svc.get(query, 'status');
    if (kind && !KINDS.includes(kind)) throw svc.invalid({ kind: 'invalid' });
    if (status && !['pending', 'approved', 'partly_approved', 'rejected', 'returned', 'withdrawn'].includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(unitIds ? { unitIds } : {}), ...(kind ? { kind } : {}), ...(status ? { status } : {}) };
    const list = (await db.listAbsenceRequests({ ...filter, limit, offset })).filter((r) => r.userId !== user.id);
    const users = await svc.namesOf(list.map((r) => r.userId));
    return {
      items: list.map((r) => ({ ...out(r), student: svc.person(users.get(r.userId)) })),
      total: await db.countAbsenceRequests(filter),
      recordStatus: offset === 0 ? await followUps(user, unitIds) : [],
      canAskStatus: svc.can(user, 'records.manage'),
    };
  };

  svc.askRecordStatus = async (user, id) => {
    const r = await requestOr404(id);
    const student = await db.findUserById(r.userId);
    if (!student || !svc.can(user, 'absences.manage', student) || student.id === user.id) throw svc.fail(404, 'not_found');
    if (r.kind !== 'term_leave' || r.status !== 'approved') throw svc.fail(409, 'nothing_to_update');
    const flow = records();
    if (!flow || typeof flow.registry !== 'function') throw svc.fail(409, 'records_unavailable');
    if (typeof db.getStudentRecord !== 'function' || !features || typeof features.on !== 'function' || !features.on('studentRecords')) throw svc.fail(409, 'nothing_to_update');
    const terms = new Map((await db.listTerms()).map((t) => [t.id, t]));
    const mine = await db.listAbsenceRequests({ userId: r.userId, kind: 'term_leave', status: 'approved', limit: 200 });
    const latest = latestLeaves(mine, terms)[0];
    const row = latest && latest.id === r.id ? followUpOf(r, terms.get(r.termId), await db.getStudentRecord(r.userId).catch(() => null)) : null;
    if (!row) throw svc.fail(409, 'nothing_to_update');
    return flow.registry(user, student, { status: row.target });
  };

  svc.teaching = async (user, query) => {
    if (!access.is.teacher(user) || svc.held(user)) return { termId: null, items: [] };
    const termId = svc.termOf(query) || await svc.academics.currentTermId();
    if (!termId) return { termId: null, items: [] };
    const sections = await db.listSections({ teacherId: user.id, termId, limit: 200 });
    if (!sections.length) return { termId, items: [] };
    const mineIds = new Set(sections.map((s) => s.id));
    const list = (await db.listAbsenceRequests({ termId, kind: ['class', 'missed_exam'], sectionIds: [...mineIds], limit: 500 })).filter((r) => r.userId !== user.id);
    const users = await svc.namesOf(list.map((r) => r.userId));
    const items = list.map((r) => ({
      ...out(r), caseIds: r.caseIds.filter((c) => mineIds.has(c.sectionId)), student: svc.person(users.get(r.userId)), ...(r.shareNote ? { note: noteOf(r) } : {}),
      courses: sections.filter((s) => r.sectionIds.includes(s.id)).map((s) => ({ sectionId: s.id, courseCode: s.courseCode, section: s.section })),
    }));
    return { termId, items };
  };

  async function requestOfCase(c) {
    const p = c.payload || {};
    const r = typeof p.absenceId === 'string' && REQUEST_ID.test(p.absenceId) ? await db.getAbsenceRequest(p.absenceId) : null;
    return r && r.caseIds.some((x) => x.caseId === c.id) ? r : null;
  }

  svc.guard = async (c, { action }) => {
    const r = await requestOfCase(c);
    if (action === 'cancel') return;
    const entry = r ? r.caseIds.find((x) => x.caseId === c.id) : null;
    if (!r || !entry || entry.status !== 'pending' || digestOf(r) !== (c.payload || {}).digest) throw svc.fail(409, 'absence_changed');
    if (action === 'approve' && r.kind === 'term_leave') {
      const approved = await db.listAbsenceRequests({ userId: r.userId, kind: 'term_leave', status: 'approved', limit: 200 });
      if (approved.filter((x) => x.id !== r.id).length >= svc.config().termLeaveMaxTerms) throw svc.fail(409, 'term_leave_limit');
    }
  };

  const stillTeaches = async (c, user) => {
    const p = c.payload || {};
    const s = typeof p.sectionId === 'string' ? await db.getSection(p.sectionId) : null;
    return Boolean(s) && (s.teacherIds || []).includes(user.id);
  };
  const RULES = {
    [TYPES.class]: { teacher: { still: stillTeaches } },
    [TYPES.makeup]: { teacher: { still: stillTeaches } },
    [TYPES.termleave]: {},
  };
  svc.eligible = (c, user, step) => live.eligible(c, user, step, RULES[c.type] || {});
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.onDecided = async (c) => {
    const status = c.status === 'approved' ? 'approved' : c.status === 'rejected' ? 'rejected' : c.status === 'returned' ? 'returned' : c.status === 'cancelled' ? 'withdrawn' : null;
    if (!status) return;
    const found = await requestOfCase(c);
    if (!found) return;
    let made = null;
    await serial(found.id, async () => {
      for (let i = 0; i < 4; i += 1) {
        const r = await db.getAbsenceRequest(found.id);
        const entry = r.caseIds.find((x) => x.caseId === c.id);
        if (!entry || entry.status !== 'pending') return;
        const caseIds = r.caseIds.map((x) => (x.caseId === c.id ? { ...x, status } : x));
        const next = overall(caseIds);
        let makeupSlotId = r.makeupSlotId;
        if (r.kind === 'missed_exam' && status === 'approved' && !makeupSlotId) {
          const x = examSvc();
          if (x && typeof x.createMakeup === 'function') {
            made = await x.createMakeup({ sectionId: r.sectionIds[0], userId: r.userId, by: null }).catch((err) => {
              log.warn(`[absences] could not create the make-up exam slot: ${err.message}`);
              return null;
            });
            makeupSlotId = made ? made.id : null;
          }
        }
        try {
          await db.saveAbsenceRequest({ ...r, caseIds, status: next, makeupSlotId, decidedAt: next === 'pending' ? r.decidedAt : svc.nowIso() }, { expectedVersion: r.version });
        } catch (err) {
          if (svc.conflict(err)) continue;
          throw err;
        }
        if (status !== 'withdrawn') svc.audit({ action: 'absence_decided', name: `${r.id} ${c.id}: ${status}` });
        if (next !== 'pending' && next !== 'withdrawn') {
          const student = await db.findUserById(r.userId);
          svc.send(student, { th: 'ผลคำขอลา', en: 'Your leave request was decided' }, {
            heading: { th: 'คำขอลาได้รับการพิจารณาแล้ว', en: 'Your leave request was decided' },
            body: { th: ['ดูผลการพิจารณาได้ในระบบ'], en: ['See the decision in the system.'] },
            rows: [{ th: 'ประเภท', en: 'Kind', value: r.kind }, { th: 'สถานะ', en: 'Status', value: next }],
            path: '/absences', button: { th: 'เปิดหน้าการลา', en: 'Open leave requests' },
          });
        }
        return;
      }
    });
  };

  svc.session = async (user) => ({
    own: svc.isStudent(user),
    teacher: !svc.isStudent(user) && access.is.teacher(user),
    office: svc.can(user, 'absences.manage'),
    settings: access.can(user, 'absences.manage', { unitId: access.tree().rootId }) && !(typeof access.isHeld === 'function' && access.isHeld(user)),
  });

  return svc;
}

module.exports = { createAbsenceService, TYPES, KINDS, REASONS, DEFAULTS, supported, overall, termLeaveBlock, readSettings };
