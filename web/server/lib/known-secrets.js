'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const P = require('./permissions');
const { createPrivateStore } = require('./private-store');
const { resetLinks } = require('../api/reset');

const stores = new Map();

function storeOf(settings) {
  if (!settings || !settings.privateDir) return null;
  const file = path.join(settings.privateDir, 'known-secrets.json');
  if (!stores.has(file)) stores.set(file, createPrivateStore(file, { saveDelayMs: 200 }));
  return stores.get(file);
}

const TEMPORARY_DAYS = 7;
const fingerprintOf = (passwordHash) => crypto.createHash('sha256').update(String(passwordHash)).digest('base64url').slice(0, 22);

function noteSecret(settings, userId, by, passwordHash = '') {
  const store = storeOf(settings);
  if (store && userId && by && by.id) store.set(String(userId), { by: String(by.id), at: Date.now(), ...(passwordHash ? { hash: fingerprintOf(passwordHash) } : {}) });
}

function temporaryPasswordExpired(settings, user, now = Date.now()) {
  if (!user || user.mustChangePassword !== true || !user.passwordHash) return false;
  const store = storeOf(settings);
  const entry = store ? store.get(String(user.id)) : null;
  if (!entry || typeof entry.hash !== 'string' || entry.hash !== fingerprintOf(user.passwordHash)) return false;
  return now - Number(entry.at || 0) > TEMPORARY_DAYS * 24 * 60 * 60 * 1000;
}

const madeBy = (settings, userId, by) => {
  const store = storeOf(settings);
  const entry = store ? store.get(String(userId)) : null;
  return Boolean(entry && by && entry.by === String(by.id));
};

const givesPrivileged = (access, assignments) => (assignments || []).some((a) => a && [...access.rolePermissions(a.roleId)].some((k) => P.PRIVILEGED.has(k)));

async function dropKnownSecrets({ db, auth, settings }, userId, by) {
  const who = by && typeof by === 'object' && by.id ? by : null;
  const sender = who ? String(who.id) : '';
  if (settings && settings.privateDir) resetLinks(settings).prune((v) => v && (v.userId !== userId || (v.kind === 'invite' && Boolean(sender) && v.by === sender)));
  const user = await db.findUserById(userId);
  if (!user || user.mustChangePassword !== true || !user.passwordHash || madeBy(settings, userId, who)) return false;
  await db.updateUser(user.id, { passwordHash: '', mustChangePassword: false });
  const store = storeOf(settings);
  if (store) store.delete(String(user.id));
  if (auth && typeof auth.endAllSessions === 'function') await auth.endAllSessions(user.id);
  if (settings && typeof settings.audit === 'function') settings.audit({ action: 'temporary_password_dropped', name: user.studentId, by: who ? who.id : null, byName: who ? who.name : '' });
  return true;
}

async function dropForHolders(ctx, roleId, by) {
  const { db } = ctx;
  if (typeof db.listUsers !== 'function') return 0;
  let dropped = 0;
  for (const u of await db.listUsers({ roleId, limit: 1000000 })) if (await dropKnownSecrets(ctx, u.id, by)) dropped += 1;
  return dropped;
}

module.exports = { noteSecret, temporaryPasswordExpired, TEMPORARY_DAYS, givesPrivileged, dropKnownSecrets, dropForHolders };
