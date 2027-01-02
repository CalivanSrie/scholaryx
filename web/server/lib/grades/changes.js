'use strict';

const crypto = require('node:crypto');
const S = require('./scale');
const { sha256 } = require('./digest');
const { targetsOf } = require('./rights');
const { followUps } = require('./follow');
const { startWithRecord, recordAtStart, saveAll } = require('../workflow/start-with');

const MAX_ITEMS = 200;
const MAX_REASON = 300;
const ID = /^gc_[A-Za-z0-9_-]{8,40}$/;
const KINDS = ['change', 'appeal', 'import'];
const STATUSES = ['pending', 'applied', 'rejected', 'withdrawn', 'stale'];
const TYPES = { change: 'grades.change', appeal: 'grades.appeal', import: 'grades.import' };
const SEE_RIGHTS = ['grades.review', 'grades.approve', 'grades.manage'];
const IMPORT_RIGHTS = ['grades.approve', 'grades.manage'];
const newId = () => `gc_${crypto.randomBytes(12).toString('base64url')}`;
const newCaseId = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;

function createChanges(svc) {
  const { db } = svc;

  const digestOf = (change) => sha256({ kind: change.kind, sectionId: change.sectionId || null, items: change.items });

  async function openFor(sectionId, kind) {
    return db.listGradeChanges({ kind, sectionId, status: 'pending', limit: 5000 });
  }

  async function start(change, { type, user, unitId, title, context }) {
    const e = svc.requireEngine();
    const row = { ...change, unitId: unitId || null };
    return startWithRecord({
      db, step: ['createGradeChange', row], record: row, log: svc.log,
      start: (save) => e.start({
        id: change.caseId, type, subjectUserId: change.kind === 'appeal' ? user.id : change.createdBy, createdBy: change.createdBy, unitId, title,
        payload: { changeId: change.id, count: change.items.length, digest: change.digest }, context, save: save && save.create,
      }),
      undo: () => db.updateGradeChange(change.id, { status: 'withdrawn', decidedAt: svc.nowIso() }, { from: 'pending' }).catch(() => {}),
    });
  }

  async function mayFile(user, section) {
    if (await svc.rights.canEnter(user, section)) return true;
    if (!svc.rights.can(user, 'grades.manage', svc.rights.unitOf(section))) return false;
    return (await svc.teachersOf(section)).length === 0;
  }

  async function create(user, body, { prove }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['sectionId', 'items', 'password', 'code'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    const section = await svc.sectionOr404(body.sectionId);
    if (!(await mayFile(user, section))) throw svc.deny(user, section);
    svc.requireEngine();
    return svc.serial(`changes:${section.id}`, async () => {
      const sheet = await db.getGradeSheet(section.id);
      if (!sheet || sheet.status !== 'published') throw svc.fail(409, 'not_published');
      const list = body.items;
      if (!Array.isArray(list) || !list.length || list.length > MAX_ITEMS) throw svc.invalid({ items: 'invalid' });
      const scale = svc.config().scale;
      const allowed = S.typable(scale, sheet.mode);
      const grades = new Map((await db.listGrades({ sectionId: section.id, status: 'current', limit: 5000 })).map((g) => [g.userId, g]));
      const fields = {};
      const seen = new Set();
      const items = list.map((it, i) => {
        const at = `items.${i}`;
        if (!it || typeof it !== 'object' || Array.isArray(it)) {
          fields[at] = 'invalid';
          return null;
        }
        for (const k of Object.keys(it)) if (!['userId', 'to', 'reason'].includes(k)) fields[`${at}.${k}`] = 'unknown_setting';
        const g = typeof it.userId === 'string' ? grades.get(it.userId) : null;
        if (!g || seen.has(it.userId)) {
          fields[`${at}.userId`] = 'invalid';
          return null;
        }
        seen.add(it.userId);
        if (typeof it.to !== 'string' || !allowed.has(it.to)) throw svc.fail(400, 'letter_not_allowed');
        if (it.to === g.letter) fields[`${at}.to`] = 'same';
        const reason = svc.text(it.reason, MAX_REASON);
        if (!reason) fields[`${at}.reason`] = 'required';
        return { gradeId: g.id, userId: g.userId, baseVersion: g.version, from: g.letter, to: it.to, reason };
      }).filter(Boolean);
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const busy = new Set((await openFor(section.id, 'change')).flatMap((c) => (c.items || []).map((x) => x.gradeId)));
      if (items.some((x) => busy.has(x.gradeId))) throw svc.fail(409, 'change_open');
      await prove();
      const change = { id: newId(), kind: 'change', sectionId: section.id, createdBy: user.id, items, reason: '', status: 'pending', caseId: newCaseId(), createdAt: svc.nowIso() };
      change.digest = digestOf(change);
      const info = await svc.infoOf(section);
      await start(change, { type: TYPES.change, user, unitId: section.unitId || null, title: svc.titleOf('change', { ...info, count: items.length }) });
      return { change: { id: change.id, caseId: change.caseId } };
    });
  }

  async function caseOf(change) {
    return change.caseId && typeof db.getCase === 'function' ? db.getCase(change.caseId) : null;
  }

  async function selfIn(user, change, section) {
    return gradedIn(change, [user.id]) || (Boolean(section) && await svc.rights.enrolledIn(user.id, section.id));
  }

  async function seeLevel(user, change) {
    if (!user || user.active === false) return null;
    if (change.kind === 'appeal' && (change.items || []).some((x) => x.userId === user.id)) return change.createdBy === user.id ? 'full' : 'own';
    const section = change.sectionId ? await db.getSection(change.sectionId) : null;
    if (await selfIn(user, change, section)) return null;
    if (section) {
      if ((section.teacherIds || []).includes(user.id) && await svc.rights.canEnter(user, section)) return 'full';
      if (['grades.review', 'grades.approve', 'grades.manage'].some((k) => svc.rights.can(user, k, svc.rights.unitOf(section)))) return 'full';
    }
    const c = await caseOf(change);
    if (svc.rights.assigneeOf(user, c) && await eligible(c, user)) return 'full';
    if (change.kind === 'import' && c && ['grades.approve', 'grades.manage'].some((k) => svc.rights.can(user, k, { unitId: c.unitId }))) return 'full';
    return null;
  }

  async function changeOut(change, level, sections = new Map()) {
    const section = change.sectionId ? sections.get(change.sectionId) || await db.getSection(change.sectionId) : null;
    if (section) sections.set(section.id, section);
    const by = await db.findUserById(change.createdBy);
    const out = {
      id: change.id, kind: change.kind, sectionId: change.sectionId, courseCode: section ? section.courseCode : null, section: section ? section.section : null,
      termId: section ? section.termId : null, status: change.status, count: (change.items || []).length, caseId: change.caseId,
      createdBy: by ? { id: by.id, name: by.name } : { id: change.createdBy, name: '' }, createdAt: change.createdAt, decidedAt: change.decidedAt,
    };
    if (level === 'own') {
      out.items = change.items.map((x) => ({ gradeId: x.gradeId, userId: x.userId }));
      out.reason = change.reason;
      return out;
    }
    const users = await svc.namesOf([...new Set((change.items || []).map((x) => x.userId))]);
    out.reason = change.reason;
    if (change.kind === 'appeal') out.follow = (await followUps(db, [change])).get(change.id) || null;
    out.items = (change.items || []).slice(0, 5000).map((x) => {
      const u = users.get(x.userId);
      const base = { userId: x.userId, studentId: u ? u.studentId || '' : '', name: u ? u.name || '' : '' };
      if (change.kind === 'import') return { ...base, termId: x.termId, courseCode: x.courseCode, credits: x.credits, letter: x.letter };
      if (change.kind === 'appeal') return { ...base, gradeId: x.gradeId };
      return { ...base, gradeId: x.gradeId, from: x.from, to: x.to, reason: x.reason };
    });
    return out;
  }

  async function view(user, id) {
    const change = typeof id === 'string' && ID.test(id) ? await db.getGradeChange(id) : null;
    const level = change ? await seeLevel(user, change) : null;
    if (!level) throw svc.fail(404, 'not_found');
    return { change: await changeOut(change, level) };
  }

  async function taughtBy(user) {
    if (!user || user.active === false || !svc.rights.can(user, 'grades.enter')) return [];
    const list = (await db.listSections({ teacherId: user.id, limit: 5000 })).filter((s) => svc.rights.can(user, 'grades.enter', svc.rights.unitOf(s)));
    if (!list.length) return [];
    const enrolled = new Set((await db.listSectionEnrollments({ userId: user.id })).map((e) => e.sectionId));
    return list.filter((s) => !enrolled.has(s.id)).map((s) => s.id);
  }

  async function pageOf(user, where, { limit, offset, sections, fallback = null }) {
    const out = [];
    for (const c of await db.listGradeChanges({ ...where, limit, offset })) {
      const level = (await seeLevel(user, c)) || (fallback && !(await selfIn(user, c, c.sectionId ? await db.getSection(c.sectionId) : null)) ? fallback : null);
      if (level) out.push(await changeOut(c, level, sections));
    }
    return { items: out, total: await db.countGradeChanges(where) };
  }

  async function list(user, query) {
    const get = (k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
    const kind = get('kind');
    const status = get('status');
    const sectionId = get('sectionId');
    if (kind && !KINDS.includes(kind)) throw svc.invalid({ kind: 'invalid' });
    if (status && !STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const limit = Math.max(1, Math.min(200, Math.floor(Number(get('limit')) || 50)));
    const offset = Math.max(0, Math.floor(Number(get('offset')) || 0));
    const filter = { ...(kind ? { kind } : {}), ...(status ? { status } : {}) };
    const sections = new Map();
    const opts = { limit, offset, sections };
    if (sectionId) {
      const section = await svc.sectionOr404(sectionId);
      const teacher = (section.teacherIds || []).includes(user.id) && await svc.rights.canEnter(user, section);
      if (!teacher && !svc.rights.staffOn(user, section)) throw svc.deny(user, section);
      sections.set(section.id, section);
      const full = teacher || SEE_RIGHTS.some((k) => svc.rights.can(user, k, svc.rights.unitOf(section)));
      return pageOf(user, { ...filter, sectionId, ...(full ? {} : { mine: { userId: user.id, sectionIds: [] } }) }, opts);
    }
    const scope = svc.rights.scopeOf(user, SEE_RIGHTS);
    const importScope = svc.rights.scopeOf(user, IMPORT_RIGHTS);
    const imports = importScope === null ? {} : { importUnitIds: importScope };
    if (scope === null) return pageOf(user, { ...filter, ...imports }, { ...opts, fallback: 'full' });
    if (scope.length) return pageOf(user, { ...filter, unitIds: scope, ...imports, mine: { userId: user.id, sectionIds: await taughtBy(user) } }, opts);
    const own = svc.access.is.student(user) && !svc.rights.can(user, 'grades.enter') ? { userId: user.id, kind: 'appeal' } : { mine: { userId: user.id, sectionIds: await taughtBy(user) } };
    return pageOf(user, { ...filter, ...own }, opts);
  }

  async function withdraw(user, id) {
    const change = typeof id === 'string' && ID.test(id) ? await db.getGradeChange(id) : null;
    if (!change || !(await seeLevel(user, change))) throw svc.fail(404, 'not_found');
    if (change.createdBy !== user.id) throw svc.fail(403, 'forbidden');
    if (change.status !== 'pending') throw svc.fail(409, 'case_closed');
    const e = svc.requireEngine();
    const c = await caseOf(change);
    if (c && (c.status === 'pending' || c.status === 'returned')) await e.cancel(c.id, c.createdBy);
    await db.updateGradeChange(change.id, { status: 'withdrawn', decidedAt: svc.nowIso() }, { from: 'pending' });
    return { change: await changeOut(await db.getGradeChange(change.id), 'full') };
  }

  async function changeFor(c) {
    const first = recordAtStart(db, c.id);
    if (first) return first;
    const p = c.payload || {};
    const change = typeof p.changeId === 'string' && ID.test(p.changeId) ? await db.getGradeChange(p.changeId) : null;
    return change && change.caseId === c.id ? change : null;
  }

  async function unitsOf(change) {
    const users = await svc.namesOf([...new Set(change.items.map((x) => x.userId))]);
    return [...new Set([...users.values()].map((u) => (u ? u.orgUnitId || null : 'missing')))];
  }

  const gradedIn = (change, ids) => (change.items || []).some((x) => ids.includes(x.userId));

  async function eligible(c, user, step = null) {
    if (!user || user.active === false || svc.rights.held(user)) return false;
    const change = await changeFor(c);
    if (!change) return false;
    if (change.kind !== 'appeal' && gradedIn(change, [user.id])) return false;
    if (change.kind === 'appeal') {
      const teachers = c.context && Array.isArray(c.context.teachers) ? c.context.teachers : [];
      const section = change.sectionId ? await db.getSection(change.sectionId) : null;
      return teachers.includes(user.id) && Boolean(section) && await svc.rights.canEnter(user, section);
    }
    if (change.kind === 'import') {
      const units = await unitsOf(change);
      return !units.includes('missing') && units.every((unitId) => svc.rights.can(user, 'grades.approve', { unitId }));
    }
    const section = change.sectionId ? await db.getSection(change.sectionId) : null;
    if (!section) return false;
    if ((section.teacherIds || []).includes(user.id) || await svc.rights.enrolledIn(user.id, section.id)) return false;
    if (!svc.rights.decidesOver(user, section.unitId || null)) return false;
    const sheet = await db.getGradeSheet(section.id);
    if (sheet && sheet.editors.includes(user.id)) return false;
    return svc.rights.stepsRight(user, c.type, targetsOf(c, user, step), section);
  }

  async function guard(c, { action, user = null, onBehalfOf = null }) {
    const change = await changeFor(c);
    if (!change) throw svc.fail(409, 'grade_changed');
    if (action === 'cancel') return;
    if (change.kind !== 'appeal' && gradedIn(change, [user && user.id, onBehalfOf].filter(Boolean))) throw svc.fail(403, 'own_request');
    if (change.status !== 'pending' || digestOf(change) !== (c.payload || {}).digest || change.digest !== (c.payload || {}).digest) throw svc.fail(409, 'grade_changed');
    if (change.kind !== 'change') return;
    for (const x of change.items) {
      const g = await db.getGrade(x.gradeId);
      if (!g || g.status !== 'current' || g.version !== x.baseVersion) throw svc.fail(409, 'grade_changed');
    }
  }

  const close = (change, status) => db.updateGradeChange(change.id, { status, decidedAt: svc.nowIso() }, { from: 'pending' });

  async function appliedBefore(c, change) {
    for (const x of change.items) {
      const g = await db.getGrade(x.gradeId);
      if (!g || g.status !== 'current' || g.letter !== x.to || g.caseId !== c.id) return false;
    }
    return true;
  }

  async function applyChange(c, change) {
    const scale = svc.config();
    const list = change.items.map((x) => {
      const f = S.flagsOf(scale.scale, x.to) || { points: null, gpa: false, earn: false, register: true };
      return { id: x.gradeId, expectedVersion: x.baseVersion, patch: { letter: x.to, points: f.points, gpa: f.gpa, earn: f.earn, register: f.register, scaleVersion: scale.scaleVersion, source: 'change', caseId: c.id } };
    });
    const by = lastApprover(c);
    const audits = change.items.map((x) => ({ by, sectionId: change.sectionId, userId: x.userId, what: 'grade', from: x.from, to: x.to, reason: x.reason, caseId: c.id }));
    const closed = ['updateGradeChange', change.id, { status: 'applied', decidedAt: svc.nowIso() }, { from: 'pending' }];
    try {
      await saveAll(db, [['updateGrades', list], closed, ['addGradeAudit', audits]]);
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      if (!(await appliedBefore(c, change))) {
        await close(change, 'stale');
        return;
      }
      const noted = await db.listGradeAudit({ sectionId: change.sectionId, limit: 5000 });
      const missing = audits.filter((a) => !noted.some((n) => n.caseId === c.id && n.userId === a.userId && n.what === 'grade'));
      await saveAll(db, [...(missing.length ? [['addGradeAudit', missing]] : []), closed]);
    }
    const section = await db.getSection(change.sectionId);
    const info = section ? await svc.infoOf(section) : { courseCode: '', section: '', termId: '' };
    svc.audit({ action: 'grade_changed', name: `${info.courseCode} ${info.section} ${info.termId}: ${change.items.length}` });
  }

  function lastApprover(c) {
    const d = [...(c.history || [])].reverse().find((h) => h && h.action === 'approve');
    return d ? d.by : 'system';
  }

  async function applyImport(c, change) {
    const scale = svc.config();
    const users = await svc.namesOf([...new Set(change.items.map((x) => x.userId))]);
    const at = svc.nowIso();
    const by = lastApprover(c);
    const rows = [];
    const courses = new Map();
    for (const x of change.items) {
      const f = S.flagsOf(scale.scale, x.letter) || { points: null, gpa: false, earn: false, register: true };
      if (!courses.has(x.courseCode)) courses.set(x.courseCode, await db.getCourse(x.courseCode));
      const course = courses.get(x.courseCode);
      const u = users.get(x.userId);
      rows.push({
        userId: x.userId, termId: x.termId, sectionId: null, courseCode: x.courseCode, courseName: course ? course.name : { en: x.courseCode, th: x.courseCode },
        credits: Number(x.credits), creditPattern: course ? course.creditPattern || '' : '', letter: x.letter, points: f.points, gpa: f.gpa, earn: f.earn, register: f.register,
        scaleVersion: scale.scaleVersion, source: 'import', status: 'current', version: 1, publishedAt: at, publishedBy: by, caseId: c.id, unitId: u ? u.orgUnitId || null : null,
      });
    }
    const out = await db.createGrades(rows, { audit: { by, reason: 'import', caseId: c.id } });
    await close(change, 'applied');
    svc.audit({ action: 'grade_import', name: `${change.id}: created ${out.created.length}, duplicates ${out.duplicates.length}` });
  }

  async function onDecided(c) {
    const change = await changeFor(c);
    if (!change || change.status !== 'pending') return;
    if (c.status === 'cancelled') return close(change, 'withdrawn');
    if (c.status === 'rejected' || c.status === 'returned') return close(change, 'rejected');
    if (c.status !== 'approved') return;
    if (change.kind === 'appeal') return close(change, 'applied');
    if (change.kind === 'import') return applyImport(c, change);
    return applyChange(c, change);
  }

  async function startImport(user, rows, { unitId }) {
    const change = { id: newId(), kind: 'import', sectionId: null, createdBy: user.id, items: rows, reason: '', status: 'pending', caseId: newCaseId(), createdAt: svc.nowIso() };
    change.digest = digestOf(change);
    await start(change, { type: TYPES.import, user, unitId, title: svc.titleOf('import', { courseCode: '', count: rows.length }) });
    return change;
  }

  async function startAppeal(user, grade, section, reason, teachers) {
    const change = { id: newId(), kind: 'appeal', sectionId: section.id, createdBy: user.id, items: [{ gradeId: grade.id, userId: user.id }], reason, status: 'pending', caseId: newCaseId(), createdAt: svc.nowIso() };
    change.digest = digestOf(change);
    const info = await svc.infoOf(section);
    await start(change, { type: TYPES.appeal, user, unitId: section.unitId || null, title: svc.titleOf('appeal', { ...info, count: 1 }), context: { teachers } });
    return change;
  }

  return {
    createChange: create, listChanges: list, changeView: view, withdrawChange: withdraw, changeEligible: eligible, changeGuard: guard, changeDecided: onDecided,
    startImport, startAppeal, openFor, changeFor, CHANGE_TYPES: TYPES,
  };
}

module.exports = { createChanges, TYPES, ID };
