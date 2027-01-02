'use strict';

/**
 * Moves files uploaded before the per-person folders into them, and updates the records:
 *   <upload folder>/<id>  →  <upload folder>/<account number>/profile/<random>.webp
 *                          →  <upload folder>/<account number>/requests/<SCX-…>/<random>.<ext>
 * Files that no record points to are moved to <upload folder>/_unclaimed/ for a person to look at.
 * It also encrypts files stored before encryption (AES-256-GCM, key SCX_FILES_KEY), and deletes what students sent
 * to requests they cancelled (the server does this at start too).
 * Safe to run more than once. Stop the server first (the json database is kept in memory).
 *   npm run uploads:organize
 */

const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const vault = require('../server/lib/vault');
const { createDb } = require('../server/db');
const { createFileStore, dropCancelledFiles } = require('../server/lib/uploads');
const { sealOlderFiles } = require('../server/lib/sealed-files');
const { sealOlderText, sealOlderDisk, forgetSealedOnly, notEncrypted } = require('../server/lib/sealed-only');
const { refuseNpmFlags } = require('./lib/npm-flags');
const { refuseWhileRunning } = require('../server/lib/running-server');

const EXT = {
  'application/pdf': 'pdf',
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

const RESTORED = '--restored';
const SHOWN = 20;

async function main() {
  refuseNpmFlags('uploads:organize', { [RESTORED]: 'restored' }, `[${RESTORED}]`);
  const args = process.argv.slice(2);
  const unknown = args.find((a) => a !== RESTORED);
  if (unknown) throw new Error(`Unknown option: ${unknown.slice(0, 60)}. Usage: npm run uploads:organize [-- ${RESTORED}]. Nothing was changed.`);
  const restored = args.includes(RESTORED);
  const envState = loadSecretsEnv(ROOT);
  // Files must be encrypted with the server's own key. No key here means this is not the server's private
  // folder (SCX_PRIVATE_DIR set differently) or the server never started: a new key would lock the files away.
  if (!process.env.SCX_FILES_KEY) {
    throw new Error(`No SCX_FILES_KEY in ${envState.file}. Run this with the same private folder as the server `
      + '(SCX_PRIVATE_DIR), after the server has started once. Nothing was changed.');
  }
  const config = loadConfig();
  refuseWhileRunning(config.database, config.root, 'the new file records');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  const uploads = createFileStore(path.resolve(process.env.SCX_UPLOAD_DIR || path.join(config.root, 'data', 'uploads')));
  await vault.startKeys({ settings, db, uploadsDir: uploads.dir });
  vault.initVault(settings);
  if (settings.secret(vault.KEY_NAMES.records)) await vault.startRecordsKey({ settings, db });
  if (restored) forgetSealedOnly(settings);
  else {
    const odd = await notEncrypted({ db, settings, uploads });
    if (odd.length) {
      for (const name of odd.slice(0, SHOWN)) console.error(`  not encrypted: ${name}`);
      throw new Error(`${odd.length > SHOWN ? `More than ${SHOWN}` : odd.length} file(s) or value(s) are not encrypted, although all of them were. Nothing was changed. `
        + `If you put older data back yourself, run: ${vault.RESTORED_COMMAND}. If not, someone changed the data from outside: look into it first.`);
    }
  }
  const text = await sealOlderText({ db, settings });
  const legacy = new Set(await uploads.legacyFiles());
  if (!legacy.size) console.log('Nothing to move: every file is already in its person\'s folder.');
  let moved = 0;

  // Profile pictures.
  if (typeof db.listUsers === 'function' && typeof db.setUserAvatar === 'function') {
    for (const u of await db.listUsers({ limit: 1000000 })) {
      const a = u.avatar;
      if (!a || !uploads.isLegacy(a.storeId) || !legacy.has(a.storeId)) continue;
      const storeId = await uploads.adopt(a.storeId, { owner: u.studentId, area: 'profile', ext: 'webp' });
      await db.setUserAvatar(u.id, { ...a, storeId });
      legacy.delete(a.storeId);
      moved += 1;
      console.log(`  ${u.studentId}: profile picture → ${storeId}`);
    }
  }

  // Files attached to requests (sent by students, issued by staff): into the student's folder.
  if (typeof db.updateFileStore === 'function') {
    const requests = await db.listAllRequests({ limit: 1000000 });
    const byId = new Map(requests.map((r) => [r.id, r]));
    const files = requests.length ? await db.listFiles(requests.map((r) => r.id)) : [];
    for (const f of files) {
      if (!uploads.isLegacy(f.storeId) || !legacy.has(f.storeId)) continue;
      const r = byId.get(f.requestId);
      if (!r || !r.student || !EXT[f.mime]) continue;
      const storeId = await uploads.adopt(f.storeId, { owner: r.student.studentId, area: r.reference, ext: EXT[f.mime] });
      await db.updateFileStore(f.id, storeId);
      legacy.delete(f.storeId);
      moved += 1;
      console.log(`  ${r.student.studentId}: ${r.reference} ${f.name} → ${storeId}`);
    }
  } else {
    console.log('This database adapter cannot update file records (no updateFileStore); attached files were left as they are.');
  }

  // Anything left has no record: keep it aside rather than delete it.
  if (legacy.size) {
    const aside = path.join(uploads.dir, '_unclaimed');
    fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
    for (const name of legacy) fs.renameSync(path.join(uploads.dir, name), path.join(aside, name));
    console.log(`  ${legacy.size} file(s) with no record moved to ${aside}`);
  }
  if (legacy.size || moved) console.log(`Done: ${moved} file(s) moved into their person's folder.`);

  const dropped = await dropCancelledFiles(db, uploads);
  console.log(dropped ? `Deleted ${dropped} file(s) of cancelled requests (their records stay).` : 'No file of a cancelled request is left.');

  // Files saved before encryption: encrypt them in place.
  let encrypted = 0;
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const full of fs.existsSync(uploads.dir) ? walk(uploads.dir) : []) {
    const id = path.relative(uploads.dir, full).split(path.sep).join('/');
    if (id.startsWith('_unclaimed/')) continue;
    try {
      if (await uploads.encryptInPlace(id)) encrypted += 1;
    } catch {
      // not a file the store manages; leave it
    }
  }
  const older = await sealOlderFiles(uploads.dir);
  encrypted += older.sealed;
  if (encrypted) console.log(`Encrypted ${encrypted} file(s) that were stored before encryption.`);
  else if (!older.problems.length) console.log('Every file is already encrypted.');
  if (older.problems.length) {
    for (const p of older.problems) console.error(`  not encrypted: ${p.file} (${p.reason})`);
    const noKey = older.problems.some((p) => p.reason === 'records_key_missing');
    throw new Error(`${older.problems.length} file(s) were left as they were, see above. `
      + (noKey ? `There is no ${vault.KEY_NAMES.records} in ${envState.file}: start the server once, stop it and run this again.` : 'The rest is done. Look at these files, then run this again.'));
  }
  await sealOlderDisk({ settings, uploads, live: false });
  if (text.left.length) throw new Error(`${text.left.length} value(s) of the database were left as they were, see above. The rest is done.`);
}

main().catch((err) => {
  console.error(`[uploads:organize] ${err.message}`);
  process.exit(1);
});
