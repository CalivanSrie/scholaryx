// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { createPrivateStore } = require('./private-store');
const { moveFileInto } = require('./move-file');

const KIND = 'link';
const DB_METHODS = ['saveSignInStep', 'takeSignInStep', 'returnSignInStep', 'finishSignInStep', 'listSignInSteps', 'endSignInSteps'];
const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url');
const passwordMark = (user) => hashOf(user.passwordHash || '').slice(0, 22);
const supportsDbLinks = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');

const stores = new Map();
const fileOf = (settings) => path.join(settings.privateDir, 'password-resets.json');
function resetLinks(settings) {
  const file = fileOf(settings);
  if (!stores.has(file)) stores.set(file, createPrivateStore(file, { saveDelayMs: 200 }));
  return stores.get(file);
}

const openClaims = new WeakMap();
function claimsOf(store) {
  if (!openClaims.has(store)) openClaims.set(store, new Set());
  return openClaims.get(store);
}

const databases = new Map();
const dbOf = (settings) => (settings && settings.privateDir && databases.get(fileOf(settings))) || null;

const SECRET_KIND = 'temporary-secret';
const SECRET_KEPT_MS = 100 * 365 * 24 * 60 * 60 * 1000;

async function saveSecretNote(db, userId, { by, at, hash = '', was = '', told = false }) {
  const key = crypto.randomBytes(32).toString('base64url');
  const made = Number(at) || 0;
  await db.saveSignInStep({ key, kind: SECRET_KIND, userId, data: { by, at: made, ...(hash ? { hash } : {}), ...(was ? { was } : {}), ...(told ? { told: true } : {}) }, expiresAt: Date.now() + SECRET_KEPT_MS });
  await db.endSignInSteps(SECRET_KIND, userId, { exceptKey: key });
}

const secretNotes = async (db, userId) => (await db.listSignInSteps(SECRET_KIND, userId)).map((s) => s.data).sort((a, b) => b.at - a.at);
const dropSecretNotes = (db, userId) => db.endSignInSteps(SECRET_KIND, userId);

const stepOf = (key, { userId, expires, ...data }) => ({ key, kind: KIND, userId, expiresAt: expires, data });

async function keepLinksInDb(settings, db, { log = console } = {}) {
  if (!supportsDbLinks(db)) throw new Error('this database cannot keep password links');
  const file = fileOf(settings);
  await moveFileInto(file, async (saved) => {
    for (const [key, v] of Object.entries(saved)) {
      if (!v || typeof v !== 'object' || !/^[A-Za-z0-9_-]{43}$/.test(key) || typeof v.userId !== 'string' || !(Number(v.expires) > Date.now())) continue;
      await db.saveSignInStep(stepOf(key, { ...v, expires: Number(v.expires) }));
    }
  }, { log, lost: 'people with a password link ask for a new one' });
  await moveFileInto(path.join(settings.privateDir, 'known-secrets.json'), async (saved) => {
    for (const [userId, v] of Object.entries(saved)) if (v && typeof v === 'object' && typeof v.by === 'string') await saveSecretNote(db, userId, v);
  }, { log, lost: 'temporary passwords made before no longer end after 7 days' });
  databases.set(file, db);
  return () => {
    if (databases.get(file) === db) databases.delete(file);
  };
}

async function saveLink(settings, token, entry) {
  const key = hashOf(token);
  const db = dbOf(settings);
  if (db) {
    if (!(await db.saveSignInStep(stepOf(key, entry)))) throw new Error('the password link could not be saved');
    return;
  }
  const store = resetLinks(settings);
  store.prune((v) => v && v.expires > Date.now());
  store.set(key, entry);
}

async function takeLink(settings, token) {
  const key = hashOf(token);
  const db = dbOf(settings);
  if (db) {
    const row = await db.takeSignInStep(KIND, key);
    if (!row) return null;
    const entry = { ...row.data, userId: row.userId, expires: row.expiresAt };
    return {
      key,
      entry,
      ended: () => false,
      putBack: () => db.returnSignInStep(KIND, key),
      finish: () => db.finishSignInStep(KIND, key),
      release() {},
    };
  }
  const store = resetLinks(settings);
  const entry = store.get(key);
  store.delete(key);
  if (!entry || entry.expires < Date.now()) return null;
  const claims = claimsOf(store);
  const claim = { entry, ended: false };
  claims.add(claim);
  return {
    key,
    entry,
    ended: () => claim.ended,
    putBack: async () => { if (!claim.ended) store.set(key, entry); },
    finish: async () => !claim.ended,
    release: () => { claims.delete(claim); },
    claim,
  };
}

async function endLinks(settings, userId, { own = null, keepInvitesBy = '' } = {}) {
  if (!settings || !settings.privateDir) return;
  const db = dbOf(settings);
  if (db) {
    await db.endSignInSteps(KIND, userId, { exceptKey: own ? own.key : '', exceptData: keepInvitesBy ? { kind: 'invite', by: keepInvitesBy } : null });
    return;
  }
  const keep = (v) => v.userId !== userId || (v.kind === 'invite' && Boolean(keepInvitesBy) && v.by === keepInvitesBy);
  const store = resetLinks(settings);
  store.prune((v) => v && keep(v));
  for (const claim of claimsOf(store)) if (!(own && own.claim === claim) && !keep(claim.entry)) claim.ended = true;
}

const forgetResetLinks = (settings, userId, own = null) => endLinks(settings, userId, { own });

module.exports = { dbOf, saveSecretNote, secretNotes, dropSecretNotes, hashOf, passwordMark, supportsDbLinks, resetLinks, keepLinksInDb, saveLink, takeLink, endLinks, forgetResetLinks };
