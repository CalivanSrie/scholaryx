'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const live = require('../transfer/live');
const store = require('../records/store');
const { createFileStore } = require('./files');
const { turnFor } = require('../upload-quota');
const { eachRow } = require('../unused-files');

const TYPE = 'integrity.case';
const DB_METHODS = ['getIntegrityCase', 'listIntegrityCases', 'countIntegrityCases', 'saveIntegrityCase', 'addIntegrityView', 'listIntegrityViews', 'getSection'];
const KINDS = ['cheating_exam', 'plagiarism', 'fabrication', 'impersonation', 'other'];
const OUTCOMES = ['warning', 'redo_work', 'zero_component', 'fail_course', 'suspension', 'dismissal'];
const STATUSES = ['reported', 'investigating', 'awaiting_statement', 'decided', 'dismissed', 'withdrawn'];
const OPEN = ['reported', 'investigating', 'awaiting_statement'];
const STEP_DECISIONS = ['approve', 'reject', 'return'];
const RECORD_STATUS = { suspension: 'suspended', dismissal: 'dismissed' };
const GRADE_OUTCOMES = new Set(['fail_course', 'zero_component']);
const DEFAULTS = { statementDays: 7 };
const ID = /^ic_[A-Za-z0-9_-]{8,40}$/;
const USER_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const SECTION_ID = /^[A-Za-z0-9|_.:-]{1,80}$/;
const MAX_FILES = 5;
const PAGE_MAX = 200;
const REMIND_DAYS = 2;
const DAY = 24 * 3600 * 1000;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim()).slice(0, max).join('') : '');
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v === undefined ? null : v);
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const fail = (status, code) => new HttpError(status, code);
function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).integrity : null;
  if (!isPlain(saved)) return { ...DEFAULTS };
  try {
    return readSettings(saved);
  } catch {
    return { ...DEFAULTS };
  }
}

function readSettings(body) {
  if (!isPlain(body)) throw invalid({ settings: 'invalid' });
  for (const k of Object.keys(body)) if (!(k in DEFAULTS)) throw invalid({ [k]: 'unknown_setting' });
  const n = body.statementDays === undefined ? DEFAULTS.statementDays : body.statementDays;
  if (!Number.isInteger(n) || n < 1 || n > 30) throw invalid({ statementDays: 'invalid' });
  return { statementDays: n };
}

function createIntegrity({ db, settings, access, features = null, engine = () => null, uploads = null, mail = null, log = console }) {
  const svc = { db, access };
  const files = uploads && uploads.dir ? createFileStore(uploads.dir, 'integrity-files') : null;
  svc.on = () => DB_METHODS.every((m) => typeof db[m] === 'function') && (!features || typeof features.on !== 'function' || features.on('integrity'));
  const nowIso = () => new Date().toISOString();
  const flow = () => {
    const e = engine();
    if (!e || typeof e.ready !== 'function' || !e.ready()) throw fail(409, 'approval_unavailable');
    return e;
  };
  const can = (user, right, target) => live.usable(access, user) && access.can(user, right, target);
  const target = (student) => ({ orgUnitId: (student && student.orgUnitId) || '' });
  const officeOver = (user, student) => can(user, 'integrity.manage', target(student)) || can(user, 'integrity.decide', target(student));
  const audit = (entry, by) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });
  const letter = (person, subject, body) => {
    if (!mail || typeof mail.letter !== 'function' || !person || person.active === false) return;
    try {
      mail.letter(person, subject, { ...body, path: '/integrity', button: { en: 'Open academic integrity', th: 'เปิดหน้าความซื่อสัตย์ทางวิชาการ' } });
    } catch (err) {
      log.warn(`[integrity] could not send a mail: ${err.message}`);
    }
  };

  const digestOf = (k) => sha({
    id: k.id, kind: k.kind, sealed: k.sealed ? sha(k.sealed) : '', evidence: k.evidence || [], statement: k.statement ? sha(k.statement) : '', statementFiles: k.statementFiles || [],
    outcome: k.outcome ? { code: k.outcome.code, sealed: k.outcome.sealed ? sha(k.outcome.sealed) : '' } : null,
  });

  async function teachesOrInvigilates(user, section) {
    if ((section.teacherIds || []).includes(user.id)) return true;
    if (!features || typeof features.on !== 'function' || !features.on('examTimetable') || typeof db.listExamSlots !== 'function') return false;
    try {
      const slots = await db.listExamSlots({ sectionIds: [section.id], live: true, limit: 50 });
      return (Array.isArray(slots) ? slots : (slots && slots.items) || []).some((s) => ((s.published || {}).invigilatorIds || []).includes(user.id));
    } catch {
      return false;
    }
  }

  async function enrolled(studentId, sectionId) {
    return typeof db.listSectionEnrollments === 'function' && (await db.listSectionEnrollments({ sectionId, userId: studentId })).some((e) => ['enrolled', 'audit', 'withdrawn'].includes(e.status));
  }

  async function filesOf(owner, ids) {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.length > MAX_FILES || !files || !ids.every((id) => typeof id === 'string' && files.find(owner.studentId, id))) throw invalid({ evidenceIds: 'invalid' });
    for (const id of ids) if (!(await files.keep(owner.studentId, id))) throw invalid({ evidenceIds: 'invalid' });
    return [...new Set(ids)].map((id) => ({ owner: owner.id, id }));
  }

  svc.saveFile = async (user, buffer) => {
    if (!files || !live.usable(access, user)) throw fail(404, 'not_found');
    const mayReport = can(user, 'integrity.report') || can(user, 'integrity.manage');
    if (!mayReport && !access.is.student(user)) throw fail(403, 'forbidden');
    const saved = await files.save(user.studentId, buffer, { turn: turnFor(uploads, user, buffer) });
    return { id: saved.id, size: saved.size };
  };

  svc.kept = files ? {
    db, files,
    named: async () => {
      const ids = new Set();
      await eachRow((page) => db.listIntegrityCases(page), (k) => [...(k.evidence || []), ...(k.statementFiles || [])].forEach((f) => ids.add(f.id)));
      return ids;
    },
  } : null;

  svc.report = async (user, body, { prove }) => {
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['studentId', 'sectionId', 'kind', 'description', 'studentMessage', 'evidenceIds', 'password', 'code'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    if (!can(user, 'integrity.report') && !can(user, 'integrity.manage')) throw fail(403, 'forbidden');
    const given = typeof body.studentId === 'string' && USER_ID.test(body.studentId) ? body.studentId : '';
    const student = given ? (await db.findUserById(given)) || (typeof db.findUserByLogin === 'function' ? await db.findUserByLogin(given) : null) : null;
    if (!student || !access.is.student(student) || student.id === user.id) throw fail(404, 'not_found');
    const section = body.sectionId === undefined || body.sectionId === null || body.sectionId === '' ? null : typeof body.sectionId === 'string' && SECTION_ID.test(body.sectionId) ? await db.getSection(body.sectionId) : undefined;
    if (section === undefined) throw fail(404, 'not_found');
    const manager = can(user, 'integrity.manage', target(student));
    if (!manager) {
      if (!section || !can(user, 'integrity.report', { unitId: section.unitId || access.tree().rootId }) || !(await teachesOrInvigilates(user, section))) throw fail(404, 'not_found');
      if (!(await enrolled(student.id, section.id))) throw fail(404, 'not_found');
    }
    if (!KINDS.includes(body.kind)) throw invalid({ kind: 'invalid' });
    const description = text(body.description, 5000);
    if (!description) throw invalid({ description: 'required' });
    const evidence = await filesOf(user, body.evidenceIds);
    const studentMessage = text(body.studentMessage, 3000);
    const sealed = store.seal(studentMessage ? { description, studentMessage } : { description });
    flow();
    await prove();
    const cfg = settingsOf(settings);
    const k = {
      id: `ic_${crypto.randomBytes(12).toString('base64url')}`, studentId: student.id, sectionId: section ? section.id : null, termId: section ? section.termId : null,
      reportedBy: user.id, reportedAt: nowIso(), kind: body.kind, sealed, evidence, status: 'awaiting_statement', statement: '', statementFiles: [],
      statementDue: new Date(Date.now() + cfg.statementDays * DAY).toISOString(), outcome: null, caseId: `wf_${crypto.randomBytes(12).toString('base64url')}`, remindedAt: null,
    };
    const saved = await db.saveIntegrityCase(k, { expectedVersion: 0 });
    try {
      await flow().start({ id: k.caseId, type: TYPE, subjectUserId: student.id, createdBy: student.id, unitId: student.orgUnitId || null, title: { en: 'Academic integrity case', th: 'กรณีความซื่อสัตย์ทางวิชาการ' }, payload: { integrityId: k.id, digest: digestOf(saved) } });
    } catch (err) {
      await db.saveIntegrityCase({ ...saved, status: 'withdrawn', caseId: null }, { expectedVersion: saved.version }).catch(() => {});
      throw err;
    }
    audit({ action: 'integrity_reported', name: k.id }, user);
    letter(student, { en: 'An academic integrity matter needs your statement', th: 'มีเรื่องความซื่อสัตย์ทางวิชาการที่ขอให้ชี้แจง' }, {
      heading: { en: 'You are asked for a statement', th: 'ขอให้ท่านส่งคำชี้แจง' },
      body: { en: [`Please read the matter and send your statement by ${k.statementDue.slice(0, 10)}.`], th: [`กรุณาอ่านรายละเอียดและส่งคำชี้แจงภายในวันที่ ${k.statementDue.slice(0, 10)}`] },
      rows: [{ en: 'Case', th: 'กรณี', value: k.id }],
    });
    return { integrity: { id: k.id, status: k.status }, caseId: k.caseId };
  };

  svc.myReports = async (user) => {
    if (!live.usable(access, user)) return { items: [] };
    const list = await db.listIntegrityCases({ reportedBy: user.id, limit: 200 });
    const items = [];
    for (const k of list) {
      const s = await db.findUserById(k.studentId);
      const section = k.sectionId ? await db.getSection(k.sectionId) : null;
      const teaching = Boolean(section && (section.teacherIds || []).includes(user.id));
      items.push({
        id: k.id, kind: k.kind, status: k.status, reportedAt: k.reportedAt, sectionId: k.sectionId, courseCode: section ? section.courseCode : null,
        student: s ? { name: s.name, studentId: s.studentId } : null,
        gradeChange: teaching && k.status === 'decided' && Boolean(k.outcome) && GRADE_OUTCOMES.has(k.outcome.code),
      });
    }
    return { items };
  };

  const statementOf = (k) => (k.statement ? store.unseal(k.statement).statement || '' : '');

  const messageOf = (k) => (k.sealed ? store.unseal(k.sealed).studentMessage || '' : '');

  svc.me = async (user) => {
    if (!access.is.student(user)) throw fail(403, 'forbidden');
    const list = await db.listIntegrityCases({ studentId: user.id, limit: 100 });
    const items = [];
    for (const k of list.filter((x) => x.status !== 'withdrawn')) {
      const section = k.sectionId ? await db.getSection(k.sectionId) : null;
      items.push({
        id: k.id, kind: k.kind, status: k.status, reportedAt: k.reportedAt, courseCode: section ? section.courseCode : null, statementDue: k.statementDue,
        message: messageOf(k), canState: canState(k), statement: k.statement ? statementOf(k) : null, statementFiles: (k.statementFiles || []).map((f) => f.id),
        outcome: k.status === 'decided' && k.outcome ? { code: k.outcome.code } : null,
      });
    }
    return { items };
  };

  function canState(k) {
    return ['awaiting_statement', 'investigating'].includes(k.status) && !k.statement && !k.outcome && Boolean(k.statementDue) && Date.now() <= Date.parse(k.statementDue);
  }

  async function resetCase(k, user) {
    const e = flow();
    await e.revise(k.caseId, { payload: { integrityId: k.id, digest: digestOf(k) } }, user);
  }

  svc.statement = async (user, id, body) => {
    const k = typeof id === 'string' && ID.test(id) ? await db.getIntegrityCase(id) : null;
    if (!k || k.studentId !== user.id || k.status === 'withdrawn') throw fail(404, 'not_found');
    if (!canState(k)) throw fail(409, 'statement_closed');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const x of Object.keys(body)) if (!['statement', 'evidenceIds'].includes(x)) throw invalid({ [x]: 'unknown_setting' });
    const statement = text(body.statement, 5000);
    if (!statement) throw invalid({ statement: 'required' });
    const statementFiles = await filesOf(user, body.evidenceIds);
    const next = { ...k, statement: store.seal({ statement }), statementFiles, status: 'investigating' };
    let saved;
    try {
      saved = await db.saveIntegrityCase(next, { expectedVersion: k.version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'integrity_changed');
      throw err;
    }
    await resetCase(saved, user);
    return { integrity: { id: saved.id, status: saved.status } };
  };

  async function caseOf(k) {
    return k.caseId && typeof db.getCase === 'function' ? db.getCase(k.caseId) : null;
  }

  async function caseOr404(user, id) {
    const k = typeof id === 'string' && ID.test(id) ? await db.getIntegrityCase(id) : null;
    const student = k ? await db.findUserById(k.studentId) : null;
    if (!k || !student || !officeOver(user, student) || user.id === k.studentId || user.id === k.reportedBy) throw fail(404, 'not_found');
    return { k, student };
  }

  async function logView(user, k, what) {
    try {
      await db.addIntegrityView({ id: crypto.randomUUID(), integrityId: k.id, studentId: k.studentId, viewerId: user.id, what });
    } catch (err) {
      log.warn(`[integrity] could not log a view (${err.code || 'failed'})`);
    }
  }

  svc.view = async (user, id) => {
    const { k, student } = await caseOr404(user, id);
    await logView(user, k, 'case');
    const reporter = await db.findUserById(k.reportedBy);
    const section = k.sectionId ? await db.getSection(k.sectionId) : null;
    const c = await caseOf(k);
    const at = c && c.status === 'pending' ? (c.steps || []).find((s) => s.status === 'active') : null;
    const views = await db.listIntegrityViews({ integrityId: k.id, limit: 50 });
    const viewers = new Map();
    for (const v of views) if (!viewers.has(v.viewerId)) viewers.set(v.viewerId, await db.findUserById(v.viewerId));
    return {
      integrity: {
        id: k.id, kind: k.kind, status: k.status, reportedAt: k.reportedAt, statementDue: k.statementDue, caseId: k.caseId, version: k.version,
        student: { id: student.id, name: student.name, studentId: student.studentId },
        reporter: reporter ? { name: reporter.name } : null,
        section: section ? { id: section.id, courseCode: section.courseCode, section: section.section, termId: section.termId } : null,
        description: k.sealed ? store.unseal(k.sealed).description || '' : '',
        studentMessage: messageOf(k),
        evidence: (k.evidence || []).map((f) => f.id),
        statement: k.statement ? statementOf(k) : null,
        statementFiles: (k.statementFiles || []).map((f) => f.id),
        outcome: k.outcome ? { code: k.outcome.code, note: k.outcome.sealed ? store.unseal(k.outcome.sealed).note || '' : '' } : null,
        recordStatus: k.status === 'decided' && k.outcome && RECORD_STATUS[k.outcome.code] ? RECORD_STATUS[k.outcome.code] : null,
      },
      canPropose: Boolean(at && at.stepId === 'investigate' && await svc.eligible(c, user, { stepId: 'investigate' })),
      views: views.map((v) => ({ at: v.at, what: v.what, name: viewers.get(v.viewerId) ? viewers.get(v.viewerId).name : '' })),
    };
  };

  svc.evidence = async (user, id, fileId) => {
    const k = typeof id === 'string' && ID.test(id) ? await db.getIntegrityCase(id) : null;
    if (!k || !files) throw fail(404, 'not_found');
    const own = k.studentId === user.id;
    let ref = null;
    if (own) ref = (k.statementFiles || []).find((f) => f.id === fileId) || null;
    else {
      const student = await db.findUserById(k.studentId);
      if (!student || !officeOver(user, student) || user.id === k.reportedBy) throw fail(404, 'not_found');
      ref = [...(k.evidence || []), ...(k.statementFiles || [])].find((f) => f.id === fileId) || null;
    }
    const owner = ref ? await db.findUserById(ref.owner) : null;
    const file = owner ? await files.read(owner.studentId, ref.id) : null;
    if (!file) throw fail(404, 'not_found');
    if (!own) await logView(user, k, 'evidence');
    return file;
  };

  svc.propose = async (user, id, body) => {
    const { k } = await caseOr404(user, id);
    const c = await caseOf(k);
    const at = c && c.status === 'pending' ? (c.steps || []).find((s) => s.status === 'active') : null;
    if (!at || at.stepId !== 'investigate' || !(await svc.eligible(c, user, { stepId: 'investigate' }))) throw fail(403, 'forbidden');
    if (!isPlain(body) || !OUTCOMES.includes(body.code)) throw invalid({ code: 'invalid' });
    if (Number(body.version) !== k.version) throw fail(409, 'integrity_changed');
    const note = text(body.note, 3000);
    const next = { ...k, outcome: { code: body.code, sealed: note ? store.seal({ note }) : '' }, status: 'investigating' };
    let saved;
    try {
      saved = await db.saveIntegrityCase(next, { expectedVersion: k.version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'integrity_changed');
      throw err;
    }
    await resetCase(saved, user);
    return { integrity: { id: saved.id, version: saved.version, status: saved.status } };
  };

  svc.office = async (user, query) => {
    if (!can(user, 'integrity.manage') && !can(user, 'integrity.decide')) throw fail(403, 'forbidden');
    const get = (key) => String(query.get(key) || '');
    const status = get('status');
    if (status && !STATUSES.includes(status)) throw invalid({ status: 'invalid' });
    const sets = ['integrity.manage', 'integrity.decide'].filter((r) => can(user, r)).map((r) => access.scopeUnits(user, r));
    let unitIds = sets.some((s) => s === null) ? null : [...new Set(sets.flat())];
    const unitId = get('unitId');
    if (unitId) {
      const tree = access.tree();
      if (!tree.byId.has(unitId) || (unitIds !== null && !unitIds.includes(unitId))) throw fail(404, 'not_found');
      unitIds = [...tree.descendants(unitId)];
    }
    const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get('limit'))) || 50));
    const offset = Math.max(0, Math.floor(Number(get('offset'))) || 0);
    const caseId = get('caseId');
    const filter = { ...(status ? { status } : { status: STATUSES.filter((s) => s !== 'withdrawn') }), ...(unitIds ? { unitIds } : {}), ...(caseId ? { caseId: caseId.slice(0, 80) } : {}) };
    const list = await db.listIntegrityCases({ ...filter, limit, offset });
    const decided = typeof db.getStudentRecord === 'function' ? await db.listIntegrityCases({ status: 'decided', outcomeCodes: Object.keys(RECORD_STATUS), ...(unitIds ? { unitIds } : {}), limit: 1000 }) : [];
    const people = await live.usersByIds(db, [...list, ...decided].map((k) => k.studentId));
    const items = [];
    for (const k of list) {
      if (k.studentId === user.id || k.reportedBy === user.id) continue;
      const s = people.get(k.studentId);
      items.push({ id: k.id, kind: k.kind, status: k.status, reportedAt: k.reportedAt, caseId: k.caseId, student: s ? { id: s.id, name: s.name, studentId: s.studentId } : null });
    }
    const follow = [];
    for (const k of decided) {
      const want = k.outcome ? RECORD_STATUS[k.outcome.code] : null;
      if (!want || k.studentId === user.id) continue;
      const rec = await db.getStudentRecord(k.studentId);
      const now = rec && rec.open ? rec.open.status || null : null;
      if (now === want) continue;
      const s = people.get(k.studentId);
      if (s) follow.push({ integrityId: k.id, student: { id: s.id, name: s.name, studentId: s.studentId }, recordStatus: now, wanted: want });
    }
    return { items, total: await db.countIntegrityCases(filter), statusToUpdate: follow };
  };

  svc.eligible = async (c, user, step) => {
    const k = typeof (c.payload || {}).integrityId === 'string' ? await db.getIntegrityCase(c.payload.integrityId) : null;
    if (!k || user.id === k.reportedBy || user.id === k.studentId) return false;
    const student = await db.findUserById(k.studentId);
    if (!student) return false;
    const section = k.sectionId ? await db.getSection(k.sectionId) : null;
    const teaches = Boolean(section && (section.teacherIds || []).includes(user.id));
    if (teaches) return false;
    const kinds = {
      permission: async (a) => access.can(user, a.permission, target(student)),
      role: async (a) => live.roleLive(access, c, user, a.roleId) && ['integrity.manage', 'integrity.decide'].some((k) => access.can(user, k, target(student))),
    };
    for (const stepId of live.stepTargets(c, step)) {
      if (!decidedElsewhere(c, user, stepId) && await live.eligibleBy(access, c, user, { stepId }, kinds)) return true;
    }
    return false;
  };

  function decidedElsewhere(c, user, stepId) {
    return (c.history || []).some((h) => STEP_DECISIONS.includes(h.action) && h.stepId && h.stepId !== stepId && (h.by === user.id || h.onBehalfOf === user.id));
  }

  async function returnedBy(c, k) {
    const back = [...(c.history || [])].reverse().find((h) => h.action === 'return' && h.by);
    for (const id of [back && back.by, back && back.onBehalfOf, k.studentId]) {
      const u = id ? await db.findUserById(id) : null;
      if (u && u.active !== false) return u;
    }
    return null;
  }

  svc.guard = async (c, { action, step }) => {
    if (action === 'cancel') throw fail(409, 'case_not_cancellable');
    const k = typeof (c.payload || {}).integrityId === 'string' ? await db.getIntegrityCase(c.payload.integrityId) : null;
    if (!k || k.caseId !== c.id || !OPEN.includes(k.status) || digestOf(k) !== c.payload.digest) throw fail(409, 'integrity_changed');
    if (action === 'approve' && step && step.stepId === 'investigate' && !k.outcome) throw fail(409, 'outcome_required');
  };

  svc.onDecided = async (c) => {
    const k = typeof (c.payload || {}).integrityId === 'string' ? await db.getIntegrityCase(c.payload.integrityId) : null;
    if (!k || k.caseId !== c.id || !OPEN.includes(k.status)) return;
    if (c.status === 'approved') {
      await db.saveIntegrityCase({ ...k, status: 'decided', decidedAt: nowIso() }, { expectedVersion: k.version });
      audit({ action: 'integrity_decided', name: k.id }, null);
    } else if (c.status === 'rejected') {
      await db.saveIntegrityCase({ ...k, status: 'dismissed', decidedAt: nowIso() }, { expectedVersion: k.version });
      audit({ action: 'integrity_decided', name: k.id }, null);
    } else if (c.status === 'returned') {
      const e = engine();
      const by = await returnedBy(c, k);
      if (e && typeof e.revise === 'function' && by) await e.revise(c.id, { payload: { integrityId: k.id, digest: digestOf(k) } }, by);
    }
  };

  svc.remindDue = async () => {
    let sent = 0;
    const soon = new Date(Date.now() + REMIND_DAYS * DAY).toISOString();
    for (const k of await db.listIntegrityCases({ status: 'awaiting_statement', dueBefore: soon, limit: 1000 })) {
      if (k.remindedAt || k.statement || Date.parse(k.statementDue) < Date.now()) continue;
      const student = await db.findUserById(k.studentId);
      letter(student, { en: 'Reminder: your statement is due soon', th: 'เตือน: ใกล้ครบกำหนดส่งคำชี้แจง' }, {
        heading: { en: 'Your statement is due soon', th: 'ใกล้ครบกำหนดส่งคำชี้แจง' },
        body: { en: [`Please send your statement by ${k.statementDue.slice(0, 10)}.`], th: [`กรุณาส่งคำชี้แจงภายในวันที่ ${k.statementDue.slice(0, 10)}`] },
        rows: [{ en: 'Case', th: 'กรณี', value: k.id }],
      });
      await db.saveIntegrityCase({ ...k, remindedAt: nowIso() }, { expectedVersion: k.version }).catch(() => {});
      sent += 1;
    }
    return { sent };
  };

  svc.noticesFor = async (user, since) => {
    if (!access.is.student(user) || user.active === false) return [];
    return (await db.listIntegrityCases({ studentId: user.id, status: ['awaiting_statement', 'investigating'], limit: 20 }))
      .filter((k) => canState(k) && Date.parse(k.reportedAt) >= since)
      .map((k) => ({
        kind: 'integrity_statement', at: k.reportedAt, href: '/integrity',
        title: { en: `You are asked for a statement by ${k.statementDue.slice(0, 10)}`, th: `มีเรื่องที่ขอให้ท่านชี้แจงภายใน ${k.statementDue.slice(0, 10)}` },
      }));
  };

  svc.rootManager = (user) => can(user, 'integrity.manage', { unitId: access.tree().rootId });
  svc.settings = () => settingsOf(settings);
  svc.saveSettings = async (user, body, { prove }) => {
    if (!svc.rootManager(user)) throw fail(403, 'forbidden');
    const { password, code, ...given } = isPlain(body) ? body : {};
    const next = readSettings(given);
    await prove({ password, code });
    settings.saveOverrides({ ...settings.getOverrides(), integrity: next });
    audit({ action: 'integrity_settings_changed', name: `statementDays ${next.statementDays}` }, user);
    return { settings: next };
  };

  svc.session = async (user) => {
    const own = access.is.student(user) && (await db.countIntegrityCases({ studentId: user.id, status: STATUSES.filter((s) => s !== 'withdrawn') })) > 0;
    const reporter = can(user, 'integrity.report') || (live.usable(access, user) && (await db.countIntegrityCases({ reportedBy: user.id })) > 0);
    return { own, reporter, office: can(user, 'integrity.manage') || can(user, 'integrity.decide') };
  };

  return svc;
}

module.exports = { createIntegrity, settingsOf, readSettings, TYPE, KINDS, OUTCOMES };
