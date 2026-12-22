'use strict';

const crypto = require('node:crypto');

const KEY_NAME = 'SCX_SIGNING_KEY';

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v === undefined ? null : v;
}

const sha256 = (value) => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

function sheetDigest({ section, credits, sheet, scale, rows }) {
  return sha256({
    sectionId: section.id,
    termId: section.termId,
    courseCode: section.courseCode,
    credits,
    mode: sheet.mode,
    components: sheet.components,
    cutoffs: sheet.cutoffs,
    scale,
    rows: [...rows].sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
      .map((r) => [r.userId, r.scores || {}, r.total === undefined ? null : r.total, r.letter || null, r.override === true, r.reason || '']),
  });
}

function sealOf(key, { sectionId, round, digest, step, by, at }) {
  if (!key) return '';
  return crypto.createHmac('sha256', key).update(`${sectionId}|${round}|${digest}|${step}|${by}|${at}`).digest('hex');
}

function sealOk(key, sig, { sectionId, round }) {
  if (!key || !sig || typeof sig.seal !== 'string' || !/^[0-9a-f]{64}$/.test(sig.seal)) return false;
  const want = Buffer.from(sealOf(key, { sectionId, round, digest: sig.digest, step: sig.step, by: sig.by, at: sig.at }), 'hex');
  const got = Buffer.from(sig.seal, 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const signingKey = (settings) => (settings && typeof settings.secret === 'function' ? String(settings.secret(KEY_NAME) || '') : '');

module.exports = { canonical, sha256, sheetDigest, sealOf, sealOk, signingKey };
