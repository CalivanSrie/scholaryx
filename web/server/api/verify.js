'use strict';

/**
 * Checking a document the university issued (public, no sign-in): whoever holds a transcript or
 * certificate (an employer, a scholarship office) opens /verify?code=… from the QR code on the student's
 * copy. The code is the issued file's id (random, cannot be guessed). They see what the university issued
 * and its SHA-256 fingerprint, and may compare their PDF with it in their own browser (the file is not sent).
 * Only enough of the student's name and number is shown to match the paper in hand.
 */

const { HttpError, str } = require('../lib/http');
const docgen = require('../lib/docgen');
const { facultyNames } = require('../lib/org');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');

const CODE = /^[0-9a-f-]{16,64}$/i;
const PER_MINUTE = 30;
const PER_DAY = 500;

/** "จิรายุ ใจดี" → "จิรายุ ใ***"; keeps the first name, hides the rest of the family name. */
function maskName(name) {
  const parts = String(name || '').trim().split(/\s+/);
  if (!parts[0]) return '';
  return parts.length > 1 ? `${parts[0]} ${[...parts[parts.length - 1]][0]}***` : parts[0];
}

/** "64000001" → "6400****" */
function maskNumber(id) {
  const s = String(id || '');
  return s.length > 4 ? `${s.slice(0, Math.ceil(s.length / 2))}${'*'.repeat(Math.floor(s.length / 2))}` : '****';
}

/** The time of the latest approval in the history (requests from older data may have none: their last change). */
function approvedAt(request) {
  const step = [...(request.history || [])].reverse().find((e) => e && !e.type && e.status === 'approved');
  return (step && step.at) || request.updatedAt;
}

const DEMO = { valid: false, status: 'demo', demo: true };

async function issuedDocument(db, docCode, demo) {
  const record = typeof db.getIssuedDocumentByCode === 'function' ? await db.getIssuedDocumentByCode(docCode) : null;
  if (!record) throw new HttpError(404, 'not_found');
  const engine = docgen.engine();
  const snapshot = engine.openSnapshot(record) || {};
  const subject = snapshot.subject || {};
  return {
    valid: !record.revokedAt,
    kind: 'template',
    status: record.revokedAt ? 'revoked' : 'valid',
    revokedAt: record.revokedAt || null,
    document: record.title,
    reference: record.code,
    issuedAt: record.issuedAt,
    fingerprint: record.fingerprint,
    student: { name: maskName(subject.name), number: maskNumber(subject.studentId), faculty: '' },
    ...(demo || snapshot.demo === true ? DEMO : {}),
  };
}

async function answerFor(db, given, demo, tree = null) {
  const code = str(given, 64);
  const docCode = docgen.normalizeCode(code);
  if (docCode) return issuedDocument(db, docCode, demo);
  if (!CODE.test(code)) throw new HttpError(404, 'not_found');
  const file = await db.getFile(code);
  if (!file || file.kind !== 'issued') throw new HttpError(404, 'not_found');
  const request = await db.getRequestById(file.requestId);
  // Valid only once the request was approved: a draft attached earlier is not an issued document.
  if (!request || request.status !== 'approved') throw new HttpError(404, 'not_found');
  const student = request.student || {};
  return {
    valid: true,
    document: request.item ? request.item.title : null,
    reference: request.reference,
    fileName: file.name,
    issuedAt: file.createdAt,
    // When staff approved it: updatedAt moves on with every later message, so it is read from the history.
    approvedAt: approvedAt(request),
    sha256: file.sha256 || null,
    size: file.size,
    student: { name: maskName(student.name), number: maskNumber(student.studentId), faculty: student.faculty || '', facultyName: facultyNames(student, tree) },
    ...(demo ? DEMO : {}),
  };
}

function register(route, { db, access = null, siteMode = 'real', config = null }) {
  const demo = siteMode === 'demo';
  const trustProxy = Boolean(((config && config.app && config.app.server) || {}).trustProxy);
  const limits = [createRateLimiter({ max: PER_MINUTE, windowMinutes: 1 }), createRateLimiter({ max: PER_DAY, windowMinutes: 1440 })];
  route('GET', '/api/verify/:code', async ({ req, params }) => {
    const ip = (req && clientIp(req, trustProxy)) || 'unknown';
    for (const limit of limits) {
      const wait = limit.take(ip);
      if (wait) throw new RateLimited('too_many_requests', wait);
    }
    return answerFor(db, params.code, demo, access ? access.tree() : null);
  }, { feature: 'verify', public: true });
}

module.exports = { register, answerFor, maskName, maskNumber, PER_MINUTE, PER_DAY };
