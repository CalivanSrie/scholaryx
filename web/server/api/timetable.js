'use strict';

/**
 * Class timetable: admins import it from the registration system (CSV); students see their classes
 * and advisor; teachers see the sections they teach. Who may sign what depends on it
 * (server/lib/timetable.js, server/api/signatures.js).
 * Needs the timetable methods of the database adapter (server/db/CONTRACT.md).
 */

const { HttpError } = require('../lib/http');
const { inspect } = require('../lib/uploads');
const tt = require('../lib/timetable');
const R = require('../lib/academics/rules');
const { termIdOf, normalizeSectionId, sectionIdOf } = require('../lib/academics/legacy');
const { createProof, registerProofPurpose } = require('../lib/proof');
const { ANY, rejectUnknown } = require('../lib/admin-guard');
const grants = require('../lib/grants');

const KINDS = new Set(['sections', 'enrollments', 'advisors']);
const METHODS = ['replaceTimetableTerm', 'replaceEnrollments', 'setAdvisors', 'listTimetableTerms', 'getTimetable', 'listEnrollments'];
const PURPOSE = 'timetable_import';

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
    inspect(body, purpose); // a real UTF-8 text file, size limit
    if (kind !== 'advisors') await refuseClosedTerm(term);
    await proof.proveWithToken(req, user, PURPOSE);
    const text = tt.readFile(body.toString('utf8'), kind);
    const people = await accounts(tt.accountNumbers(text, kind));

    let result;
    let waiting = null;
    if (kind === 'sections') {
      result = tt.readSections(text, term, people, access.is);
      if (!result.errors.length) {
        await refuseLostRecords(user, term, result.sections);
        await db.replaceTimetableTerm(term, { courses: result.courses, sections: result.sections });
      }
    } else if (kind === 'enrollments') {
      const { sections } = await db.getTimetable(term);
      if (!sections.length) throw new HttpError(409, 'import_sections_first');
      result = tt.readEnrollments(text, term, people, sections, access.is);
      if (!result.errors.length) {
        await refuseOwnChange(user, term, result.enrollments);
        await db.replaceEnrollments(term, result.enrollments);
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
    log(user, { action: 'timetable_import', name: `${kind}${term ? ` ${term}` : ''}: ${JSON.stringify(counts)}` });
    return { ok: true, counts, warnings: result.warnings || [], terms: await db.listTimetableTerms(), ...(waiting ? { grant: { waiting, advisors: true } } : {}) };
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
