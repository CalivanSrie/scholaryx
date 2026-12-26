'use strict';

/**
 * Teacher signatures on a request.
 *
 * A request carries `signers`: one entry each time a teacher is asked to sign.
 *   { id, userId, name, faculty, status: 'waiting'|'signed'|'declined',
 *     relation: 'advisor'|'course'|'staff', course: { term, sectionId, code, name, section }, reason,
 *     addedBy, addedByRole: 'student'|'staff', addedAt,
 *     at, note, files: [{ id, sha256 }], answers, seal }  ← filled in when the teacher answers
 *
 * When the teacher answers, the record lists the fingerprints of the student's files and of the online
 * form's answers (`answers`, '' when the request has no form) that the teacher was shown, and is sealed with
 * an HMAC (key SCX_SIGNING_KEY in the private secrets, made on first start).
 * Reading a request checks the seal again and whether the files or answers changed since the signature:
 *   sealOk = false     the record was edited after signing (or the key changed)
 *   filesChanged       files were added, removed or replaced after the teacher answered
 *   answersChanged     the form was answered again after the teacher answered
 * Answered records are never deleted. Asking the same teacher again adds a new entry.
 */

const crypto = require('node:crypto');

const KEY_NAME = 'SCX_SIGNING_KEY';
const MAX_SIGNERS = 5;
const MAX_ENTRIES = 20;
let keyOf = () => '';

/** Makes the signing key on first start and keeps it with the other private secrets. */
function initSigning(settings) {
  if (!settings.secret(KEY_NAME)) {
    try {
      settings.setSecret(KEY_NAME, crypto.randomBytes(32).toString('base64url'));
      console.log('[signing] created a new signing key in the private secrets');
    } catch (err) {
      console.warn(`[signing] could not create the signing key (${err.code || err.message}); set ${KEY_NAME} yourself`);
    }
  }
  keyOf = () => settings.secret(KEY_NAME);
}

/** The student's files as fingerprints, in a fixed order. */
const fileFingerprints = (files) => files
  .filter((f) => f.kind === 'student')
  .map((f) => ({ id: f.id, sha256: f.sha256 || null }))
  .sort((a, b) => a.id.localeCompare(b.id));

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

function answersFingerprint(form) {
  if (!form) return '';
  const body = JSON.stringify(canonical({ fields: form.fields || [], answers: form.answers || {} }));
  return crypto.hash('sha256', body);
}

function contentVersion(files, form) {
  const body = JSON.stringify([fileFingerprints(files), answersFingerprint(form)]);
  return crypto.hash('sha256', body, 'base64url');
}

function sealedText(requestId, s) {
  const parts = [requestId, s.id, s.userId, s.status, s.note || '', s.at, s.files || []];
  // Why the teacher was asked is sealed too (records made before relations existed have none).
  if (s.relation) parts.push(s.relation, (s.course && s.course.sectionId) || '', s.reason || '');
  if (s.answers !== undefined) parts.push('answers', s.answers);
  return JSON.stringify(parts);
}

const macOf = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
const sealOf = (requestId, s, key = keyOf()) => (key ? macOf(key, sealedText(requestId, s)) : '');
const carriedText = (requestId, s, at) => JSON.stringify(['carried', sealedText(requestId, s), String(s.seal), at]);

function sameText(a, b) {
  const expected = Buffer.from(a);
  const actual = Buffer.from(String(b));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function carriedOk(requestId, s, key = keyOf()) {
  const c = s.carried;
  return Boolean(key && s.seal && c && typeof c === 'object' && c.seal) && sameText(macOf(key, carriedText(requestId, s, c.at)), c.seal);
}

function sealOk(requestId, s, key = keyOf()) {
  if (!s.seal || !key) return false;
  return sameText(sealOf(requestId, s, key), s.seal) || carriedOk(requestId, s, key);
}

function carry(requestId, s, { now, old, at }) {
  if (!s || !s.seal) return { state: 'none' };
  if (sealOk(requestId, s, now)) return { state: 'current' };
  if (!sealOk(requestId, s, old)) return { state: 'invalid' };
  return { state: 'carried', signature: { ...s, carried: { at, seal: macOf(now, carriedText(requestId, s, at)) } } };
}

/** A new "please sign" entry. */
function newSigner(teacher, by, role) {
  return {
    id: crypto.randomUUID(),
    userId: teacher.id,
    name: teacher.name,
    faculty: teacher.faculty || '',
    status: 'waiting',
    addedBy: by.id,
    addedByName: by.name,
    addedByRole: role,
    addedAt: new Date().toISOString(),
  };
}

/** The teacher's answer, with the fingerprints of the files and the form's answers, sealed. */
function answer(requestId, signer, { decision, note, files, form = null }) {
  const done = {
    ...signer,
    status: decision,
    note: note || '',
    at: new Date().toISOString(),
    files: fileFingerprints(files),
    answers: answersFingerprint(form),
  };
  done.seal = sealOf(requestId, done);
  return done;
}

/** What the screens get: the record plus whether it still holds. */
function describe(requestId, signers, files, form = null, { staff = false } = {}) {
  const now = JSON.stringify(fileFingerprints(files));
  const answersNow = answersFingerprint(form);
  return (signers || []).map((s) => {
    const out = {
      id: s.id,
      userId: s.userId,
      name: s.name,
      faculty: s.faculty,
      status: s.status,
      addedBy: s.addedBy,
      addedByName: s.addedByName,
      addedByRole: s.addedByRole,
      addedAt: s.addedAt,
      relation: s.relation || null,
      course: s.course || null,
      reason: s.reason || '',
    };
    if (s.status !== 'waiting') {
      out.at = s.at;
      out.note = s.note || '';
      out.sealOk = sealOk(requestId, s);
      if (staff && carriedOk(requestId, s)) out.beforeKeyChange = true;
      out.filesChanged = JSON.stringify(s.files || []) !== now;
      out.answersChanged = (s.answers || '') !== answersNow;
    }
    return out;
  });
}

/** The latest entry for each teacher (earlier ones were answered and then asked again). */
function latestPerTeacher(signers) {
  const latest = new Map();
  for (const s of signers || []) latest.set(s.userId, s);
  return [...latest.values()];
}

function askAgainWhereChanged(signers, files, form, by, role) {
  const list = signers || [];
  const now = JSON.stringify(fileFingerprints(files));
  const answersNow = answersFingerprint(form);
  const asked = [];
  for (const s of latestPerTeacher(list)) {
    if (s.status !== 'signed') continue;
    if (JSON.stringify(s.files || []) === now && (s.answers || '') === answersNow) continue;
    if (list.length + asked.length >= MAX_ENTRIES) break;
    const why = s.relation ? { relation: s.relation, ...(s.course ? { course: s.course } : {}), ...(s.reason ? { reason: s.reason } : {}) } : {};
    asked.push({ ...newSigner({ id: s.userId, name: s.name, faculty: s.faculty }, by, role), ...why });
  }
  return { next: [...list, ...asked], asked };
}

/**
 * Why staff may not approve yet, or null. Every teacher asked must have signed (their latest entry),
 * the record must be intact, and the files and the form's answers must be the ones they signed.
 */
function approvalBlocker(requestId, signers, files, item = null, form = null) {
  const now = JSON.stringify(fileFingerprints(files));
  const answersNow = answersFingerprint(form);
  const latest = latestPerTeacher(signers);
  const problemOf = (s) => {
    if (s.status === 'waiting') return 'waiting_for_signature';
    if (s.status === 'declined') return 'signature_declined';
    if (!sealOk(requestId, s)) return 'signature_broken';
    if (JSON.stringify(s.files || []) !== now) return 'files_changed_after_signing';
    if ((s.answers || '') !== answersNow) return 'answers_changed_after_signing';
    return null;
  };
  // Signatures the document itself needs (set in the document list).
  const needs = (item && item.signing) || {};
  const missing = (relation) => !latest.some((s) => s.relation === relation)
    && !latestPerTeacher((signers || []).filter((s) => s.relation === relation)).some((s) => !problemOf(s));
  if (needs.advisor && missing('advisor')) return 'needs_advisor_signature';
  if (needs.course && missing('course')) return 'needs_course_signature';
  for (const s of latest) {
    const problem = problemOf(s);
    if (problem) return problem;
  }
  return null;
}

module.exports = {
  initSigning, carry, newSigner, answer, describe, approvalBlocker, latestPerTeacher, askAgainWhereChanged, contentVersion, answersFingerprint,
  MAX_SIGNERS, MAX_ENTRIES, KEY_NAME,
};
