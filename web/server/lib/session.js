'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makePrivateDir } = require('./owner-only');

/**
 * Sign-in sessions. Kept in memory and, when `file` is given, saved to the private folder so that
 * restarting the server (or the dev server reloading after a code change) does not sign people out.
 *
 * The file holds only a SHA-256 of each session token, never the token itself, so a copy of the
 * file cannot be used to sign in as anyone. Delete the file to sign everyone out.
 * For several server instances, replace this with a shared store (SECURITY.md at the top of the repository).
 */
function createSessionStore({ ttlHours, maxPerUser = 10, file = '', sharedAccount = null, maxShared = 500, maxSharedTotal = 2000, maxTotal = Infinity }) {
  const ttlMs = ttlHours * 3600 * 1000;
  const isShared = (userId) => typeof sharedAccount === 'function' && Boolean(sharedAccount(userId));
  let useCount = 0;
  const sessions = new Map(); // token hash -> { userId, expires, lastSeen, device, createdAt }
  const byUser = new Map(); // userId -> token hashes, oldest first
  const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url');

  function remember(key, s) {
    s.used = ++useCount;
    sessions.set(key, s);
    const list = byUser.get(s.userId) || [];
    list.push(key);
    byUser.set(s.userId, list);
  }

  function forget(key) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    const list = byUser.get(s.userId);
    if (!list) return;
    const i = list.indexOf(key);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) byUser.delete(s.userId);
  }

  // Saved straight away (sign-ins and sign-outs are rare) with write-then-rename, so a restart
  // in the middle never leaves a half-written file.
  let closed = false;
  function save() {
    if (!file || closed) return;
    try {
      makePrivateDir(path.dirname(file));
      const tmp = `${file}.${process.pid}.tmp`;
      const rows = [...sessions].map(([key, s]) => [key, s.userId, s.expires, s.lastSeen, s.device || '', s.createdAt || 0]);
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: rows }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      console.warn(`[session] could not save sessions: ${err.message}`);
    }
  }

  function load() {
    if (!file || !fs.existsSync(file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const now = Date.now();
      // Oldest first, so the per-person limit keeps dropping the oldest ones.
      const rows = (Array.isArray(data.sessions) ? data.sessions : [])
        .filter((r) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string' && Number(r[2]) > now)
        .sort((a, b) => a[2] - b[2]);
      for (const [key, userId, expires, lastSeen, device, createdAt] of rows) {
        remember(key, { userId, expires: Number(expires), lastSeen: Number(lastSeen) || now, device: typeof device === 'string' ? device.slice(0, 80) : '', createdAt: Number(createdAt) || 0 });
      }
      [...sessions.values()].sort((a, b) => a.lastSeen - b.lastSeen).forEach((s) => {
        s.used = ++useCount;
      });
    } catch (err) {
      console.warn(`[session] could not read saved sessions (everyone signs in again): ${err.message}`);
    }
  }

  load();

  function leastUsed(keys) {
    let pick = null;
    for (const key of keys) {
      const s = sessions.get(key);
      if (s && (!pick || s.used < pick.used)) pick = { key, used: s.used };
    }
    return pick && pick.key;
  }

  function keepShared(userId) {
    while ((byUser.get(userId) || []).length > maxShared) forget(leastUsed(byUser.get(userId)));
    const shared = [...byUser.keys()].filter(isShared);
    let total = shared.reduce((n, id) => n + byUser.get(id).length, 0);
    while (total > maxSharedTotal) {
      forget(leastUsed(shared.flatMap((id) => byUser.get(id) || [])));
      total -= 1;
    }
  }

  // "Last used" changes on every request; save it at most once a minute.
  let saveTimer = null;
  const saveSoon = () => {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      save();
    }, 60 * 1000);
    saveTimer.unref();
  };

  const sweep = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [key, s] of sessions) {
      if (s.expires < now) {
        forget(key);
        changed = true;
      }
    }
    if (changed) save();
  }, 10 * 60 * 1000);
  sweep.unref();

  return {
    ttlSeconds: ttlMs / 1000,
    close() {
      if (saveTimer) save();
      closed = true;
      clearInterval(sweep);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      sessions.clear();
      byUser.clear();
    },
    /** @param {string} [device]  a short label such as "Chrome · Windows" (server/lib/device.js) */
    create(userId, device = '', { since = null } = {}) {
      const token = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      remember(hashOf(token), { userId, expires: since ? since.expires : now + ttlMs, lastSeen: now, device: String(device).slice(0, 80), createdAt: since ? since.createdAt : now });
      // One person signing in again and again cannot grow memory without limit.
      const list = byUser.get(userId);
      if (isShared(userId)) keepShared(userId);
      else while (list && list.length > maxPerUser) forget(list[0]);
      while (sessions.size > maxTotal) {
        const made = [...sessions].filter(([, s]) => !isShared(s.userId)).map(([key]) => key);
        forget(leastUsed(made.length ? made : sessions.keys()));
      }
      if (isShared(userId) || Number.isFinite(maxTotal)) saveSoon();
      else save();
      return token;
    },
    get(token) {
      if (!token) return null;
      const key = hashOf(token);
      const s = sessions.get(key);
      if (!s) return null;
      if (s.expires < Date.now()) {
        forget(key);
        save();
        return null;
      }
      return s;
    },
    /** Notes that the session was just used (for signing out after a while without use). */
    touch(token) {
      const s = token && sessions.get(hashOf(token));
      if (!s) return;
      s.lastSeen = Date.now();
      s.used = ++useCount;
      saveSoon();
    },
    destroy(token) {
      if (!token) return;
      const key = hashOf(token);
      if (!sessions.has(key)) return;
      forget(key);
      if (Number.isFinite(maxTotal)) saveSoon();
      else save();
    },
    /**
     * One person's sessions, newest use first. `id` is a short public handle (part of the token hash), not
     * the token: it cannot be used to sign in.
     */
    listUser(userId, currentToken) {
      const current = currentToken ? hashOf(currentToken) : '';
      return (byUser.get(userId) || [])
        .map((key) => ({ key, s: sessions.get(key) }))
        .filter(({ s }) => s && s.expires > Date.now())
        .map(({ key, s }) => ({ id: key.slice(0, 16), device: s.device || '', createdAt: s.createdAt || null, lastSeen: s.lastSeen || null, current: key === current }))
        .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    },
    /** Ends one of this person's sessions by its short id. Returns false when there is no such session. */
    destroyOne(userId, id) {
      const key = (byUser.get(userId) || []).find((k) => k.slice(0, 16) === id);
      if (!key || !id) return false;
      forget(key);
      save();
      return true;
    },
    /** Signs one person out everywhere (account turned off, role or password changed). */
    destroyUser(userId) {
      for (const key of [...(byUser.get(userId) || [])]) forget(key);
      save();
    },
  };
}

module.exports = { createSessionStore };
