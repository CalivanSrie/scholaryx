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

const HEX_SEAL = /^[0-9a-f]{64}$/;
const isSeal = (v) => typeof v === 'string' && HEX_SEAL.test(v);
const sameSeal = (a, b) => crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const carriedSeal = (key, sig, { sectionId, round }, at) => crypto.createHmac('sha256', key)
  .update(JSON.stringify(['carried', sectionId, round, sig.digest, sig.step, sig.by, sig.at, sig.seal, at])).digest('hex');

function carriedOk(key, sig, where) {
  const c = sig && sig.carried;
  return Boolean(key && c && typeof c === 'object') && isSeal(sig.seal) && isSeal(c.seal) && sameSeal(carriedSeal(key, sig, where, c.at), c.seal);
}

function sealOk(key, sig, { sectionId, round }) {
  if (!key || !sig || !isSeal(sig.seal)) return false;
  const want = sealOf(key, { sectionId, round, digest: sig.digest, step: sig.step, by: sig.by, at: sig.at });
  return sameSeal(want, sig.seal) || carriedOk(key, sig, { sectionId, round });
}

function carry(sig, where, { now, old, at }) {
  if (!sig || !sig.seal) return { state: 'none' };
  if (sealOk(now, sig, where)) return { state: 'current' };
  if (!sealOk(old, sig, where)) return { state: 'invalid' };
  return { state: 'carried', signature: { ...sig, carried: { at, seal: carriedSeal(now, sig, where, at) } } };
}

const signingKey = (settings) => (settings && typeof settings.secret === 'function' ? String(settings.secret(KEY_NAME) || '') : '');

module.exports = { canonical, sha256, sheetDigest, sealOf, sealOk, carriedOk, carry, signingKey };
