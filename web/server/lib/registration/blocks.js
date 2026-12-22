'use strict';

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
const HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%#]{0,200}$/;
const BLOCKS = new Map();
const LINKS = new Map();
const STANDING = new Map();

function featureOn(features, key) {
  return !key || !features || typeof features.on !== 'function' || features.on(key) !== false;
}

function useBlock({ key, feature = null, blocked } = {}) {
  if (!KEY.test(String(key || '')) || typeof blocked !== 'function') throw new Error(`registration block ${key}: key and blocked() needed`);
  BLOCKS.set(key, { key, feature, blocked });
}

function useLink({ key, feature = null, link } = {}) {
  if (!KEY.test(String(key || '')) || typeof link !== 'function') throw new Error(`registration link ${key}: key and link() needed`);
  LINKS.set(key, { key, feature, link });
}

function useStanding({ key, feature = null, standing } = {}) {
  if (!KEY.test(String(key || '')) || typeof standing !== 'function') throw new Error(`registration standing ${key}: key and standing() needed`);
  STANDING.set(key, { key, feature, standing });
}

const dropBlock = (key) => BLOCKS.delete(key);
const dropLink = (key) => LINKS.delete(key);
const dropStanding = (key) => STANDING.delete(key);

const cleanLabel = (l) => (l && typeof l === 'object' && typeof l.en === 'string' && l.en ? { en: l.en.slice(0, 120), th: String(l.th || l.en).slice(0, 120) } : null);

function cleanLink(link) {
  if (!link || typeof link !== 'object' || typeof link.href !== 'string' || !HREF.test(link.href)) return null;
  const label = cleanLabel(link.label);
  return label ? { href: link.href, label } : null;
}

async function blocksFor({ db, features = null, log = console }, { studentId, termId }) {
  const out = [];
  for (const b of BLOCKS.values()) {
    if (!featureOn(features, b.feature)) continue;
    let answer;
    try {
      answer = await b.blocked({ db, studentId, termId });
    } catch (err) {
      log.warn(`[registration] block ${b.key} failed (${err && (err.code || err.message)})`);
      out.push({ key: b.key, code: 'check_failed', link: null });
      continue;
    }
    if (answer === null || answer === undefined || answer === false) continue;
    if (typeof answer !== 'object' || typeof answer.code !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(answer.code)) {
      log.warn(`[registration] block ${b.key} gave a bad answer`);
      out.push({ key: b.key, code: 'check_failed', link: null });
      continue;
    }
    out.push({ key: b.key, code: answer.code, link: cleanLink(answer.link) });
  }
  return out;
}

async function linkFor({ db, features = null, log = console }, { studentId, termId }) {
  for (const l of LINKS.values()) {
    if (!featureOn(features, l.feature)) continue;
    try {
      const got = cleanLink(await l.link({ db, studentId, termId }));
      if (got) return got;
    } catch (err) {
      log.warn(`[registration] link ${l.key} failed (${err && (err.code || err.message)})`);
    }
  }
  return null;
}

async function standingFor({ db, features = null, log = console }, { studentId, termId }) {
  for (const s of STANDING.values()) {
    if (!featureOn(features, s.feature)) continue;
    try {
      const got = await s.standing({ db, studentId, termId });
      if (typeof got === 'string') return got;
    } catch (err) {
      log.warn(`[registration] standing ${s.key} failed (${err && (err.code || err.message)})`);
    }
  }
  return null;
}

module.exports = { useBlock, useLink, useStanding, dropBlock, dropLink, dropStanding, blocksFor, linkFor, standingFor };
