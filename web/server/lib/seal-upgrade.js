// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const totp = require('./totp');
const { plainAfterMark, sealOlderDisk } = require('./sealed-only');
const { noteKeyDates } = require('./key-ages');

const EVERYONE = 1000000;
const TRIES = 5;
const CODES_DONE = 'backup-codes';

async function strengthenCodesOf(db, user) {
  let now = user;
  for (let i = 0; i < TRIES; i += 1) {
    const tf = (now && now.twoFactor) || null;
    if (!tf || !totp.hasWeakBackupHash(tf.backup)) return i > 0 ? 'gone' : 'none';
    const backup = await totp.strongerBackupHashes(tf.backup);
    if ((await db.updateUser(now.id, { twoFactor: { ...tf, backup } }, { expect: { twoFactor: tf } })) !== null) return 'done';
    now = await db.findUserById(now.id);
  }
  return 'left';
}

async function strengthenBackupCodes(db, { log = console, stopped = () => false } = {}) {
  const out = { changed: 0, left: 0 };
  if (!db || typeof db.listUsers !== 'function' || typeof db.updateUser !== 'function') return out;
  const marks = typeof db.getVaultCheck === 'function' && typeof db.addVaultCheck === 'function';
  if (marks && await db.getVaultCheck(CODES_DONE)) return out;
  const people = (await db.listUsers({ limit: EVERYONE })).filter((u) => u && u.twoFactor && totp.hasWeakBackupHash(u.twoFactor.backup)).map((u) => u.id);
  for (const id of people) {
    if (stopped()) return { ...out, left: people.length - out.changed };
    const did = await strengthenCodesOf(db, await db.findUserById(id));
    if (did === 'done') out.changed += 1;
    if (did === 'left') out.left += 1;
  }
  if (out.changed) log.log(`[two-step] the backup codes of ${out.changed} account(s) were kept with a weaker hash; that hash is now inside a stronger one, and the codes still work`);
  if (out.left) log.warn(`[two-step] the backup codes of ${out.left} account(s) kept changing meanwhile; they are looked at again at the next start`);
  else if (marks && !stopped()) await db.addVaultCheck({ name: CODES_DONE, check: 'scrypt', at: new Date().toISOString() });
  return out;
}

function startSealUpgrade({ db, settings = null, uploads = null, log = console }) {
  let over = false;
  const stopped = () => over;
  const step = async (run, tell) => {
    if (over) return;
    try {
      await run();
    } catch (err) {
      if (!over) log.warn(tell(err.code || err.message));
    }
  };
  const running = (async () => {
    await step(() => strengthenBackupCodes(db, { log, stopped }), (why) => `[two-step] older backup codes could not be given a stronger hash (${why}); they still work, and it is tried again at the next start`);
    if (!settings) return;
    if (settings.siteMode !== 'demo') await step(() => noteKeyDates({ settings, db, log }), (why) => `[vault] the dates of the keys could not be noted (${why})`);
    await step(() => plainAfterMark({ db, settings, log }), (why) => `[vault] the database could not be looked through for values that are not encrypted (${why})`);
    await step(() => sealOlderDisk({ settings, uploads, log, stopped }), (why) => `[vault] the stored files could not all be looked at (${why}); older ones that are not encrypted are still read, and it is tried again at the next start`);
  })();
  return {
    done: running,
    stop() {
      over = true;
      return running;
    },
  };
}

module.exports = { strengthenBackupCodes, startSealUpgrade, CODES_DONE };
