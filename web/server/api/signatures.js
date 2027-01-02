'use strict';

/**
 * Asking a specific teacher to sign a request ("tagging"), and the teacher signing it.
 *
 * Only teachers related to the student can be asked (server/lib/timetable.js):
 *   relation 'advisor'  the student's advisor
 *   relation 'course'   a teacher of a section the student is enrolled in this term (sectionId)
 *   relation 'staff'    staff only: any teacher, with a written reason (kept on record)
 * The relation is checked again when the teacher signs; if it no longer holds, signing is refused.
 * Only the tagged teacher sees the request (other teachers get "not found"); staff still see it.
 * The teacher is shown the student's files and the form's answers, and signs only that version: when either
 * changed since the screen was loaded, signing is refused. The answer is sealed with the fingerprints of both
 * (server/lib/signing.js) and never removed. The change history records that a note was written, not the note.
 * Needs db.setRequestSigners, db.listRequestsForSigner and db.listUsers (server/db/CONTRACT.md).
 */

const { HttpError, str } = require('../lib/http');
const { withFiles } = require('./requests');
const { newSigner, latestPerTeacher, MAX_SIGNERS, MAX_ENTRIES } = require('../lib/signing');
const { searchTeachers, listTeachers } = require('../lib/teaching');
const { createRateLimiter } = require('../lib/rate-limit');
const tt = require('../lib/timetable');
const { negotiate } = require('../lib/languages');
const { createProof } = require('../lib/proof');
const approvals = require('../lib/approvals');
const { facultyNames } = require('../lib/org');

const RELATIONS = new Set(['advisor', 'course', 'staff']);
const CLOSED = new Set(['approved', 'cancelled', 'rejected']); // nothing more can be signed
const ASKED_AGAIN_MINUTES = 30; // a teacher removed before answering and asked again gets no second email before this

function register(route, ctx) {
  const { db, settings, access, mail } = ctx;
  const flow = approvals.attach(ctx).requests;
  const proof = createProof({ db, auth: ctx.auth, mail, audit: (u, req, entry) => settings.audit({ ...entry, by: u.id, byName: u.name }) });
  const supported = () => ['setRequestSigners', 'listRequestsForSigner', 'listUsers'].every((m) => typeof db[m] === 'function');
  const need = () => {
    if (!supported()) throw new HttpError(404, 'not_available');
  };
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  // Request + teacher: emailed lately, so removing and adding the same teacher cannot send email after email.
  // Forgotten once the teacher answers: being asked again after an answer always sends the email.
  const emailed = createRateLimiter({ max: 1, windowMinutes: ASKED_AGAIN_MINUTES });

  async function findTeacher(id) {
    const teacher = id ? await db.findUserById(id) : null;
    if (!teacher || !access.can(teacher, 'sign.requests')) throw new HttpError(400, 'not_a_teacher');
    return teacher;
  }

  async function studentOf(request) {
    const student = await db.findUserById(request.userId);
    if (!student) throw new HttpError(404, 'not_found');
    return student;
  }

  async function save(request, next) {
    try {
      // Only while the status is still the one checked (an approval or a cancel at the same moment wins).
      return await db.setRequestSigners(request.id, next, request.signers || [], request.status);
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, 'try_again'); // someone else changed it at the same moment
      throw err;
    }
  }

  /** Who this student can ask, from the timetable: advisor and the teachers of their sections. */
  async function optionsFor(student, lang) {
    const rel = await tt.relationsOf(db, settings, student, lang);
    const ids = new Set([rel.advisorId, ...rel.sections.flatMap((s) => s.teacherIds)].filter(Boolean));
    const people = new Map();
    for (const id of ids) {
      const t = await db.findUserById(id);
      if (t && access.can(t, 'sign.requests') && t.id !== student.id) {
        people.set(id, { id, name: t.name, faculty: t.faculty || '', facultyName: facultyNames(t, access.tree()), department: (t.teaching || {}).department || '' });
      }
    }
    return {
      term: rel.term,
      advisor: rel.advisorId && people.has(rel.advisorId) ? people.get(rel.advisorId) : null,
      courses: rel.sections.map((s) => ({
        sectionId: s.id, code: s.courseCode, name: s.courseName, section: s.section, schedule: s.schedule,
        teachers: s.teacherIds.filter((id) => people.has(id)).map((id) => people.get(id)),
      })),
    };
  }

  async function addSigner(request, user, role, body) {
    if (CLOSED.has(request.status)) throw new HttpError(409, 'request_closed');
    const teacher = await findTeacher(str(body.userId, 64));
    if (teacher.id === request.userId) throw new HttpError(400, 'signer_is_owner');
    if (role === 'staff' && teacher.id === user.id) throw new HttpError(403, 'not_allowed');
    const relation = RELATIONS.has(body.relation) ? body.relation : '';
    if (!relation) throw new HttpError(400, 'not_related');

    let extra;
    if (relation === 'staff') {
      // Staff may ask a teacher outside the timetable, but must say why.
      if (role !== 'staff') throw new HttpError(403, 'staff_only');
      const reason = str(body.reason, 300);
      if (reason.length < 5) {
        const err = new HttpError(400, 'invalid_fields');
        err.fields = { reason: 'required' };
        throw err;
      }
      extra = { relation, reason };
    } else {
      const rel = await tt.relationsOf(db, settings, await studentOf(request));
      const held = tt.relationHolds(rel, teacher.id, { relation, sectionId: str(body.sectionId, 80) });
      if (!held.ok) throw new HttpError(400, 'not_related');
      extra = { relation, ...(held.course ? { course: held.course } : {}) };
    }

    const list = request.signers || [];
    if (list.some((s) => s.userId === teacher.id && s.status === 'waiting')) throw new HttpError(409, 'already_tagged');
    const teachers = new Set(list.map((s) => s.userId));
    if ((!teachers.has(teacher.id) && teachers.size >= MAX_SIGNERS) || list.length >= MAX_ENTRIES) throw new HttpError(409, 'too_many_signers');
    const updated = await save(request, [...list, { ...newSigner(teacher, user, role), ...extra }]);
    const why = extra.course ? ` (${extra.course.code} ${extra.course.section})` : extra.relation === 'advisor' ? ' (advisor)' : ` (staff: ${extra.reason})`;
    log(user, { action: 'signer_added', name: `${request.reference}: ${teacher.name}${why}` });
    if (mail && !emailed.take(`${request.id}:${teacher.id}`)) mail.askedToSign(teacher, updated || request, user);
    await flow.quietly(request.id, user);
    return updated;
  }

  async function removeSigner(request, user, signerId, { onlyOwnTags }) {
    const list = request.signers || [];
    const s = list.find((x) => x.id === signerId);
    if (!s) throw new HttpError(404, 'not_found');
    if (s.status !== 'waiting') throw new HttpError(409, 'already_answered'); // answers stay on record
    if (onlyOwnTags && s.addedBy !== user.id) throw new HttpError(403, 'not_your_tag');
    const updated = await save(request, list.filter((x) => x.id !== signerId));
    log(user, { action: 'signer_removed', name: `${request.reference}: ${s.name}` });
    await flow.quietly(request.id, user);
    return updated;
  }

  const view = async (r) => (await withFiles(db, [r]))[0];

  // ---------- Who can be asked ----------

  // A student: their advisor and the teachers of their sections this term.
  const localized = (req, user, list) => tt.localizeSigners(db, list, negotiate(req, settings, user), settings, access.tree());

  route('GET', '/api/me/signer-options', async ({ req, user }) => {
    need();
    access.require(user, 'requests.own');
    return optionsFor(user, negotiate(req, settings, user));
  }, { feature: 'signatures' });

  // Staff: the same for the request's student.
  route('GET', '/api/staff/requests/:id/signer-options', async ({ req, user, params }) => {
    need();
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    return optionsFor(await studentOf(r), negotiate(req, settings, user));
  }, { feature: 'signatures' });

  // Staff only: find any teacher (to ask with a reason). Searches name, faculty, department and
  // the courses they teach this term; teachers of the given faculty come first.
  route('GET', '/api/teachers', async ({ user, query }) => {
    need();
    access.require(user, 'staff.requests');
    const all = (await listTeachers(db, access, { active: true })).filter((t) => t.id !== user.id);
    const coursesOf = new Map();
    if (typeof db.getTimetable === 'function') {
      const term = await tt.currentTerm(db, settings);
      if (term) {
        const { courses, sections } = await db.getTimetable(term);
        const name = new Map(courses.map((c) => [c.code, c.name]));
        for (const s of sections) {
          for (const id of s.teacherIds) {
            const list = coursesOf.get(id) || [];
            if (!list.some((c) => c.code === s.courseCode)) list.push({ code: s.courseCode, name: name.get(s.courseCode) || '' });
            coursesOf.set(id, list);
          }
        }
      }
    }
    return { teachers: searchTeachers(all, { q: str(query.get('q'), 60), faculty: str(query.get('faculty'), 120), coursesOf, tree: access.tree() }) };
  }, { feature: 'signatures' });

  // ---------- Students: on their own open requests ----------

  const ownOpen = async (user, id) => {
    access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, id);
    if (!r) throw new HttpError(404, 'not_found');
    if (!['submitted', 'attention'].includes(r.status)) throw new HttpError(409, 'request_locked');
    return r;
  };

  route('POST', '/api/requests/:id/signers', async ({ user, params, body }) => {
    need();
    const r = await ownOpen(user, params.id);
    return { request: await view(await addSigner(r, user, 'student', body)) };
  }, { feature: 'signatures' });

  route('POST', '/api/requests/:id/signers/:signerId/delete', async ({ user, params }) => {
    need();
    const r = await ownOpen(user, params.id);
    return { request: await view(await removeSigner(r, user, params.signerId, { onlyOwnTags: true })) };
  }, { feature: 'signatures' });

  // ---------- Staff: on requests of their faculties (never their own) ----------

  route('POST', '/api/staff/requests/:id/signers', async ({ user, params, body }) => {
    need();
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    return { request: { ...(await view(await addSigner(r, user, 'staff', body))), own: false } };
  }, { feature: 'signatures' });

  route('POST', '/api/staff/requests/:id/signers/:signerId/delete', async ({ user, params }) => {
    need();
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    return { request: { ...(await view(await removeSigner(r, user, params.signerId, { onlyOwnTags: false }))), own: false } };
  }, { feature: 'signatures' });

  // ---------- Teachers: only requests they are tagged on ----------

  /** The teacher's view: their latest entry, the student, only the student's files, and the form's answers. */
  async function teacherView(user, list) {
    const out = await withFiles(db, list);
    return out.map((r) => {
      const mine = latestPerTeacher(r.signers.map((s) => ({ ...s }))).find((s) => s.userId === user.id) || null;
      return {
        id: r.id,
        reference: r.reference,
        status: r.status,
        item: r.item,
        student: r.student,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        files: r.files.filter((f) => f.kind === 'student'),
        form: r.form,
        hasContact: r.hasContact,
        version: r.version,
        signers: r.signers,
        mine,
      };
    });
  }

  const mustSign = (user) => {
    need();
    access.require(user, 'sign.requests');
  };

  route('GET', '/api/teacher/requests', async ({ req, user, query }) => {
    mustSign(user);
    const state = str(query.get('state'), 10);
    const all = await localized(req, user, await teacherView(user, await db.listRequestsForSigner(user.id)));
    // A request that was cancelled no longer waits for anyone.
    const waiting = (r) => Boolean(r.mine && r.mine.status === 'waiting' && !CLOSED.has(r.status));
    const counts = { waiting: 0, done: 0 };
    for (const r of all) counts[waiting(r) ? 'waiting' : 'done'] += 1;
    const list = all.filter((r) => (state === 'done' ? r.mine && !waiting(r) : state === 'all' ? true : waiting(r)));
    return { requests: list, counts };
  }, { feature: 'signatures' });

  route('GET', '/api/teacher/requests/:id', async ({ req, user, params }) => {
    mustSign(user);
    const r = await db.getRequestById(params.id);
    if (!access.isSignerOf(user, r)) throw new HttpError(404, 'not_found'); // other teachers: as if it did not exist
    return { request: (await localized(req, user, await teacherView(user, [r])))[0] };
  }, { feature: 'signatures' });

  route('POST', '/api/teacher/requests/:id/sign', async ({ req, user, params, body }) => {
    mustSign(user);
    const r = await db.getRequestById(params.id);
    if (!access.isSignerOf(user, r)) throw new HttpError(404, 'not_found');
    if (CLOSED.has(r.status)) throw new HttpError(409, 'request_closed');
    const decision = body.decision === 'signed' || body.decision === 'declined' ? body.decision : '';
    const note = str(body.note, 500);
    if (!decision) throw new HttpError(400, 'invalid_fields');
    if (decision === 'declined' && !note) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { note: 'required' };
      throw err;
    }
    const mine = latestPerTeacher(r.signers || []).find((s) => s.userId === user.id);
    if (!mine || mine.status !== 'waiting') throw new HttpError(409, 'nothing_to_sign');
    const updated = await flow.sign(r, user, { decision, note, version: str(body.version, 100), prove: () => proof.prove(req, user, body) });
    emailed.reset(`${r.id}:${user.id}`);
    return { request: (await teacherView(user, [updated]))[0] };
  }, { feature: 'signatures' });
}

module.exports = { register };
