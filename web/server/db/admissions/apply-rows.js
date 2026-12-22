'use strict';

const crypto = require('node:crypto');
const R = require('./rows');

const METHODS = [
  'saveApplyCode', 'getApplyCode', 'spendApplyCodeTry', 'deleteApplyCode',
  'createApplySession', 'getApplySession', 'touchApplySession', 'deleteApplySession', 'deleteApplySessionsOf', 'purgeApplyAccess',
  'listApplicantFiles', 'listUnusedApplicationFiles', 'purgeIdleApplicants',
];
const SESSION_ID = /^[0-9a-f]{64}$/;
const MAX_LIST = 1000;

function code({ applicantId, codeHash, expiresAt, at } = {}) {
  const applicant = String(applicantId || '');
  const hash = String(codeHash || '');
  if (!R.IDS.applicant.test(applicant)) throw new TypeError('admissions: bad applicant id');
  if (!hash || hash.length > 128) throw new TypeError('admissions: code hash missing');
  const expires = R.iso(expiresAt);
  if (!expires) throw new TypeError('admissions: code expiry missing');
  return { id: `acd_${crypto.randomUUID()}`, applicantId: applicant, codeHash: hash, expiresAt: expires, tries: 0, createdAt: R.iso(at) || new Date().toISOString() };
}

function session({ id, applicantId, createdAt, expiresAt } = {}) {
  const sid = String(id || '');
  if (!SESSION_ID.test(sid)) throw new TypeError('admissions: bad session id');
  const applicant = String(applicantId || '');
  if (!R.IDS.applicant.test(applicant)) throw new TypeError('admissions: bad applicant id');
  const created = R.iso(createdAt) || new Date().toISOString();
  const expires = R.iso(expiresAt);
  if (!expires) throw new TypeError('admissions: session expiry missing');
  return { id: sid, applicantId: applicant, createdAt: created, lastSeenAt: created, expiresAt: expires };
}

const limitOf = (v, fallback = 200) => Math.max(1, Math.min(MAX_LIST, Math.floor(Number(v) || fallback)));

module.exports = { METHODS, SESSION_ID, MAX_LIST, code, session, limitOf };
