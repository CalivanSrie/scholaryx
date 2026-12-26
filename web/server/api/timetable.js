'use strict';

/**
 * Class timetable: admins import it from the registration system (CSV); students see their classes
 * and advisor; teachers see the sections they teach. Who may sign what depends on it
 * (server/lib/timetable.js, server/api/signatures.js).
 * Needs the timetable methods of the database adapter (server/db/CONTRACT.md).
 */

const crypto = require('node:crypto');
const { HttpError } = require('../lib/http');
const { checkUpload } = require('../lib/file-checks/pool');
const tt = require('../lib/timetable');
const R = require('../lib/academics/rules');
const { termIdOf, normalizeSectionId, sectionIdOf } = require('../lib/academics/legacy');
const { createProof, registerProofPurpose } = require('../lib/proof');
const { ANY, rejectUnknown } = require('../lib/admin-guard');
const grants = require('../lib/grants');

const KINDS = new Set(['sections', 'enrollments', 'advisors']);
const METHODS = ['replaceTimetableTerm', 'replaceEnrollments', 'setAdvisors', 'listTimetableTerms', 'getTimetable', 'listEnrollments'];
const PURPOSE = 'timetable_import';
const PLAN_NAMES = 20;

registerProofPurpose(PURPOSE, { permission: 'admin.settings', feature: 'timetable' });

function register(route, { db, auth, settings, access, mail = null }) {
  const supported = () => METHODS.every((m) => typeof db[m] === 'function');
  const need = () => {
    if (!supported()) throw new HttpError(404, 'not_available');
  };
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => log(user, entry) });

  async function accounts(numbers) {
    let list;
    if (typeof db.findUsersByStudentIds === 'function') list = await db.findUsersByStudentIds(numbers);
    else {
      list = [];
      for (const n of numbers) {
        const u = await db.findUserByLogin(n);
        if (u && String(u.studentId).toLowerCase() === n) list.push(u);
      }
    }
    return new Map(list.map((u) => [String(u.studentId).toLowerCase(), u]));
  }

  async function refuseClosedTerm(term) {
    if (!term || typeof db.listTerms !== 'function') return;
    const id = termIdOf(term);
    if ((await db.listTerms()).some((t) => t.id === id && t.status === 'closed')) throw new HttpError(409, 'term_closed');
  }

  async function refuseOwnChange(user, term, enrollments) {
    const now = new Set((await db.listEnrollments(term, user.id)).map(normalizeSectionId));
    const next = new Set(enrollments.filter((e) => e.userId === user.id).map((e) => normalizeSectionId(e.sectionId)));
    if (now.size !== next.size || [...now].some((id) => !next.has(id))) throw new HttpError(403, 'own_request');
  }

  async function refuseSelfAdvisor(user, pairs) {
    for (const { userId, advisorId } of pairs) {
      if (advisorId !== user.id) continue;
      const student = await db.findUserById(userId);
      if (!student || student.advisorId !== user.id) throw new HttpError(403, 'records_no_self_advisor');
    }
  }

  async function refuseLostRecords(user, term, sections) {
    if (typeof db.listSectionEnrollments !== 'function') return;
    const termId = termIdOf(term);
    const kept = new Set(sections.map((s) => sectionIdOf(termId, s.courseCode, s.section)));
    const lost = (await db.listSectionEnrollments({ termId })).filter((e) => !kept.has(e.sectionId));
    if (lost.some((e) => e.userId === user.id)) throw new HttpError(403, 'own_request');
    if (lost.some((e) => e.status === 'withdrawn' || e.status === 'waitlisted')) throw new HttpError(409, 'sections_have_records');
  }

  const plans = () => typeof db.sectionUse === 'function' && typeof db.listSectionEnrollments === 'function';
  const counted = (e) => e.status === 'enrolled' || e.status === 'audit';
  const rowKey = (e) => `${e.userId}\n${e.sectionId}`;

  function sealPlan(kind, termId, counts, lost) {
    const stamp = crypto.createHash('sha256').update(JSON.stringify([kind, termId, counts, [...lost].sort()])).digest('hex').slice(0, 32);
    return { ...counts, stamp };
  }

  async function lostNames(list) {
    const shown = [];
    for (const e of list.slice(0, PLAN_NAMES)) {
      const u = await db.findUserById(e.userId);
      const [, courseCode, section] = e.sectionId.split('|');
      shown.push({ studentId: u ? u.studentId : '–', name: u ? u.name : '–', courseCode, section });
    }
    return shown;
  }

  async function planEnrollments(term, enrollments) {
    if (!plans()) return null;
    const termId = termIdOf(term);
    const now = new Map((await db.listSectionEnrollments({ termId })).map((e) => [rowKey(e), e]));
    const next = new Set(enrollments.map((e) => rowKey({ userId: e.userId, sectionId: normalizeSectionId(e.sectionId) })));
    const removed = [...now.values()].filter((e) => counted(e) && !next.has(rowKey(e)));
    const changed = [...now.values()].filter((e) => !counted(e) && next.has(rowKey(e)));
    const kept = [...now.values()].filter((e) => counted(e) && next.has(rowKey(e))).length;
    const confirmed = [...removed, ...changed].map(rowKey);
    const counts = { added: next.size - kept - changed.length, removed: removed.length, changed: changed.length, kept };
    return { view: { ...sealPlan('enrollments', termId, counts, confirmed), names: await lostNames(removed) }, needed: confirmed.length > 0, confirmed };
  }

  async function planSections(term, sections) {
    if (!plans()) return null;
    const termId = termIdOf(term);
    const now = await db.listSections({ termId, limit: 1000000 });
    const next = new Set(sections.map((s) => sectionIdOf(termId, s.courseCode, s.section)));
    const gone = now.filter((s) => !next.has(s.id));
    const goneIds = gone.map((s) => s.id);
    const blocked = (await db.sectionUse(goneIds)).filter((x) => Object.keys(x.uses).some((k) => k !== 'students'));
    if (blocked.length) {
      const err = new HttpError(409, 'sections_have_records');
      err.detail = JSON.stringify({ sections: blocked.slice(0, PLAN_NAMES), more: Math.max(0, blocked.length - PLAN_NAMES) });
      throw err;
    }
    const lost = (await db.listSectionEnrollments({ termId })).filter((e) => !next.has(e.sectionId));
    const kept = now.length - gone.length;
    const counts = { added: next.size - kept, removed: gone.length, kept, students: lost.length };
    return {
      view: { ...sealPlan('sections', termId, counts, [...goneIds, ...lost.map(rowKey)]), names: gone.slice(0, PLAN_NAMES).map((s) => ({ courseCode: s.courseCode, section: s.section })) },
      needed: gone.length > 0,
      confirmed: { sections: goneIds, enrollments: lost.map(rowKey) },
    };
  }

  const confirmNeeded = (plan) => {
    const err = new HttpError(409, 'import_confirm_needed');
    err.detail = JSON.stringify(plan.view);
    return err;
  };

  async function replaceAsSeen(makePlan, confirm, save) {
    const plan = await makePlan();
    if (plan && plan.needed && confirm !== plan.view.stamp) throw confirmNeeded(plan);
    try {
      await save(plan ? { confirmed: plan.confirmed } : undefined);
    } catch (err) {
      if (!plan || err.code !== 'SCX_CONFLICT') throw err;
      throw confirmNeeded(await makePlan());
    }
    return plan;
  }

  async function teacherNames(ids) {
    const out = new Map();
    for (const id of new Set(ids.filter(Boolean))) {
      const u = await db.findUserById(id);
      if (u && access.is.teacher(u)) out.set(id, u.name);
    }
    return out;
  }

  // ---------- Admin: import and choose the current term ----------

  route('GET', '/api/admin/timetable', async ({ user }) => {
    access.require(user, 'admin.settings');
    need();
    return {
      terms: await db.listTimetableTerms(),
      currentTerm: await tt.currentTerm(db, settings),
      chosenTerm: (settings.get().timetable || {}).currentTerm || '',
    };
  }, { feature: 'timetable' });

  route('POST', '/api/admin/timetable/current', async ({ user, body }) => {
    access.require(user, 'admin.settings');
    need();
    rejectUnknown(body, { term: ANY }, { code: 'invalid_fields' });
    const term = R.termParam(body.term, { legacy: true });
    if (term && !(await db.listTimetableTerms()).some((t) => termIdOf(t.term) === termIdOf(term))) throw new HttpError(400, 'unknown_term');
    settings.saveOverrides({ ...settings.getOverrides(), timetable: { currentTerm: term } });
    log(user, { action: 'timetable_term', name: term || 'latest' });
    return { currentTerm: await tt.currentTerm(db, settings) };
  }, { feature: 'timetable' });

  route('POST', '/api/admin/timetable/import/:kind', async ({ req, user, params, query, body, purpose }) => {
    access.require(user, 'admin.settings');
    need();
    const kind = params.kind;
    if (!KINDS.has(kind)) throw new HttpError(404, 'not_found');
    const term = R.termParam(query.get('term'), { legacy: true });
    if (kind !== 'advisors' && !term) throw new HttpError(400, 'bad_term');
    await checkUpload(body, purpose); // a real UTF-8 text file, size limit
    if (kind !== 'advisors') await refuseClosedTerm(term);
    const preview = query.get('preview') === '1' && kind !== 'advisors';
    if (!preview) await proof.proveWithToken(req, user, PURPOSE);
    const confirm = query.get('confirm') || '';
    const text = tt.readFile(body.toString('utf8'), kind);
    const people = await accounts(tt.accountNumbers(text, kind));

    let result;
    let waiting = null;
    let plan = null;
    if (kind === 'sections') {
      result = tt.readSections(text, term, people, access.is);
      if (!result.errors.length) {
        await refuseLostRecords(user, term, result.sections);
        const makePlan = () => planSections(term, result.sections);
        plan = preview ? await makePlan() : await replaceAsSeen(makePlan, confirm, (opts) => db.replaceTimetableTerm(term, { courses: result.courses, sections: result.sections }, opts));
      }
    } else if (kind === 'enrollments') {
      const { sections } = await db.getTimetable(term);
      if (!sections.length) throw new HttpError(409, 'import_sections_first');
      result = tt.readEnrollments(text, term, people, sections, access.is);
      if (!result.errors.length) {
        await refuseOwnChange(user, term, result.enrollments);
        const makePlan = () => planEnrollments(term, result.enrollments);
        plan = preview ? await makePlan() : await replaceAsSeen(makePlan, confirm, (opts) => db.replaceEnrollments(term, result.enrollments, opts));
      }
    } else {
      result = tt.readAdvisors(text, people, access.is);
      if (!result.errors.length) {
        await refuseSelfAdvisor(user, result.pairs);
        const pairs = [];
        const ask = [];
        for (const p of result.pairs) {
          const student = await db.findUserById(p.userId);
          const confirmed = Boolean(p.advisorId) && Boolean(student) && access.can(user, 'records.manage', { orgUnitId: student.orgUnitId || '' });
          pairs.push({ ...p, confirmed });
          if (p.advisorId && student && !confirmed && student.advisorRecords !== p.advisorId) ask.push([p.userId, p.advisorId]);
        }
        await db.setAdvisors(pairs);
        if (ask.length) waiting = await grants.attach({ db, settings, access, mail }).askAdvisors(user, ask);
      }
    }
    if (result.errors.length) {
      const err = new HttpError(422, 'import_has_errors');
      err.detail = JSON.stringify(result.errors);
      throw err;
    }
    const counts = kind === 'sections' ? { courses: result.courses.length, sections: result.sections.length }
      : kind === 'enrollments' ? { enrollments: result.enrollments.length, duplicates: result.duplicates }
        : { advisors: result.pairs.length };
    if (preview) return { preview: true, plan: plan ? plan.view : null, counts, warnings: result.warnings || [] };
    const { stamp, names, ...changes } = plan ? plan.view : {};
    log(user, { action: 'timetable_import', name: `${kind}${term ? ` ${term}` : ''}: ${JSON.stringify({ ...counts, ...changes })}` });
    return { ok: true, counts, ...(plan ? { changes } : {}), warnings: result.warnings || [], terms: await db.listTimetableTerms(), ...(waiting ? { grant: { waiting, advisors: true } } : {}) };
  }, { feature: 'timetable', upload: 'csv' });

  // ---------- Everyone: my classes (students) or my sections (teachers) ----------

  route('GET', '/api/me/timetable', async ({ user }) => {
    if (!supported()) return { available: false };
    const term = await tt.currentTerm(db, settings);
    const { courses, sections } = term ? await db.getTimetable(term) : { courses: [], sections: [] };
    const mine = new Set(term ? await db.listEnrollments(term, user.id) : []);
    const teaches = access.can(user, 'sign.requests');
    const shown = sections.filter((s) => mine.has(s.id) || (teaches && s.teacherIds.includes(user.id)));
    const names = await teacherNames([user.advisorId, ...shown.flatMap((s) => s.teacherIds)]);
    const teachersOf = (ids) => ids.map((id) => ({ id, name: names.get(id) || '–' }));
    // available: there is something to show (an advisor, classes or sections taught), not only the feature.
    const out = { available: false, term, classes: [], teaching: [], advisor: null };
    if (user.advisorId && names.has(user.advisorId)) out.advisor = { id: user.advisorId, name: names.get(user.advisorId) };
    out.available = Boolean(out.advisor);
    if (!term) return out;
    const courseBy = new Map(courses.map((c) => [c.code, c]));
    const shape = (s) => ({
      id: s.id, code: s.courseCode, name: (courseBy.get(s.courseCode) || {}).name || '', names: (courseBy.get(s.courseCode) || {}).names || null, section: s.section,
      schedule: s.schedule, teachers: teachersOf(s.teacherIds),
    });
    out.classes = sections.filter((s) => mine.has(s.id)).map(shape);
    if (teaches) out.teaching = sections.filter((s) => s.teacherIds.includes(user.id)).map(shape);
    out.available = Boolean(out.advisor || out.classes.length || out.teaching.length);
    return out;
  }, { feature: 'timetable' });
}

module.exports = { register };
