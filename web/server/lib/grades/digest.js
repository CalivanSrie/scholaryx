'use strict';

const crypto = require('node:crypto');
const { makeMac, macFits, isLabelledMac } = require('../crypto-suites');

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

const macOf = (key, text) => makeMac(key, text, { plainKey: key, encoding: 'hex' });
const macOk = (key, text, stored) => macFits(key, text, stored, { plainKey: key, encoding: 'hex' });
const sealText = ({ sectionId, round, digest, step, by, at }) => `${sectionId}|${round}|${digest}|${step}|${by}|${at}`;
const sealOf = (key, about) => (key ? macOf(key, sealText(about)) : '');

const HEX_SEAL = /^[0-9a-f]{64}$/;
const isSeal = (v) => typeof v === 'string' && (HEX_SEAL.test(v) || isLabelledMac(v));
const carriedText = (sig, { sectionId, round }, at) => JSON.stringify(['carried', sectionId, round, sig.digest, sig.step, sig.by, sig.at, sig.seal, at]);

function carriedOk(key, sig, where) {
  const c = sig && sig.carried;
  return Boolean(key && c && typeof c === 'object') && isSeal(sig.seal) && isSeal(c.seal) && macOk(key, carriedText(sig, where, c.at), c.seal);
}

function sealOk(key, sig, { sectionId, round }) {
  if (!key || !sig || !isSeal(sig.seal)) return false;
  return macOk(key, sealText({ sectionId, round, digest: sig.digest, step: sig.step, by: sig.by, at: sig.at }), sig.seal) || carriedOk(key, sig, { sectionId, round });
}

function carry(sig, where, { now, old, at }) {
  if (!sig || !sig.seal) return { state: 'none' };
  if (sealOk(now, sig, where)) return { state: 'current' };
  if (!sealOk(old, sig, where)) return { state: 'invalid' };
  return { state: 'carried', signature: { ...sig, carried: { at, seal: macOf(now, carriedText(sig, where, at)) } } };
}

const signingKey = (settings) => (settings && typeof settings.secret === 'function' ? String(settings.secret(KEY_NAME) || '') : '');

module.exports = { canonical, sha256, sheetDigest, sealOf, sealOk, carriedOk, carry, signingKey };
