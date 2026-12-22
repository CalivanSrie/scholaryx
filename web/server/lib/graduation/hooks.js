'use strict';

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
const HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%#]{0,200}$/;
const LINKS_MAX = 3;
const MINUTES_MAX = 60 * 1000000;
const HOURS = new Map();
const LINKS = new Map();

function featureOn(features, key) {
  return !key || !features || typeof features.on !== 'function' || features.on(key) !== false;
}

function useActivityHours({ key, feature = null, minutes } = {}) {
  if (!KEY.test(String(key || '')) || typeof minutes !== 'function') throw new Error(`graduation activity hours ${key}: key and minutes() needed`);
  HOURS.set(key, { key, feature, minutes });
}

function useGraduationLink({ key, feature = null, link } = {}) {
  if (!KEY.test(String(key || '')) || typeof link !== 'function') throw new Error(`graduation link ${key}: key and link() needed`);
  LINKS.set(key, { key, feature, link });
}

const dropActivityHours = (key) => HOURS.delete(key);
const dropGraduationLink = (key) => LINKS.delete(key);

const cleanLabel = (l) => (l && typeof l === 'object' && typeof l.en === 'string' && l.en ? { en: l.en.slice(0, 120), th: String(l.th || l.en).slice(0, 120) } : null);

function cleanLink(link) {
  if (!link || typeof link !== 'object' || typeof link.href !== 'string' || !HREF.test(link.href)) return null;
  const label = cleanLabel(link.label);
  return label ? { href: link.href, label } : null;
}

async function activitiesFor({ db, features = null, log = console }, { studentId, required }) {
  if (!Number.isInteger(required) || required <= 0) return null;
  const hook = [...HOURS.values()].find((h) => featureOn(features, h.feature));
  if (!hook) return null;
  try {
    const minutes = await hook.minutes({ db, studentId });
    if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > MINUTES_MAX) throw new Error('bad_minutes');
    return { required, done: Math.floor(minutes / 60), passed: minutes >= required * 60 };
  } catch (err) {
    log.warn(`[graduation] activity hours ${hook.key} failed (${err && (err.code || err.message)})`);
    return { required, done: 0, passed: false, code: 'check_failed' };
  }
}

async function linksFor({ db, features = null, log = console }, { studentId, application = null }) {
  const out = [];
  for (const l of LINKS.values()) {
    if (out.length >= LINKS_MAX) break;
    if (!featureOn(features, l.feature)) continue;
    try {
      const got = cleanLink(await l.link({ db, studentId, application }));
      if (got && !out.some((x) => x.href === got.href)) out.push(got);
    } catch (err) {
      log.warn(`[graduation] link ${l.key} failed (${err && (err.code || err.message)})`);
    }
  }
  return out;
}

module.exports = { useActivityHours, useGraduationLink, dropActivityHours, dropGraduationLink, activitiesFor, linksFor, cleanLink };
