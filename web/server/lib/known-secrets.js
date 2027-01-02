'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const P = require('./permissions');
const { createPrivateStore } = require('./private-store');
const { verifyPassword } = require('./password');
const { allAccounts } = require('./account-facts');
const { endLinks, dbOf, saveSecretNote, secretNotes, dropSecretNotes } = require('./reset-links');

const stores = new Map();

function storeOf(settings) {
  if (!settings || !settings.privateDir) return null;
  const file = path.join(settings.privateDir, 'known-secrets.json');
  if (!stores.has(file)) stores.set(file, createPrivateStore(file, { saveDelayMs: 200 }));
  return stores.get(file);
}

const TEMPORARY_DAYS = 7;
const fingerprintOf = (passwordHash) => crypto.createHash('sha256').update(String(passwordHash)).digest('base64url').slice(0, 22);

async function noteSecret(settings, userId, by, passwordHash = '') {
  if (!settings || !settings.privateDir || !userId || !by || !by.id) return;
  const entry = { by: String(by.id), at: Date.now(), ...(passwordHash ? { hash: fingerprintOf(passwordHash), was: passwordHash } : {}) };
  const db = dbOf(settings);
  if (db) await saveSecretNote(db, String(userId), entry);
  else storeOf(settings).set(String(userId), entry);
}

async function notesOf(settings, userId) {
  const db = dbOf(settings);
  if (db) return secretNotes(db, String(userId));
  const store = storeOf(settings);
  const entry = store ? store.get(String(userId)) : null;
  return entry ? [entry] : [];
}

async function temporaryPasswordExpired(settings, user, now = Date.now()) {
  if (!user || user.mustChangePassword !== true || !user.passwordHash) return false;
  const print = fingerprintOf(user.passwordHash);
  const entry = (await notesOf(settings, user.id)).find((e) => e.hash === print);
  return Boolean(entry) && now - Number(entry.at || 0) > TEMPORARY_DAYS * 24 * 60 * 60 * 1000;
}

async function wasTemporary(settings, userId, password) {
  for (const { was } of await notesOf(settings, userId)) if (was && (await verifyPassword(password, was))) return true;
  return false;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WARN_DAYS = 2;
const PAGE = 500;

function waitingSecret(user, notes, now) {
  if (!user || user.active === false || !user.email) return null;
  const temporary = user.mustChangePassword === true && Boolean(user.passwordHash);
  if (!temporary && (user.passwordHash || user.ssoSubject || !user.invitedAt)) return null;
  const print = temporary ? fingerprintOf(user.passwordHash) : undefined;
  const note = notes.find((e) => e.hash === print);
  if (!note || note.told) return null;
  const expires = Number(note.at || 0) + TEMPORARY_DAYS * DAY_MS;
  return expires > now && expires - now <= WARN_DAYS * DAY_MS ? { note, expires, kind: temporary ? 'password' : 'invitation' } : null;
}

async function warnOfExpiry({ db, settings, mail }, now = Date.now()) {
  if (!settings || !settings.privateDir || typeof db.listUsers !== 'function' || !mail || typeof mail.secretExpires !== 'function' || !mail.enabled()) return { told: 0 };
  const found = (await allAccounts(db, { active: true }, (u) => u.mustChangePassword || (u.invited && !u.hasPassword))).map((u) => u.id);
  let told = 0;
  for (let i = 0; i < found.length; i += PAGE) {
    for (const id of found.slice(i, i + PAGE)) {
      const user = await db.findUserById(id);
      const due = waitingSecret(user, await notesOf(settings, id), now);
      if (!due) continue;
      const entry = { ...due.note, told: true };
      const notesDb = dbOf(settings);
      if (notesDb) await saveSecretNote(notesDb, String(id), entry);
      else storeOf(settings).set(String(id), entry);
      mail.secretExpires(user, due.kind, due.expires);
      told += 1;
    }
  }
  return { told };
}

const madeBy = async (settings, userId, by) => {
  const [entry] = await notesOf(settings, userId);
  return Boolean(entry && by && entry.by === String(by.id));
};

const givesPrivileged = (access, assignments) => (assignments || []).some((a) => a && [...access.rolePermissions(a.roleId)].some((k) => P.PRIVILEGED.has(k)));

async function dropKnownSecrets({ db, auth, settings }, userId, by) {
  const who = by && typeof by === 'object' && by.id ? by : null;
  const sender = who ? String(who.id) : '';
  await endLinks(settings, userId, { keepInvitesBy: sender });
  const user = await db.findUserById(userId);
  if (!user || user.mustChangePassword !== true || !user.passwordHash || (await madeBy(settings, userId, who))) return false;
  await db.updateUser(user.id, { passwordHash: '', mustChangePassword: false });
  const notesDb = dbOf(settings);
  const store = notesDb ? null : storeOf(settings);
  if (notesDb) await dropSecretNotes(notesDb, String(user.id));
  if (store) store.delete(String(user.id));
  if (auth && typeof auth.endAllSessions === 'function') await auth.endAllSessions(user.id);
  if (settings && typeof settings.audit === 'function') settings.audit({ action: 'temporary_password_dropped', name: user.studentId, by: who ? who.id : null, byName: who ? who.name : '' });
  return true;
}

async function dropForHolders(ctx, roleId, by) {
  const { db } = ctx;
  if (typeof db.listUsers !== 'function') return 0;
  let dropped = 0;
  for (const u of await allAccounts(db, { roleId })) if (await dropKnownSecrets(ctx, u.id, by)) dropped += 1;
  return dropped;
}

module.exports = { noteSecret, wasTemporary, temporaryPasswordExpired, warnOfExpiry, TEMPORARY_DAYS, givesPrivileged, dropKnownSecrets, dropForHolders };
