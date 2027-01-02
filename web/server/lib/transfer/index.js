'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const S = require('../grades/scale');
const live = require('./live');
const { createFileStore } = require('../integrity/files');
const { turnFor } = require('../upload-quota');
const { eachRow } = require('../unused-files');
const { startWithRecord } = require('../workflow/start-with');

const TYPE = 'transfer.request';
const DB_METHODS = ['getTransferRequest', 'listTransferRequests', 'countTransferRequests', 'saveTransferRequest', 'createTransferCredits', 'listTransferCredits', 'getTransferCredit', 'voidTransferCredit'];
const DEFAULTS = { maxShare: 0.75, minPoints: 2.0 };
const MAX_ITEMS = 60;
const MAX_FILES = 5;
const PAGE_MAX = 200;
const ID = /^tr_[A-Za-z0-9_-]{8,40}$/;
const CREDIT_ID = /^tc_[A-Za-z0-9_-]{8,80}$/;
const COURSE_CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;
const COUNTRY = /^[A-Z]{2}$/;
const TERM_TEXT = 40;
const DECISIONS = ['pending', 'accepted', 'refused'];
const STATUSES = ['draft', 'pending', 'applied', 'returned', 'rejected', 'withdrawn'];
const OUT_OF = { approved: 'applied', rejected: 'rejected', returned: 'returned', cancelled: 'withdrawn' };

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, max).join('') : '');
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v === undefined ? null : v);
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const newId = (p) => `${p}_${crypto.randomBytes(12).toString('base64url')}`;

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).transfer : null;
  if (!isPlain(saved)) return { ...DEFAULTS };
  try {
    return readSettings(saved);
  } catch {
    return { ...DEFAULTS };
  }
}

function readSettings(body) {
  if (!isPlain(body)) throw invalid({ settings: 'invalid' });
  const fields = {};
  for (const k of Object.keys(body)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  const out = { ...DEFAULTS };
  if (body.maxShare !== undefined) {
    const n = body.maxShare;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1 || Math.abs(Math.round(n * 100) - n * 100) > 1e-7) fields.maxShare = 'invalid';
    else out.maxShare = Math.round(n * 100) / 100;
  }
  if (body.minPoints !== undefined) {
    const n = body.minPoints;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 10 || Math.abs(Math.round(n * 100) - n * 100) > 1e-7) fields.minPoints = 'invalid';
    else out.minPoints = n;
  }
  if (Object.keys(fields).length) throw invalid(fields);
  return out;
}

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

const fail = (status, code) => new HttpError(status, code);

function createTransfer({ db, settings, access, features = null, engine = () => null, uploads = null, log = console }) {
  const svc = { db, access };
  const files = uploads && uploads.dir ? createFileStore(uploads.dir, 'transfer-evidence') : null;
  svc.on = () => DB_METHODS.every((m) => typeof db[m] === 'function') && (!features || typeof features.on !== 'function' || features.on('creditTransfer'));
  const nowIso = () => new Date().toISOString();
  const flow = () => {
    const e = engine();
    if (!e || typeof e.ready !== 'function' || !e.ready()) throw fail(409, 'approval_unavailable');
    return e;
  };
  const can = (user, right, target) => live.usable(access, user) && access.can(user, right, target);
  const target = (student) => ({ orgUnitId: (student && student.orgUnitId) || '' });
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const audit = (entry, by) => settings.audit({ ...entry, by: by.id, byName: by.name || '' });

  async function curriculumOf(student) {
    const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(student.id) : null;
    const id = rec && rec.open && typeof rec.open.curriculumId === 'string' ? rec.open.curriculumId : null;
    const c = id && typeof db.getCurriculum === 'function' ? await db.getCurriculum(id) : null;
    return c || null;
  }

  async function courseOf(code) {
    return typeof db.getCourse === 'function' && COURSE_CODE.test(code) ? db.getCourse(code) : null;
  }

  async function passedCodes(student, viewer) {
    if (features && typeof features.on === 'function' && !features.on('grades')) return new Set();
    let rows = null;
    try {
      const { rowsFor } = require('../grades/summary');
      rows = (await rowsFor({ db, settings, features, log }, null, student)).rows;
    } catch {
      rows = null;
    }
    if (viewer && rows && typeof db.addGradeView === 'function') {
      await db.addGradeView({ studentId: student.id, viewerId: viewer.id, what: 'transfer' }).catch(() => {});
    }
    return new Set((rows || []).filter((r) => r.earn && r.repeat === 'counted').map((r) => r.courseCode));
  }

  const submittedDigest = (r) => sha({ id: r.id, userId: r.userId, curriculumId: r.curriculumId, institution: r.institution, evidenceIds: r.evidenceIds, items: r.items.map((i) => ({ itemId: i.itemId, from: i.from, to: i.to, credits: i.credits })) });
  const fullDigest = (r) => sha({ submitted: submittedDigest(r), decisions: r.items.map((i) => [i.itemId, i.decision, i.note || '']) });

  function readItems(list) {
    if (!Array.isArray(list) || list.length > MAX_ITEMS) throw invalid({ items: 'invalid' });
    const fields = {};
    const items = list.map((it, i) => {
      const at = `items.${i}`;
      if (!isPlain(it) || !isPlain(it.from)) {
        fields[at] = 'invalid';
        return null;
      }
      for (const k of Object.keys(it)) if (!['itemId', 'from', 'to'].includes(k)) fields[`${at}.${k}`] = 'unknown_setting';
      for (const k of Object.keys(it.from)) if (!['code', 'name', 'credits', 'letter', 'term'].includes(k)) fields[`${at}.from.${k}`] = 'unknown_setting';
      const from = { code: text(it.from.code, 20), name: text(it.from.name, 200), credits: Number(it.from.credits), letter: text(it.from.letter, 4), term: text(it.from.term, TERM_TEXT) };
      if (!from.code) fields[`${at}.from.code`] = 'required';
      if (!from.name) fields[`${at}.from.name`] = 'required';
      if (!Number.isFinite(from.credits) || from.credits <= 0 || from.credits > 30 || Math.round(from.credits * 2) !== from.credits * 2) fields[`${at}.from.credits`] = 'invalid';
      const to = typeof it.to === 'string' ? it.to.trim().toUpperCase() : '';
      if (!COURSE_CODE.test(to)) fields[`${at}.to`] = 'invalid';
      const itemId = typeof it.itemId === 'string' && /^i[0-9a-z]{1,12}$/.test(it.itemId) ? it.itemId : `i${i + 1}`;
      return { itemId, from, to, credits: 0, decision: 'pending', note: '' };
    }).filter(Boolean);
    const seen = new Set();
    items.forEach((x, i) => {
      if (seen.has(x.to)) fields[`items.${i}.to`] = 'duplicate';
      seen.add(x.to);
      while (items.filter((y) => y.itemId === x.itemId).length > 1) x.itemId = `i${crypto.randomBytes(3).toString('hex')}`;
    });
    if (Object.keys(fields).length) throw invalid(fields);
    return items;
  }

  function readInstitution(v) {
    if (!isPlain(v)) throw invalid({ institution: 'required' });
    for (const k of Object.keys(v)) if (!['name', 'country'].includes(k)) throw invalid({ [`institution.${k}`]: 'unknown_setting' });
    const name = text(v.name, 200);
    const country = typeof v.country === 'string' ? v.country.trim().toUpperCase() : '';
    const fields = {};
    if (!name) fields['institution.name'] = 'required';
    if (!COUNTRY.test(country)) fields['institution.country'] = 'invalid';
    if (Object.keys(fields).length) throw invalid(fields);
    return { name, country };
  }

  async function checkRules(student, curriculum, items, { staffView = null, accepted = false } = {}) {
    const cfg = settingsOf(settings);
    const courses = new Map((curriculum.courses || []).map((c) => [c.courseCode, c]));
    const passed = await passedCodes(student, staffView);
    const done = new Set((await db.listTransferCredits({ userId: student.id, status: 'current' })).map((c) => c.courseCode));
    const already = (await db.listTransferCredits({ userId: student.id, status: 'current' })).reduce((a, c) => a + (Number(c.credits) || 0), 0);
    const scale = S.settingsOf(settings).scale;
    const checks = [];
    let sum = already;
    for (const it of items) {
      const course = courses.has(it.to) ? await courseOf(it.to) : null;
      if (!course) checks.push({ itemId: it.itemId, code: 'not_in_curriculum' });
      else if (passed.has(it.to)) checks.push({ itemId: it.itemId, code: 'already_passed' });
      else if (done.has(it.to)) checks.push({ itemId: it.itemId, code: 'already_transferred' });
      const e = it.from.letter ? S.entryOf(scale, it.from.letter.toUpperCase()) : null;
      if (e && (e.earn === false || (e.points !== null && e.points !== undefined && e.points < cfg.minPoints))) checks.push({ itemId: it.itemId, code: 'points_too_low' });
      it.credits = course ? Number(course.credits) || 0 : 0;
      if (!accepted || it.decision === 'accepted') sum += it.credits;
    }
    const total = Number(curriculum.totalCredits) || 0;
    if (total > 0 && sum > cfg.maxShare * total + 1e-9) checks.push({ itemId: null, code: 'share_exceeded' });
    return checks;
  }

  async function filesOk(student, ids) {
    if (!Array.isArray(ids) || ids.length > MAX_FILES || !ids.every((id) => typeof id === 'string' && files && files.find(student.studentId, id))) throw invalid({ evidenceIds: 'invalid' });
    for (const id of ids) if (!(await files.keep(student.studentId, id))) throw invalid({ evidenceIds: 'invalid' });
    return [...new Set(ids)];
  }

  const requestOut = (r, { full = true } = {}) => ({
    id: r.id, status: r.status, caseId: r.caseId, version: r.version, curriculumId: r.curriculumId, institution: r.institution,
    items: r.items.map((i) => ({ itemId: i.itemId, from: i.from, to: i.to, credits: i.credits, decision: i.decision, ...(full ? { note: i.note || '' } : {}) })),
    evidenceIds: r.evidenceIds || [], createdAt: r.createdAt, updatedAt: r.updatedAt, decidedAt: r.decidedAt || null, source: r.source || 'student',
  });

  async function openChoices(user, curriculum, credits) {
    const closed = new Set([...await passedCodes(user, null), ...credits.map((c) => c.courseCode)]);
    const out = [];
    for (const { courseCode } of curriculum.courses || []) {
      if (closed.has(courseCode)) continue;
      const course = await courseOf(courseCode);
      out.push({ code: courseCode, name: course ? course.name : null });
    }
    return out;
  }

  svc.me = async (user) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    const curriculum = await curriculumOf(user);
    const requests = await db.listTransferRequests({ userId: user.id, limit: 50 });
    const credits = await db.listTransferCredits({ userId: user.id, status: 'current' });
    return {
      choices: curriculum ? await openChoices(user, curriculum, credits) : [],
      settings: settingsOf(settings),
      curriculum: curriculum ? { id: curriculum.id, code: curriculum.code, name: curriculum.name, totalCredits: Number(curriculum.totalCredits) || 0, courses: (curriculum.courses || []).map((c) => c.courseCode) } : null,
      draft: (requests.find((r) => r.status === 'draft') && requestOut(requests.find((r) => r.status === 'draft'))) || null,
      requests: requests.filter((r) => r.status !== 'draft').map((r) => requestOut(r)),
      credits: credits.map((c) => ({ id: c.id, courseCode: c.courseCode, credits: c.credits, requestId: c.requestId, createdAt: c.createdAt })),
    };
  };

  svc.saveDraft = async (user, body) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['version', 'institution', 'items', 'evidenceIds'].includes(k)) throw invalid({ [k]: 'unknown_setting' });
    const curriculum = await curriculumOf(user);
    if (!curriculum) throw fail(409, 'no_curriculum');
    const institution = readInstitution(body.institution);
    const items = readItems(body.items);
    const evidenceIds = await filesOk(user, body.evidenceIds === undefined ? [] : body.evidenceIds);
    const current = (await db.listTransferRequests({ userId: user.id, status: 'draft', limit: 1 }))[0] || null;
    const version = Number(body.version) || 0;
    if ((current ? current.version : 0) !== version) throw fail(409, 'draft_changed');
    const r = { ...(current || { id: newId('tr'), userId: user.id, status: 'draft', caseId: null, source: 'student', createdBy: user.id }), curriculumId: curriculum.id, institution, items, evidenceIds };
    let saved;
    try {
      saved = await db.saveTransferRequest(r, { expectedVersion: version });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'draft_changed');
      throw err;
    }
    return { draft: requestOut(saved), checks: await checkRules(user, curriculum, saved.items.map((i) => ({ ...i }))) };
  };

  async function startCase(r, student, creator) {
    const e = flow();
    const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
    r.caseId = caseId;
    r.submittedDigest = submittedDigest(r);
    r.digest = fullDigest(r);
    const next = { ...r, status: 'pending' };
    return startWithRecord({
      db, step: ['saveTransferRequest', next, { expectedVersion: r.version || 0 }], record: { ...next, version: (r.version || 0) + 1 }, log,
      start: (save) => e.start({
        id: caseId, type: TYPE, subjectUserId: student.id, createdBy: creator.id, unitId: student.orgUnitId || null, title: { en: 'Credit transfer request', th: 'คำขอเทียบโอนหน่วยกิต' },
        payload: { requestId: r.id, count: r.items.length, digest: r.submittedDigest, decisions: r.digest }, save: save && save.create,
      }),
      undo: (made) => db.saveTransferRequest({ ...made, status: 'withdrawn', caseId: null }, { expectedVersion: made.version }).catch(() => {}),
    });
  }

  svc.submit = async (user, body, { prove }) => {
    if (!isStudent(user)) throw fail(403, 'forbidden');
    if (!isPlain(body)) throw invalid({ body: 'invalid' });
    const draft = (await db.listTransferRequests({ userId: user.id, status: 'draft', limit: 1 }))[0] || null;
    if (!draft || !draft.items.length) throw fail(409, 'nothing_to_submit');
    if (Number(body.version) !== draft.version) throw fail(409, 'draft_changed');
    if ((await db.countTransferRequests({ userId: user.id, status: 'pending' })) > 0) throw fail(409, 'request_open');
    const curriculum = await curriculumOf(user);
    if (!curriculum || curriculum.id !== draft.curriculumId) throw fail(409, 'no_curriculum');
    const items = draft.items.map((i) => ({ ...i }));
    const checks = await checkRules(user, curriculum, items);
    if (checks.length) {
      const err = fail(409, 'transfer_not_allowed');
      err.detail = JSON.stringify(checks);
      err.extra = { checks };
      throw err;
    }
    await prove();
    const saved = await startCase({ ...draft, items }, user, user);
    return { request: requestOut(saved), caseId: saved.caseId };
  };

  svc.withdraw = async (user, id) => {
    const r = typeof id === 'string' && ID.test(id) ? await db.getTransferRequest(id) : null;
    if (!r || r.userId !== user.id) throw fail(404, 'not_found');
    if (r.status === 'draft' || (r.status === 'pending' && !(await caseOf(r)))) {
      const saved = await db.saveTransferRequest({ ...r, status: 'withdrawn' }, { expectedVersion: r.version });
      return { request: requestOut(saved) };
    }
    if (r.status !== 'pending') throw fail(409, 'case_closed');
    await flow().cancel(r.caseId, user);
    return { request: requestOut((await db.getTransferRequest(r.id)) || r) };
  };

  async function caseOf(r) {
    return r.caseId && typeof db.getCase === 'function' ? db.getCase(r.caseId) : null;
  }

  async function involved(user, c) {
    if (!c) return false;
    if ((c.steps || []).some((s) => (s.decisions || []).some((d) => d.by === user.id || d.onBehalfOf === user.id))) return true;
    return c.status === 'pending' && await svc.eligible(c, user, null);
  }

  async function seeLevel(user, r) {
    if (!user || user.active === false) return null;
    if (user.id === r.userId) return 'own';
    if (r.status === 'draft') return null;
    const student = await db.findUserById(r.userId);
    if (!student) return null;
    if (can(user, 'transfer.approve', target(student))) return 'staff';
    if (isConfirmedAdvisor(user, student) && live.usable(access, user) && access.is.teacher(user)) return 'advisor';
    if (await involved(user, await caseOf(r))) return 'staff';
    return null;
  }

  svc.view = async (user, id) => {
    const r = typeof id === 'string' && ID.test(id) ? await db.getTransferRequest(id) : null;
    const level = r ? await seeLevel(user, r) : null;
    if (!level) throw fail(404, 'not_found');
    const student = await db.findUserById(r.userId);
    const out = { request: requestOut(r), level };
    if (level !== 'own') {
      out.student = { id: student.id, name: student.name, studentId: student.studentId };
      const curriculum = r.curriculumId && typeof db.getCurriculum === 'function' ? await db.getCurriculum(r.curriculumId) : null;
      if (curriculum) out.checks = await checkRules(student, curriculum, r.items.map((i) => ({ ...i })), { staffView: user });
      const c = await caseOf(r);
      out.canDecideItems = Boolean(c && c.status === 'pending' && r.status === 'pending' && (c.steps || []).some((s) => s.status === 'active' && s.stepId === 'registrar') && await svc.eligible(c, user, { stepId: 'registrar' }));
    }
    return out;
  };

  svc.byCase = async (user, caseId) => {
    const c = typeof caseId === 'string' && /^wf_[A-Za-z0-9_-]{8,40}$/.test(caseId) && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    const id = c && c.type === TYPE ? (c.payload || {}).requestId : null;
    const r = typeof id === 'string' && ID.test(id) ? await db.getTransferRequest(id) : null;
    if (!r || r.caseId !== c.id || !(await seeLevel(user, r))) throw fail(404, 'not_found');
    return { id: r.id };
  };

  svc.evidence = async (user, id, fileId) => {
    const r = typeof id === 'string' && ID.test(id) ? await db.getTransferRequest(id) : null;
    const level = r ? await seeLevel(user, r) : null;
    if (!level || !(r.evidenceIds || []).includes(fileId) || !files) throw fail(404, 'not_found');
    const student = await db.findUserById(r.userId);
    const file = await files.read(student.studentId, fileId);
    if (!file) throw fail(404, 'not_found');
    return file;
  };

  svc.saveEvidence = async (user, buffer) => {
    if (!isStudent(user) || !files) throw fail(404, 'not_found');
    const saved = await files.save(user.studentId, buffer, { turn: turnFor(uploads, user, buffer) });
    return { id: saved.id, size: saved.size };
  };

  svc.kept = files ? {
    db, files,
    named: async () => {
      const ids = new Set();
      await eachRow((page) => db.listTransferRequests(page), (r) => (r.evidenceIds || []).forEach((id) => ids.add(id)));
      return ids;
    },
  } : null;

  svc.decideItems = async (user, id, body) => {
    const r = typeof id === 'string' && ID.test(id) ? await db.getTransferRequest(id) : null;
    const level = r ? await seeLevel(user, r) : null;
    if (!level || level === 'own') throw fail(404, 'not_found');
    if (!isPlain(body) || !Array.isArray(body.items)) throw invalid({ items: 'invalid' });
    const c = await caseOf(r);
    const atRegistrar = c && c.status === 'pending' && r.status === 'pending' && (c.steps || []).some((s) => s.status === 'active' && s.stepId === 'registrar');
    if (!atRegistrar || !(await svc.eligible(c, user, { stepId: 'registrar' }))) throw fail(403, 'forbidden');
    if (Number(body.version) !== r.version) throw fail(409, 'transfer_changed');
    const byId = new Map(r.items.map((i) => [i.itemId, { ...i }]));
    const fields = {};
    body.items.forEach((d, i) => {
      if (!isPlain(d) || !byId.has(d.itemId) || !DECISIONS.includes(d.decision)) {
        fields[`items.${i}`] = 'invalid';
        return;
      }
      const it = byId.get(d.itemId);
      it.decision = d.decision;
      it.note = text(d.note, 300);
    });
    if (Object.keys(fields).length) throw invalid(fields);
    const next = { ...r, items: r.items.map((i) => byId.get(i.itemId)) };
    next.digest = fullDigest(next);
    let saved;
    try {
      await flow().stamp(c, { ...c.payload, decisions: next.digest });
      saved = await db.saveTransferRequest(next, { expectedVersion: r.version });
    } catch (err) {
      if (err && (err.code === 'SCX_CONFLICT' || err.code === 'case_changed' || err.code === 'case_closed')) throw fail(409, 'transfer_changed');
      throw err;
    }
    return { request: requestOut(saved) };
  };

  svc.unitScope = (user, unitId) => {
    const scope = live.usable(access, user) ? access.scopeUnits(user, 'transfer.approve') : [];
    if (!unitId) return scope;
    const tree = access.tree();
    if (!tree.byId.has(unitId) || (scope !== null && !scope.includes(unitId))) throw fail(404, 'not_found');
    return [...tree.descendants(unitId)];
  };

  svc.office = async (user, query) => {
    if (!can(user, 'transfer.approve')) throw fail(403, 'forbidden');
    const get = (k) => String(query.get(k) || '');
    const status = get('status');
    if (status && (!STATUSES.includes(status) || status === 'draft')) throw invalid({ status: 'invalid' });
    const unitIds = svc.unitScope(user, get('unitId'));
    const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get('limit'))) || 50));
    const offset = Math.max(0, Math.floor(Number(get('offset'))) || 0);
    const caseId = get('caseId');
    const filter = { status: status || ['pending', 'applied', 'returned', 'rejected', 'withdrawn'], ...(unitIds ? { unitIds } : {}), ...(caseId ? { caseId: caseId.slice(0, 80) } : {}) };
    const list = await db.listTransferRequests({ ...filter, limit, offset });
    const items = [];
    for (const r of list) {
      const s = await db.findUserById(r.userId);
      items.push({ id: r.id, status: r.status, caseId: r.caseId, count: r.items.length, createdAt: r.createdAt, student: s ? { id: s.id, name: s.name, studentId: s.studentId } : null });
    }
    return { items, total: await db.countTransferRequests(filter) };
  };

  svc.credits = async (user, userId) => {
    const student = typeof userId === 'string' && userId.length <= 80 ? await db.findUserById(userId) : null;
    if (!student || !can(user, 'transfer.approve', target(student))) throw fail(404, 'not_found');
    return { items: (await db.listTransferCredits({ userId: student.id })).map((c) => ({ id: c.id, courseCode: c.courseCode, credits: c.credits, status: c.status, requestId: c.requestId, createdAt: c.createdAt, voidedAt: c.voidedAt })) };
  };

  svc.voidCredit = async (user, id, body, { prove }) => {
    const credit = typeof id === 'string' && CREDIT_ID.test(id) ? await db.getTransferCredit(id) : null;
    const student = credit ? await db.findUserById(credit.userId) : null;
    if (!student || !can(user, 'transfer.approve', target(student))) throw fail(404, 'not_found');
    const reason = isPlain(body) ? text(body.reason, 300) : '';
    if (!reason) throw invalid({ reason: 'required' });
    if (credit.status !== 'current') throw fail(409, 'already_void');
    await prove();
    const done = await db.voidTransferCredit(credit.id, { by: user.id, at: nowIso() });
    if (!done) throw fail(409, 'already_void');
    audit({ action: 'transfer_credit_voided', name: `${credit.id} ${student.studentId}` }, user);
    return { credit: { id: done.id, status: done.status, voidedAt: done.voidedAt } };
  };

  svc.rootApprover = (user) => can(user, 'transfer.approve', { unitId: access.tree().rootId });
  svc.settings = () => settingsOf(settings);
  svc.saveSettings = async (user, body, { prove }) => {
    if (!svc.rootApprover(user)) throw fail(403, 'forbidden');
    const { password, code, ...given } = isPlain(body) ? body : {};
    const next = readSettings(given);
    await prove({ password, code });
    settings.saveOverrides({ ...settings.getOverrides(), transfer: next });
    audit({ action: 'transfer_settings_changed', name: `maxShare ${next.maxShare} minPoints ${next.minPoints}` }, user);
    return { settings: next };
  };

  svc.eligible = async (c, user, step) => {
    const student = await db.findUserById(c.subjectUserId);
    if (!student) return false;
    const unitId = live.caseUnit(access, c);
    return live.eligibleBy(access, c, user, step, {
      advisor: async () => isConfirmedAdvisor(user, student) && access.is.teacher(user),
      role: async (a) => live.roleLive(access, c, user, a.roleId) && access.can(user, 'academics.view', { unitId }),
      permission: async (a) => access.can(user, a.permission, target(student)),
    });
  };

  svc.guard = async (c, { action, step }) => {
    const p = c.payload || {};
    const r = typeof p.requestId === 'string' ? await db.getTransferRequest(p.requestId) : null;
    if (action === 'cancel') {
      if (!r || r.caseId !== c.id) throw fail(409, 'transfer_changed');
      return;
    }
    if (!r || r.caseId !== c.id || r.status !== 'pending' || r.submittedDigest !== p.digest || submittedDigest(r) !== p.digest || fullDigest(r) !== r.digest) throw fail(409, 'transfer_changed');
    if (p.decisions !== r.digest && (p.decisions !== undefined || (action === 'approve' && step && step.stepId === 'registrar'))) throw fail(409, 'transfer_changed');
    if (action === 'approve' && step && step.stepId === 'registrar') {
      if (r.items.some((i) => i.decision === 'pending')) throw fail(409, 'transfer_undecided');
      const student = await db.findUserById(r.userId);
      const curriculum = r.curriculumId && typeof db.getCurriculum === 'function' ? await db.getCurriculum(r.curriculumId) : null;
      if (!student || !curriculum) throw fail(409, 'transfer_changed');
      const items = r.items.map((i) => ({ ...i }));
      const checks = await checkRules(student, curriculum, items, { accepted: true });
      const blocking = checks.filter((x) => x.code === 'share_exceeded' || items.some((i) => i.itemId === x.itemId && i.decision === 'accepted'));
      if (blocking.length) throw fail(409, 'transfer_not_allowed');
    }
  };

  svc.onDecided = async (c) => {
    const p = c.payload || {};
    const r = typeof p.requestId === 'string' ? await db.getTransferRequest(p.requestId) : null;
    if (!r || r.caseId !== c.id) return;
    const status = OUT_OF[c.status];
    if (!status) return;
    if (status === 'applied') {
      const credits = r.items.filter((i) => i.decision === 'accepted').map((i) => ({ id: `tc_${r.id}_${i.itemId}`, userId: r.userId, curriculumId: r.curriculumId, courseCode: i.to, credits: i.credits, requestId: r.id }));
      await db.createTransferCredits(credits);
    }
    if (r.status === status) return;
    await db.saveTransferRequest({ ...r, status, decidedAt: nowIso() }, { expectedVersion: r.version });
  };

  svc.importRequests = async (user, rows) => {
    const byStudent = new Map();
    for (const row of rows) {
      if (!byStudent.has(row.student.id)) byStudent.set(row.student.id, { student: row.student, rows: [] });
      byStudent.get(row.student.id).rows.push(row);
    }
    const out = { created: 0, updated: 0, errors: [] };
    for (const { student, rows: list } of byStudent.values()) {
      if ((await db.countTransferRequests({ userId: student.id, status: 'pending' })) > 0) {
        for (const x of list) out.errors.push({ line: x.line, column: 'student_id', code: 'request_open' });
        continue;
      }
      const first = list[0];
      const items = [];
      for (const x of list) {
        const course = await courseOf(x.courseCode);
        const credits = course ? Number(course.credits) || 0 : 0;
        items.push({ itemId: `i${items.length + 1}`, from: { code: x.courseCode, name: x.institution, credits, letter: '', term: '' }, to: x.courseCode, credits, decision: 'accepted', note: '' });
      }
      const r = {
        id: newId('tr'), userId: student.id, status: 'draft', caseId: null, source: 'import', createdBy: user.id, curriculumId: first.curriculumId,
        institution: { name: first.institution, country: first.country }, evidenceIds: [], items, version: 0,
      };
      try {
        await startCase(r, student, user);
        out.created += 1;
      } catch (err) {
        for (const x of list) out.errors.push({ line: x.line, column: 'student_id', code: (err && err.code === 'SCX_CONFLICT') || (err && err.status === 409) ? 'request_open' : 'failed' });
      }
    }
    return out;
  };

  svc.session = async (user) => ({ own: isStudent(user), office: can(user, 'transfer.approve') });
  svc.access = access;
  return svc;
}

module.exports = { createTransfer, settingsOf, readSettings, TYPE, DEFAULTS };
