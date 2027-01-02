'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DB_METHODS = ['createWebSession', 'getWebSession', 'touchWebSession', 'listWebSessions', 'deleteWebSessions'];
const TOUCH_MS = 60 * 1000;
const SWEEP_MS = 10 * 60 * 1000;
const RESET_FILE = 'sessions.reset';

const supportsDbSessions = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const hashOf = (token) => crypto.hash('sha256', String(token), 'base64url');
const view = (r) => r && { userId: r.userId, expires: r.expiresAt, lastSeen: r.lastSeen, device: r.device || '', createdAt: r.createdAt || 0 };

function markSessionsReset(privateDir, at = Date.now()) {
  if (!privateDir) return;
  try {
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(privateDir, RESET_FILE), JSON.stringify({ at }), { mode: 0o600 });
  } catch (err) {
    console.warn(`[session] could not note that everyone signs in again: ${err.message}`);
  }
}

async function openDbSessionStore({ db, ttlHours, maxPerUser = 10, privateDir = '', importFile = '', now = Date.now, log = console }) {
  if (!supportsDbSessions(db)) throw new Error('this database cannot keep sign-in sessions');
  const ttlMs = ttlHours * 3600 * 1000;

  const reset = privateDir ? path.join(privateDir, RESET_FILE) : '';
  const resetting = Boolean(reset) && fs.existsSync(reset);
  let at = 0;
  if (resetting) {
    at = now();
    try {
      const n = Number(JSON.parse(fs.readFileSync(reset, 'utf8')).at);
      if (Number.isFinite(n) && n > 0) at = n;
    } catch {
      at = now();
    }
    await db.deleteWebSessions({ createdBefore: at + 1 });
  }

  if (importFile && fs.existsSync(importFile)) {
    let moved = 0;
    try {
      const saved = JSON.parse(fs.readFileSync(importFile, 'utf8'));
      const t = now();
      const list = (Array.isArray(saved.sessions) ? saved.sessions : [])
        .filter((r) => Array.isArray(r) && typeof r[0] === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(r[0]) && typeof r[1] === 'string' && Number(r[2]) > t)
        .filter((r) => !resetting || Number(r[5]) > at)
        .sort((a, b) => Number(a[5] || 0) - Number(b[5] || 0));
      for (const [key, userId, expires, lastSeen, device, createdAt] of list) {
        await db.createWebSession({ key, userId, expiresAt: Number(expires), lastSeen: Number(lastSeen) || t, device: typeof device === 'string' ? device : '', createdAt: Number(createdAt) || t }, { maxPerUser });
        moved += 1;
      }
    } catch (err) {
      log.warn(`[session] could not move the saved sessions to the database (those people sign in again): ${err.message}`);
    }
    fs.rmSync(importFile, { force: true });
    if (moved) log.log(`[session] ${moved} signed-in session(s) moved to the database`);
  }
  if (resetting) fs.rmSync(reset, { force: true });

  let lastMade = 0;
  const sweep = setInterval(() => {
    db.deleteWebSessions({ expiredBy: now() }).catch((err) => log.warn(`[session] could not remove ended sessions: ${err.message}`));
  }, SWEEP_MS);
  sweep.unref();

  return {
    shared: true,
    ttlSeconds: ttlMs / 1000,
    close() {
      clearInterval(sweep);
    },
    async create(userId, device = '', { since = null } = {}) {
      const token = crypto.randomBytes(32).toString('base64url');
      const t = Math.max(now(), lastMade + 1);
      lastMade = t;
      await db.createWebSession({ key: hashOf(token), userId: String(userId), expiresAt: since ? since.expires : t + ttlMs, lastSeen: t, device: String(device).slice(0, 80), createdAt: since ? since.createdAt : t }, { maxPerUser });
      return token;
    },
    async get(token) {
      if (!token) return null;
      return view(await db.getWebSession(hashOf(token), { now: now() }));
    },
    async touch(token, session = null) {
      if (!token) return;
      const t = now();
      if (session && Number.isFinite(session.lastSeen) && t - session.lastSeen < TOUCH_MS) return;
      await db.touchWebSession(hashOf(token), t);
    },
    async destroy(token) {
      if (!token) return;
      await db.deleteWebSessions({ key: hashOf(token) });
    },
    async listUser(userId, currentToken) {
      const current = currentToken ? hashOf(currentToken) : '';
      return (await db.listWebSessions(String(userId), { now: now() }))
        .map((r) => ({ id: r.key.slice(0, 16), device: r.device || '', createdAt: r.createdAt || null, lastSeen: r.lastSeen || null, current: r.key === current }))
        .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    },
    async destroyOne(userId, id) {
      if (!id) return false;
      const row = (await db.listWebSessions(String(userId), { now: now() })).find((r) => r.key.slice(0, 16) === id);
      if (!row) return false;
      await db.deleteWebSessions({ key: row.key });
      return true;
    },
    async destroyUser(userId) {
      await db.deleteWebSessions({ userId: String(userId) });
    },
  };
}

module.exports = { openDbSessionStore, supportsDbSessions, markSessionsReset, RESET_FILE };
