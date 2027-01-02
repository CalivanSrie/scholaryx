'use strict';

const { HttpError, str } = require('../lib/http');
const { publicFile } = require('./files');
const { studentsOnly } = require('./documents');
const { describe, contentVersion, askAgainWhereChanged } = require('../lib/signing');
const { checkAnswers, latestAnswers } = require('../lib/form-fields');
const { checkContact, sealContact } = require('../lib/request-contact');
const approvals = require('../lib/approvals');
const { localizeSigners } = require('../lib/timetable');
const { negotiate } = require('../lib/languages');

const STATUSES = new Set(['submitted', 'processing', 'approved', 'attention', 'cancelled', 'rejected']);
// A student may cancel while staff have not started, or while the request waits for the student.
const CANCELLABLE = new Set(['submitted', 'attention']);
const MESSAGE_MAX = 2000;
const MESSAGES_PER_REQUEST = 200;

/** History as shown on screens: form answers are summarised in `form`, so they are not repeated here. */
const nextStep = (list, i) => list.slice(i + 1).find((e) => e && !e.type && e.status);
const realSteps = (history, { staff = false } = {}) => (history || []).filter((e, i, list) => {
  const next = e && e.lock === true ? nextStep(list, i) : null;
  return !next || (staff && next.by === e.by);
});

function publicHistory(history, options) {
  return realSteps(history, options).map((e) => (e && e.type === 'form' ? { type: 'form', status: e.status, at: e.at } : e));
}

/** The person who handles the request now (the latest "assign" entry), or null. */
function assigneeOf(history) {
  const list = history || [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].type === 'assign') return list[i].to ? { id: list[i].to, name: list[i].toName || '' } : null;
  }
  return null;
}

function publicRequest(r, files = [], { staff = false } = {}) {
  const own = files.filter((f) => f.requestId === r.id);
  const form = latestAnswers(r.history);
  const kept = r.status === 'cancelled' ? own.filter((f) => f.kind !== 'student') : own;
  return {
    id: r.id,
    reference: r.reference,
    status: r.status,
    note: r.note || '',
    history: publicHistory(r.history, { staff }),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    item: r.item,
    files: kept.map(publicFile),
    // Teachers asked to sign, with whether each answer still holds (seal intact, files and answers unchanged).
    signers: describe(r.id, r.signers, own, form, { staff }),
    version: contentVersion(own, form),
    // The answers of an online form, with the questions as they were asked.
    form: form ? { fields: form.fields || [], answers: form.answers || {}, at: form.at } : null,
    assignee: assigneeOf(r.history),
    hasContact: Boolean(r.contact),
    ...(r.student !== undefined ? { student: studentShown(r.student) } : {}),
  };
}

const studentShown = (s) => (s ? { id: s.id, name: s.name, studentId: s.studentId, faculty: s.faculty || '', orgUnitId: s.orgUnitId || null } : null);

/** Adds each request's files in one database call. */
async function withFiles(db, list, options = {}) {
  const files = list.length ? await db.listFiles(list.map((r) => r.id)) : [];
  return list.map((r) => publicRequest(r, files, options));
}

/** A message on a request: from the student or from staff. Kept in the history; the status stays. */
function messageEntry(r, user, from, text) {
  return { type: 'message', status: r.status, at: new Date().toISOString(), by: user.id, byName: user.name, from, text };
}

/**
 * Saves a change to a request only if its status is still the one it was read with (`change.from`), so two
 * people acting at the same moment cannot undo each other (a cancelled request sent again, an approval put
 * back). `changed` is the error to answer when the status moved on meanwhile. With `change.signers`, also only
 * if no teacher was asked or answered since (an approval never skips a teacher tagged at the same moment).
 */
async function changeRequest(db, id, change, changed) {
  try {
    return await db.updateRequest(id, change);
  } catch (err) {
    if (err.code === 'SCX_CONFLICT') {
      throw new HttpError(409, err.field === 'status' ? changed : err.field === 'signers' ? 'try_again' : 'already_requested');
    }
    throw err;
  }
}

function threadRoom(r) {
  if ((r.history || []).filter((e) => e && e.type === 'message').length >= MESSAGES_PER_REQUEST) throw new HttpError(409, 'thread_full');
}

function messageText(body) {
  const text = str(body.text, MESSAGE_MAX);
  if (!text) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = { text: 'required' };
    throw err;
  }
  return text;
}

function register(route, ctx) {
  const { db, uploads, mail } = ctx;
  const flow = approvals.attach(ctx).requests;
  async function askAgain(id, user) {
    if (typeof db.setRequestSigners !== 'function') return;
    for (let i = 0; i < 2; i++) {
      const r = await db.getRequestById(id);
      if (!r) return;
      const { next, asked } = askAgainWhereChanged(r.signers, await db.listFiles([id]), latestAnswers(r.history), user, 'student');
      if (!asked.length) return;
      let updated;
      try {
        updated = await db.setRequestSigners(id, next, r.signers || [], r.status);
      } catch (err) {
        if (err.code === 'SCX_CONFLICT') continue;
        throw err;
      }
      if (!mail) return;
      for (const s of asked) {
        const teacher = await db.findUserById(s.userId);
        if (teacher && teacher.active !== false) mail.askedToSign(teacher, updated || r, user);
      }
      return;
    }
  }

  const shown = async (req, user, list) => localizeSigners(db, await withFiles(db, list), negotiate(req, ctx.settings, user), ctx.settings, ctx.access.tree());

  route('GET', '/api/requests', async ({ req, user, query }) => {
    ctx.access.require(user, 'requests.own');
    const status = str(query.get('status'), 20);
    const list = await db.listRequests(user.id, {
      q: str(query.get('q'), 100),
      status: STATUSES.has(status) ? status : '',
    });
    return { requests: await shown(req, user, list) };
  }, { feature: 'requests' });

  route('GET', '/api/requests/:id', async ({ req, user, params }) => {
    ctx.access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, params.id);
    if (!r) throw new HttpError(404, 'not_found');
    return { request: (await shown(req, user, [r]))[0] };
  }, { feature: 'requests' });

  route('POST', '/api/requests', async ({ user, body, res }) => {
    ctx.access.require(user, 'requests.own');
    const itemId = str(body.itemId, 64);
    const item = itemId ? await db.getItem(itemId) : null;
    if (!item) throw new HttpError(400, 'unknown_item');
    if (studentsOnly(item) && !ctx.access.is.student(user)) throw new HttpError(403, 'students_only');
    const contact = checkContact(body.contact);
    // An online form: the answers are checked before anything is created.
    const fields = Array.isArray(item.fields) && item.fields.length ? item.fields : null;
    const checked = fields ? checkAnswers(fields, body.answers) : null;
    let created;
    try {
      created = await db.createRequest({ userId: user.id, itemId: item.id, contact: sealContact(contact) });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, 'already_requested');
      throw err;
    }
    if (checked) {
      created = await changeRequest(db, created.id, {
        status: created.status,
        from: created.status,
        entry: { type: 'form', status: created.status, at: new Date().toISOString(), by: user.id, fields, answers: checked.answers },
      }, 'try_again');
    }
    await db.incrementItemUse(item.id);
    await flow.quietly(created.id, user);
    res.statusCode = 201;
    return { request: publicRequest(created) };
  }, { feature: 'requests' });

  // After staff send a request back, the student fixes it and sends it again (with new answers if it is an online form).
  route('POST', '/api/requests/:id/resubmit', async ({ user, params, body }) => {
    ctx.access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, params.id);
    if (!r) throw new HttpError(404, 'not_found');
    if (r.status !== 'attention') throw new HttpError(409, 'not_waiting_for_you');
    const message = str(body.message, 1000);
    const asked = latestAnswers(r.history);
    const checked = body.answers !== undefined && asked ? checkAnswers(asked.fields, body.answers) : null;
    // Both steps need the request to still wait for the student: a second click, or a cancel at the same
    // moment, gets "not waiting" instead of sending a cancelled request again.
    if (checked) {
      await changeRequest(db, r.id, {
        status: 'attention',
        from: 'attention',
        entry: { type: 'form', status: 'attention', at: new Date().toISOString(), by: user.id, fields: asked.fields, answers: checked.answers },
      }, 'not_waiting_for_you');
    }
    const updated = await changeRequest(db, r.id, {
      status: 'submitted',
      from: 'attention',
      note: '',
      entry: { status: 'submitted', at: new Date().toISOString(), resubmitted: true, ...(message ? { note: message } : {}) },
    }, 'not_waiting_for_you');
    await askAgain(r.id, user);
    await flow.quietly(r.id, user);
    return { request: (await withFiles(db, [(await db.getRequest(user.id, r.id)) || updated]))[0] };
  }, { feature: 'requests' });

  // The student no longer needs it. Only before staff start, or while it waits for the student.
  route('POST', '/api/requests/:id/cancel', async ({ user, params, body }) => {
    ctx.access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, params.id);
    if (!r) throw new HttpError(404, 'not_found');
    if (!CANCELLABLE.has(r.status)) throw new HttpError(409, 'not_cancellable');
    const reason = str(body.reason, 500);
    const updated = await changeRequest(db, r.id, {
      status: 'cancelled',
      from: r.status,
      note: '',
      entry: { status: 'cancelled', at: new Date().toISOString(), by: user.id, byName: user.name, ...(reason ? { note: reason } : {}) },
    }, 'not_cancellable');
    for (const f of await db.listFiles([r.id])) {
      if (f.kind === 'student' && uploads) await uploads.remove(f.storeId).catch(() => {});
    }
    await flow.quietly(r.id, user);
    return { request: (await withFiles(db, [updated]))[0] };
  }, { feature: 'requests' });

  // A question or an answer for the staff who handle it.
  route('POST', '/api/requests/:id/messages', async ({ user, params, body }) => {
    ctx.access.require(user, 'requests.own');
    const r = await db.getRequest(user.id, params.id);
    if (!r) throw new HttpError(404, 'not_found');
    if (r.status === 'cancelled') throw new HttpError(409, 'request_closed');
    const text = messageText(body);
    threadRoom(r);
    // The status stays as it is; if it changed meanwhile, the old one is not written back.
    const updated = await changeRequest(db, r.id, { status: r.status, from: r.status, entry: messageEntry(r, user, 'student', text) }, 'try_again');
    return { request: (await withFiles(db, [updated]))[0] };
  }, { feature: 'requests' });
}

module.exports = { register, realSteps, publicRequest, withFiles, messageEntry, messageText, threadRoom, changeRequest, assigneeOf, STATUSES };
