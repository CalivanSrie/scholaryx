'use strict';

/**
 * Encryption at rest (AES-256-GCM) for uploaded files and two-step sign-in secrets.
 * Keys live in the private secrets (made on first start), never next to the data:
 *   SCX_FILES_KEY   uploaded files          SCX_2FA_KEY   authenticator secrets
 *   SCX_RECORDS_KEY student records (server/lib/records)
 * Back up the private folder with the data: without the keys, the data cannot be read.
 *
 * Sealed format: "SCXE1" | 12-byte nonce | 16-byte tag | ciphertext.
 * Without a key nothing new is stored (503 storage_key_missing), unless SCX_ALLOW_PLAIN_STORAGE=1.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./http');
const { isLive } = require('./demo-accounts');
const suites = require('./crypto-suites');
const { keptIn } = require('./kept-settings');

const MAGIC = Buffer.from('SCXE1');
const MAGIC_KEYED = Buffer.from('SCXE9');
const AT = { cipher: 5, kdf: 6, salt: 7, nonce: 23, tag: 35, body: 51 };
const KEY_NAMES = { files: 'SCX_FILES_KEY', twoFactor: 'SCX_2FA_KEY', records: 'SCX_RECORDS_KEY' };
const PREVIOUS_NAMES = { files: 'SCX_FILES_KEY_PREVIOUS', twoFactor: 'SCX_2FA_KEY_PREVIOUS', records: 'SCX_RECORDS_KEY_PREVIOUS' };
const ROTATION_NOTE = 'key-rotation.json';
const SALTED_KEYS = [...Object.values(KEY_NAMES), 'SCX_SIGNING_KEY', 'SCX_FORM_KEY'];
const MADE_KEYS = [...SALTED_KEYS, 'SCX_AUDIT_KEY'];
let settingsRef = null;

let recordsState = { check: '', sample: '', seen: null };

/** Makes any missing key on first start. */
function initVault(settings) {
  settingsRef = settings;
  recordsState = { check: '', sample: '', seen: null };
  for (const name of Object.values(KEY_NAMES)) {
    if (name === KEY_NAMES.records || settings.secret(name)) continue;
    try {
      settings.setSecret(name, crypto.randomBytes(32).toString('base64url'));
      console.log(`[vault] created ${name} in the private secrets — back up the private folder`);
    } catch (err) {
      console.error(`[vault] could not create ${name} (${err.code || err.message}); set it yourself`
        + (plainAllowed() ? ' (SCX_ALLOW_PLAIN_STORAGE=1: new data is stored unencrypted)' : ' — until then uploads and two-step setup are refused'));
    }
  }
  try {
    suites.keepSalts(settings, SALTED_KEYS);
  } catch (err) {
    console.warn(`[vault] could not keep the salt of a typed key: ${err.code || err.message}`);
  }
}

function useSecrets(settings) {
  settingsRef = settings;
  recordsState = { check: '', sample: '', seen: null };
}

const liveSite = () => {
  try {
    return isLive(settingsRef);
  } catch {
    return process.env.NODE_ENV === 'production';
  }
};
const plainAllowed = () => process.env.SCX_ALLOW_PLAIN_STORAGE === '1' && !liveSite();

const { keyOf } = suites;
const keyFromRaw = (raw) => (raw ? keyOf(String(raw)).bytes : null);

const keyFor = (kind) => keyOf(settingsRef ? settingsRef.secret(KEY_NAMES[kind]) : '');
const previousKeyFor = (kind) => keyOf(settingsRef && PREVIOUS_NAMES[kind] ? settingsRef.secret(PREVIOUS_NAMES[kind]) : '');
const keysFor = (kind) => [keyFor(kind), previousKeyFor(kind)].filter(Boolean);

const infoOf = (cipher) => `scholaryx seal ${cipher.name}`;

function openBuffer(given, data) {
  const key = keyOf(given);
  if (!data.subarray(0, 5).equals(MAGIC_KEYED)) return suites.decrypt(suites.cipherById(1), key.bytes, data.subarray(5, 17), data.subarray(33), data.subarray(17, 33));
  const cipher = suites.cipherById(data[AT.cipher]);
  const kdf = suites.kdfById(data[AT.kdf]);
  if (!cipher || !kdf) throw new Error('sealed by a newer version');
  if (kdf.typed === key.strong) throw new Error('sealed with another key');
  const salt = data.subarray(AT.salt, AT.nonce);
  const own = kdf.typed ? suites.slowKey(key.text, salt) : suites.hkdf(key.bytes, salt, infoOf(cipher));
  return suites.decrypt(cipher, own, data.subarray(AT.nonce, AT.tag), data.subarray(AT.body), data.subarray(AT.tag, AT.body), data.subarray(0, AT.tag));
}

function sealBuffer(given, plain) {
  const key = keyOf(given);
  const cipher = suites.chosen('cipher');
  const nonce = crypto.randomBytes(cipher.nonce);
  if (key.strong && cipher.id === 1) {
    const { body, tag } = suites.encrypt(cipher, key.bytes, nonce, plain);
    return Buffer.concat([MAGIC, nonce, tag, body]);
  }
  const salt = key.strong ? crypto.randomBytes(suites.SALT_BYTES) : suites.saltOf(key.text);
  const own = key.strong ? suites.hkdf(key.bytes, salt, infoOf(cipher)) : suites.slowKey(key.text, salt);
  const head = Buffer.concat([MAGIC_KEYED, Buffer.from([cipher.id, key.strong ? 1 : 2]), salt, nonce]);
  const { body, tag } = suites.encrypt(cipher, own, nonce, plain, head);
  return Buffer.concat([head, tag, body]);
}

function openWithAny(keys, data) {
  if (!keys.length) throw new Error('missing key');
  let failure = null;
  for (const key of keys) {
    try {
      return openBuffer(key, data);
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

// 33 bytes is the mark, nonce and tag of an empty file: still sealed (opening it gives empty data, not these bytes).
const startsSealed = (head) => Buffer.isBuffer(head) && head.length >= MAGIC.length && (head.subarray(0, 5).equals(MAGIC) || head.subarray(0, 5).equals(MAGIC_KEYED));
const isSealed = (buf) => startsSealed(buf) && buf.length >= (buf.subarray(0, 5).equals(MAGIC) ? 33 : AT.body);

/** Encrypts with the key of `kind`; without a key, refuses (or returns the data unchanged if SCX_ALLOW_PLAIN_STORAGE=1). */
function seal(kind, plain) {
  refuseWrongKey(kind);
  const key = keyFor(kind);
  if (!key) {
    if (plainAllowed() && !refusesPlain(kind, 'text') && !refusesPlain(kind, 'disk')) return plain;
    throw new HttpError(503, 'storage_key_missing');
  }
  return sealBuffer(key, plain);
}

const SEALED_ONLY = 'sealedOnly';
const WHERE = { text: 'value in the database', disk: 'file' };
const RESTORED_COMMAND = 'npm run uploads:organize -- --restored';
const toldRefused = new Set();

function refusesPlain(kind, where, settings = settingsRef) {
  const marks = keptIn(settings, SEALED_ONLY)[where];
  return Boolean(marks && typeof marks === 'object' && marks[kind]);
}

function plainRefused(kind, where) {
  const what = `${where}.${kind}`;
  if (!toldRefused.has(what)) {
    toldRefused.add(what);
    console.warn(`[vault] a ${WHERE[where]} that belongs to ${KEY_NAMES[kind]} is not encrypted, although all of them were: it is not used. It was changed from outside, or older data was put back by hand. `
      + `If you put it back yourself, stop the server and run: ${RESTORED_COMMAND}`);
  }
  return Object.assign(new Error('not encrypted'), { code: 'plain_refused' });
}

function openFrom(kind, data, where) {
  if (isSealed(data)) return openWithAny(keysFor(kind), data);
  if (refusesPlain(kind, where)) throw plainRefused(kind, where);
  return data;
}

const open = (kind, data) => openFrom(kind, data, 'disk');

function openWithKey(raw, data) {
  if (!isSealed(data)) return data;
  return openWithAny([].concat(raw).map(keyOf).filter(Boolean), data);
}

function sealWithKey(raw, plain) {
  const key = Buffer.from(String(raw || ''), 'base64url');
  if (key.length !== 32) throw new Error('missing key');
  return sealBuffer(key, plain);
}

function openTextWithKey(raw, b64, { refuse = '' } = {}) {
  const data = Buffer.from(String(b64), 'base64');
  if (refuse && !isSealed(data)) throw plainRefused(refuse, 'text');
  return openWithKey(raw, data).toString('utf8');
}

const sealText = (kind, text) => seal(kind, Buffer.from(text, 'utf8')).toString('base64');
const openText = (kind, b64) => openFrom(kind, Buffer.from(String(b64), 'base64'), 'text').toString('utf8');

const hasKey = (kind) => Boolean(keyFor(kind));

const digestWith = (key, text) => suites.makeMac(key, `digest:${text}`);
const digestFits = (key, text, stored) => suites.macFits(key, `digest:${text}`, stored);

function digestKey(kind) {
  refuseWrongKey(kind);
  const key = keyFor(kind) && (previousKeyFor(kind) || keyFor(kind));
  if (!key) throw new HttpError(503, 'storage_key_missing');
  return key;
}

const keyedDigest = (kind, text) => digestWith(digestKey(kind), text);
const keyedDigestFits = (kind, text, stored) => digestFits(digestKey(kind), text, stored);

const CHECK_COST = { s1: { N: 16384, r: 8, p: 1 }, s2: { N: 32768, r: 8, p: 3 } };
const checkHash = (format, raw, salt) => crypto.scryptSync(`scholaryx-vault-check:${raw}`, salt, 32, { ...CHECK_COST[format], maxmem: 64 * 1024 * 1024 });

function checkValue(raw) {
  const salt = crypto.randomBytes(16);
  const format = suites.isTyped(raw) ? 's2' : 's1';
  return `${format}.${salt.toString('base64url')}.${checkHash(format, raw, salt).toString('base64url')}`;
}

function checkMatches(raw, value) {
  const [format, salt, hash] = String(value || '').split('.');
  if (!Object.hasOwn(CHECK_COST, format) || !salt || !hash || !raw) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = checkHash(format, raw, Buffer.from(salt, 'base64url'));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const bytesOf = (sample) => (Buffer.isBuffer(sample) ? sample : Buffer.from(String(sample || ''), 'base64'));
const sampleSealed = (sample) => isSealed(bytesOf(sample));

function opensWith(raw, sample) {
  const data = bytesOf(sample);
  if (!isSealed(data)) return false;
  try {
    openWithKey(raw, data);
    return true;
  } catch {
    return false;
  }
}

function keyProblem(kind) {
  if (kind !== 'records' || !settingsRef) return '';
  const raw = settingsRef.secret(KEY_NAMES.records);
  const previous = settingsRef.secret(PREVIOUS_NAMES.records) || '';
  const { check, sample } = recordsState;
  if (!raw || (!check && !sample)) return '';
  if (!recordsState.seen || recordsState.seen.raw !== raw || recordsState.seen.previous !== previous) {
    const fits = (r) => Boolean(r) && (check ? checkMatches(r, check) : opensWith(r, sample));
    recordsState.seen = { raw, previous, ok: fits(raw) || fits(previous) };
  }
  return recordsState.seen.ok ? '' : 'records_key_mismatch';
}

function refuseWrongKey(kind) {
  const problem = keyProblem(kind);
  if (problem) throw new HttpError(503, problem);
}

async function storedCheck(db, settings, kind = 'records') {
  if (db && typeof db.getVaultCheck === 'function') {
    const row = await db.getVaultCheck(kind);
    if (row && row.check) return row.check;
  }
  const overrides = typeof settings.getOverrides === 'function' ? settings.getOverrides() : {};
  return overrides && overrides.vaultChecks && typeof overrides.vaultChecks[kind] === 'string' ? overrides.vaultChecks[kind] : '';
}

async function sealedSample(db) {
  if (!db) return '';
  let loose = '';
  const pick = (list) => {
    const found = list.find((r) => r && sampleSealed(r.sealed));
    if (found) return String(found.sealed);
    const any = loose ? null : list.find((r) => r && r.sealed);
    if (any) loose = String(any.sealed);
    return '';
  };
  if (typeof db.listRecordChanges === 'function') {
    const found = pick(await db.listRecordChanges({ limit: 50 }));
    if (found) return found;
  }
  if (typeof db.listStudentRecords !== 'function') return loose;
  for (let offset = 0; ; offset += 500) {
    const page = await db.listStudentRecords({ limit: 500, offset });
    const found = pick(page);
    if (found) return found;
    if (page.length < 500) return loose;
  }
}

async function saveCheck(db, settings, check, kind = 'records') {
  if (db && typeof db.addVaultCheck === 'function') await db.addVaultCheck({ name: kind, check, at: new Date().toISOString() });
  if (typeof settings.getOverrides !== 'function' || typeof settings.saveOverrides !== 'function') return;
  const now = settings.getOverrides();
  if (now.vaultChecks && now.vaultChecks[kind]) return;
  settings.saveOverrides({ ...now, vaultChecks: { ...(now.vaultChecks || {}), [kind]: check } });
}

const SCAN_LIMIT = 5000;
const SEALED_DATA = { files: 'uploaded files and other encrypted data', twoFactor: 'two-step sign-in secrets' };

function headOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length);
    fs.readSync(fd, head, 0, head.length, 0);
    return head;
  } finally {
    fs.closeSync(fd);
  }
}

function sealedFile(dir) {
  if (!dir) return null;
  const queue = [dir];
  let seen = 0;
  while (queue.length && seen < SCAN_LIMIT) {
    const here = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(here, { withFileTypes: true }).map((e) => ({ e, at: path.join(here, e.name) }));
    } catch {
      continue;
    }
    for (const { e, at } of entries) {
      seen += 1;
      if (e.isDirectory()) queue.push(at);
      else if (e.isFile()) {
        try {
          if (!startsSealed(headOf(at))) continue;
          const data = fs.readFileSync(at);
          if (isSealed(data)) return data;
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

const SEALED_START = Buffer.from('SCXE').toString('base64').slice(0, 5);

async function sealedSecret(db) {
  if (!db || typeof db.listUsers !== 'function') return '';
  if (typeof db.twoFactorSecrets === 'function') return (await db.twoFactorSecrets({ startsWith: SEALED_START, limit: 20 })).find(sampleSealed) || '';
  for (const u of await db.listUsers({ limit: 1000000 })) {
    const tf = (u && u.twoFactor) || {};
    const found = [tf.secret, tf.pending].find(sampleSealed);
    if (found) return String(found);
  }
  return '';
}

function keyFailure(message) {
  const err = new Error(message);
  err.code = 'vault_key';
  return err;
}

function refuseUnfinishedRotation(privateDir) {
  if (!privateDir) return;
  let note;
  try {
    note = JSON.parse(fs.readFileSync(path.join(privateDir, ROTATION_NOTE), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return;
    note = {};
  }
  throw keyFailure(`[vault] A key change was stopped half way (${ROTATION_NOTE} in ${privateDir}${note && note.stage ? `, at ${note.stage}` : ''}). `
    + 'Run npm run keys:rotate -- finish to complete it, then start again.');
}

const typedKeys = (settings) => MADE_KEYS.filter((name) => suites.isTyped(settings.secret(name)));

function tellUnusableKey(settings, log) {
  const { keyProblem: problemOf, KEY_NAME } = require('./admissions');
  const raw = settings.secret(KEY_NAME);
  if (raw && problemOf(raw)) log.warn(`[vault] ${KEY_NAME} is not a key made of 32 random bytes, so nothing is encrypted with it and admissions stay off. .env.example shows how to make one`);
}

function readyTypedKeys(settings, log) {
  const typed = typedKeys(settings);
  if (!typed.length) return;
  try {
    suites.keepSalts(settings, SALTED_KEYS);
  } catch (err) {
    log.warn(`[vault] could not keep the salt of a typed key (${err.code || err.message}); a new one is used until the next start, and older data still opens`);
  }
  log.warn(`[vault] ${typed.join(', ')}: not 32 random bytes, so it looks typed by hand and could be guessed. New data uses a slower key made from it with scrypt; data from before still opens. `
    + 'Replace it with a random key: npm run keys:rotate');
}

async function startKeys({ settings, db, uploadsDir = '', log = console }) {
  settingsRef = settings;
  refuseUnfinishedRotation(settings.privateDir);
  try {
    suites.chosen('cipher');
    suites.chosen('mac');
  } catch (err) {
    throw keyFailure(`[vault] ${err.message}. Nothing was changed. Put it right in .env and start again.`);
  }
  readyTypedKeys(settings, log);
  tellUnusableKey(settings, log);
  for (const kind of ['files', 'twoFactor']) {
    const name = KEY_NAMES[kind];
    const check = await storedCheck(db, settings, kind);
    const sample = check ? null : kind === 'files' ? sealedFile(uploadsDir) : await sealedSecret(db);
    let raw = settings.secret(name);
    if (!raw) {
      if (check || sample) {
        throw keyFailure(`[vault] ${name} is missing from the private secrets (secrets.env), but ${SEALED_DATA[kind]} encrypted with it exist. No new key was made and nothing was changed. `
          + `Put the ${name} line from the backup of the private folder back into secrets.env and start again.`);
      }
      try {
        settings.setSecret(name, crypto.randomBytes(32).toString('base64url'));
        log.log(`[vault] created ${name} in the private secrets — back up the private folder`);
      } catch (err) {
        log.error(`[vault] could not create ${name} (${err.code || err.message}); set it yourself`);
        continue;
      }
      raw = settings.secret(name);
    } else if (check ? !checkMatches(raw, check) : sample && !opensWith(raw, sample)) {
      const previous = settings.secret(PREVIOUS_NAMES[kind]);
      if (!previous || !(check ? checkMatches(previous, check) : opensWith(previous, sample))) {
        throw keyFailure(`[vault] ${name} in the private secrets (secrets.env) is not the key the ${SEALED_DATA[kind]} were encrypted with. Nothing was changed. `
          + `Put the ${name} line from the backup of the private folder into secrets.env and start again.`);
      }
      log.warn(`[vault] ${name} is being replaced: data still sealed with ${PREVIOUS_NAMES[kind]} is read with it until npm run keys:rotate -- finish`);
    }
    if (!check && raw && (!sample || opensWith(raw, sample))) {
      try {
        await saveCheck(db, settings, checkValue(raw), kind);
      } catch (err) {
        log.warn(`[vault] could not keep the check value of ${name}: ${err.message}`);
      }
    }
  }
}

async function recordsSealed({ db, settings }) {
  return Boolean(await storedCheck(db, settings) || await sealedSample(db));
}

async function startRecordsKey({ settings, db, log = console }) {
  const name = KEY_NAMES.records;
  settingsRef = settings;
  const check = await storedCheck(db, settings);
  recordsState = { check, sample: check ? '' : await sealedSample(db), seen: null };
  if (!settings.secret(name)) {
    if (check || recordsState.sample) {
      log.error(`[vault] ${name} is missing, but student records sealed with it exist: no new key is made. Put the ${name} line from the backup of the private folder into secrets.env and restart; until then student records cannot be read or changed`);
      return 'missing';
    }
    try {
      settings.setSecret(name, crypto.randomBytes(32).toString('base64url'));
      log.log(`[vault] created ${name} in the private secrets — back up the private folder`);
    } catch (err) {
      log.error(`[vault] could not create ${name} (${err.code || err.message}); set it yourself — until then student records are refused`);
      return 'missing';
    }
  }
  if (keyProblem('records')) {
    log.error(`[vault] ${name} is not the key the student records were sealed with: every record change is refused (records_key_mismatch). Stop the server, put the ${name} line from the backup of the private folder into secrets.env and start again; the rest of the site keeps working`);
    return 'mismatch';
  }
  if (!check && (!recordsState.sample || opensWith(settings.secret(name), recordsState.sample))) {
    const value = checkValue(settings.secret(name));
    try {
      await saveCheck(db, settings, value);
      recordsState = { check: value, sample: '', seen: null };
    } catch (err) {
      log.warn(`[vault] could not keep the check value of ${name}: ${err.message}`);
    }
  }
  return 'ok';
}

module.exports = {
  initVault, startKeys, startRecordsKey, recordsSealed, seal, open, sealText, openText, isSealed, KEY_NAMES, openTextWithKey, openWithKey, sealWithKey, hasKey, keyedDigest, keyProblem, checkValue, checkMatches,
  PREVIOUS_NAMES, ROTATION_NOTE, useSecrets, keyFromRaw, openBuffer, sealBuffer, digestWith, digestFits, keyedDigestFits, startsSealed, typedKeys, SALTED_KEYS, storedCheck, refuseUnfinishedRotation,
  MADE_KEYS, SEALED_ONLY, RESTORED_COMMAND, refusesPlain, plainRefused,
};
