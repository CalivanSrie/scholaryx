'use strict';

const KEY = /^[a-z][a-z0-9_.-]{0,39}$/;
const HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%]{0,200}$/;
const LOCKS = new Map();

function useLock({ key, feature = null, locked, link = null } = {}) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error(`grades lock: bad key "${key}"`);
  if (typeof locked !== 'function') throw new Error(`grades lock ${key}: locked must be a function`);
  const safeLink = link && typeof link.href === 'string' && HREF.test(link.href)
    ? { href: link.href, label: { en: String((link.label && link.label.en) || ''), th: String((link.label && link.label.th) || (link.label && link.label.en) || '') } }
    : null;
  LOCKS.set(key, { key, feature: typeof feature === 'string' && feature ? feature : null, locked, link: safeLink });
}

const dropLock = (key) => LOCKS.delete(key);

async function lockedSections({ db, features = null, log = console }, studentId, sectionIds) {
  const asked = [...new Set((sectionIds || []).filter((x) => typeof x === 'string' && x))];
  const out = new Set();
  let link = null;
  if (!asked.length) return { locked: out, link };
  for (const lock of LOCKS.values()) {
    if (lock.feature && features && typeof features.on === 'function' && !features.on(lock.feature)) continue;
    let got;
    try {
      got = await lock.locked({ db, studentId, sectionIds: [...asked] });
      if (!(got instanceof Set) || [...got].some((x) => typeof x !== 'string')) throw new Error('bad_answer');
    } catch (err) {
      log.warn(`[grades] lock ${lock.key} failed (${(err && (err.code || err.message)) || 'failed'}); every section asked is locked`);
      got = new Set(asked);
    }
    let any = false;
    for (const id of got) {
      if (!asked.includes(id)) continue;
      out.add(id);
      any = true;
    }
    if (any && !link) link = lock.link;
  }
  return { locked: out, link };
}

module.exports = { useLock, dropLock, lockedSections, LOCKS };
