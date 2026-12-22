'use strict';

const crypto = require('node:crypto');

const EVENTS = Object.freeze({
  'case.decided': Object.freeze(['caseId', 'type', 'status', 'unitId']),
  'document.issued': Object.freeze(['documentId', 'templateKey', 'subjectUserId']),
  'document.revoked': Object.freeze(['documentId', 'templateKey', 'subjectUserId']),
  'announcement.published': Object.freeze(['announcementId', 'audienceKind']),
  'account.created': Object.freeze(['userId', 'kind']),
  'account.deactivated': Object.freeze(['userId', 'kind']),
});
const NAMES = Object.freeze(Object.keys(EVENTS));
const VALUE = /^[A-Za-z0-9._:-]{1,120}$/;
const ACCOUNT_KINDS = new Set(['student', 'staff']);
const WARN_EVERY_MS = 60 * 1000;

const listeners = new Map(NAMES.map((n) => [n, new Set()]));
const warned = new Map();

function clean(name, data) {
  const keys = EVENTS[name] || [];
  const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const out = {};
  for (const key of keys) {
    const v = src[key];
    out[key] = typeof v === 'string' && VALUE.test(v) && (key !== 'kind' || ACCOUNT_KINDS.has(v)) ? v : null;
  }
  return out;
}

function warn(name, err) {
  const t = Date.now();
  if (t - (warned.get(name) || 0) < WARN_EVERY_MS) return;
  warned.set(name, t);
  const code = String((err && (err.code || err.name)) || 'failed').replace(/[^\w.-]/g, '_').slice(0, 60);
  console.warn(`[events] ${name}: a listener failed (${code})`);
}

function on(name, fn) {
  const set = listeners.get(name);
  if (!set) throw new Error(`events: unknown event "${String(name).slice(0, 60)}"`);
  if (typeof fn !== 'function') throw new Error('events: a listener must be a function');
  set.add(fn);
  return () => set.delete(fn);
}

function emit(name, data) {
  try {
    const set = listeners.get(name);
    if (!set || !set.size) return null;
    const event = Object.freeze({ id: `ev_${crypto.randomUUID()}`, event: name, at: new Date().toISOString(), data: Object.freeze(clean(name, data)) });
    const targets = [...set];
    setImmediate(() => {
      for (const fn of targets) {
        Promise.resolve()
          .then(() => fn(event))
          .catch((err) => warn(name, err));
      }
    });
    return event.id;
  } catch (err) {
    warn(String(name).slice(0, 60), err);
    return null;
  }
}

const accountKind = (user) => (user && user.role === 'student' ? 'student' : 'staff');

module.exports = { EVENTS, NAMES, on, emit, clean, accountKind };
