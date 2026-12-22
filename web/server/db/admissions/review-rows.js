'use strict';

const R = require('./rows');

const OUTCOMES = ['passed', 'waitlist', 'failed'];
const RANKING_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'published'];
const SEAT_HOLDERS = ['passed', 'confirmed', 'enrolled'];
const ITEM_KEY = /^[A-Za-z0-9_-]{1,40}$/;

const text = (v, max) => (v === undefined || v === null ? '' : String(v).slice(0, max));
const textOrNull = (v, max) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function items(v) {
  const out = {};
  const given = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  for (const [k, n] of Object.entries(given).slice(0, 50)) {
    if (!ITEM_KEY.test(k) || finite(n) === null) throw new TypeError('admissions: bad score item');
    out[k] = n;
  }
  return out;
}

function score(s) {
  const applicationId = text(s && s.applicationId, 80);
  const reviewerId = text(s && s.reviewerId, 80);
  if (!applicationId || !reviewerId) throw new TypeError('admissions: applicationId and reviewerId are needed');
  const total = finite(s.total);
  if (total === null) throw new TypeError('admissions: bad total');
  return { applicationId, reviewerId, items: items(s.items), total, noteSealed: text(s.noteSealed, 40000), at: R.iso(s.at) || new Date().toISOString() };
}

function result(roundId, r) {
  const applicationId = text(r && r.applicationId, 80);
  if (!applicationId) throw new TypeError('admissions: applicationId missing');
  if (!OUTCOMES.includes(r.outcome)) throw new TypeError('admissions: bad outcome');
  const rank = r.rank === null || r.rank === undefined ? null : Number(r.rank);
  if (rank !== null && !Number.isSafeInteger(rank)) throw new TypeError('admissions: bad rank');
  return {
    applicationId, roundId: String(roundId), programmeId: textOrNull(r.programmeId, 80), rank, outcome: r.outcome, total: finite(r.total),
    publishedAt: null, confirmBy: null, offerKey: null, offeredAt: null, caseId: textOrNull(r.caseId, 80),
  };
}

function ranking(r, cur = null) {
  const pick = (k) => (r[k] === undefined && cur ? cur[k] : r[k]);
  const roundId = cur ? cur.roundId : text(r.roundId, 80);
  if (!roundId) throw new TypeError('admissions: roundId missing');
  const status = pick('status') || 'pending';
  if (!RANKING_STATUSES.includes(status)) throw new TypeError('admissions: bad ranking status');
  const counts = pick('counts') && typeof pick('counts') === 'object' ? pick('counts') : {};
  return {
    roundId, caseId: textOrNull(pick('caseId'), 80), status, digest: text(pick('digest'), 128),
    counts: { passed: Number(counts.passed) || 0, waitlist: Number(counts.waitlist) || 0, failed: Number(counts.failed) || 0 },
    createdBy: cur ? cur.createdBy : textOrNull(r.createdBy, 80), createdAt: cur ? cur.createdAt : R.iso(r.createdAt) || new Date().toISOString(),
  };
}

const offerKey = (programmeId, n) => `wl|${programmeId}|${n}`;

module.exports = { OUTCOMES, RANKING_STATUSES, SEAT_HOLDERS, ITEM_KEY, score, result, ranking, offerKey };
