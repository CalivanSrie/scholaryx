// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function inFolder(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-key-strength-'));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const codeOf = (p) => p.then(() => 'ok', (err) => err.code || err.message);

async function backupFileChecks({ check }) {
  await check('key strength: every backup file has a key of its own, made with HKDF-SHA256 from the backup key and 32 random bytes in the file, so no two files share a nonce under one key', () => inFolder(async (tmp) => {
    const C = require('../../server/lib/backups/crypt');
    const key = crypto.randomBytes(32);
    const text = 'the same text twice';
    fs.writeFileSync(path.join(tmp, 'plain'), text);
    const files = [];
    for (const name of ['a', 'b']) {
      await C.encryptFile(path.join(tmp, 'plain'), path.join(tmp, name), key);
      files.push(fs.readFileSync(path.join(tmp, name)));
    }
    const salts = files.map((raw) => {
      assert.equal(raw.subarray(0, 4).toString('latin1'), 'SCXB');
      assert.deepEqual([raw[4], raw[5]], [2, 1], 'version 2, cipher 1');
      const salt = raw.subarray(10, 42);
      const own = Buffer.from(crypto.hkdfSync('sha256', key, salt, 'scholaryx backup v2 aes-256-gcm', 32));
      const nonce = Buffer.alloc(12);
      nonce[11] = 1;
      const length = raw.readUInt32BE(42);
      const d = crypto.createDecipheriv('aes-256-gcm', own, nonce);
      d.setAAD(raw.subarray(0, 42));
      d.setAuthTag(raw.subarray(46 + length));
      assert.equal(Buffer.concat([d.update(raw.subarray(46, 46 + length)), d.final()]).toString(), text);
      return salt.toString('hex');
    });
    assert.notEqual(salts[0], salts[1]);
    const swapped = Buffer.from(files[0]);
    files[1].copy(swapped, 10, 10, 42);
    const other = Buffer.from(files[0]);
    other[5] = 9;
    for (const [name, raw] of [['swapped', swapped], ['other', other]]) {
      fs.writeFileSync(path.join(tmp, name), raw);
      assert.equal(await codeOf(C.decryptFile(path.join(tmp, name), path.join(tmp, `${name}-open`), key)), 'decrypt_failed', name);
    }
  }));
}

async function jsonDb(root, tmp) {
  return require('../../server/db').createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: path.join(root, 'scripts', 'fixtures', 'seed.json') } }, { root });
}

const quiet = { log() {}, warn() {}, error() {} };

async function backupCodeChecks({ check, root }) {
  const totp = require('../../server/lib/totp');

  await check('key strength: backup codes are kept with scrypt at the settings of passwords (N 2^15, r 8, p 3), written in the hash itself', async () => {
    const { PASSWORD_HASH_PARAMS: P } = require('../../server/lib/password');
    const { codes, hashes } = await totp.newBackupCodes(2);
    const [name, cost, salt, hash] = hashes[1].split('$');
    assert.deepEqual([name, cost], ['scrypt', `${P.N}:${P.r}:${P.p}`]);
    assert.ok(Buffer.from(salt, 'base64url').length >= 16);
    const mine = crypto.scryptSync(codes[1].replace('-', ''), salt, 32, { N: P.N, r: P.r, p: P.p, maxmem: 64 * 1024 * 1024 });
    assert.equal(hash, mine.toString('base64url'));
  });

  await check('key strength: backup codes kept with SHA-256 or a weaker scrypt are wrapped in the strong one at the start of the server: nothing weak is left, every code works once, a wrong one does not, and a second start changes nothing', () => inFolder(async (tmp) => {
    const { startSealUpgrade, strengthenBackupCodes } = require('../../server/lib/seal-upgrade');
    const { createCodeCheck } = require('../../server/lib/second-step');
    const db = await jsonDb(root, tmp);
    const plain = totp.backupCodes(2);
    const salt = crypto.randomBytes(16).toString('base64url');
    const weakCode = 'abcd-2345';
    const weak = `scrypt$16384$${salt}$${crypto.scryptSync('abcd2345', salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64url')}`;
    const strong = await totp.newBackupCodes(1);
    const user = await db.createUser({ studentId: 'codes-1', email: 'codes-1@example.org', name: 'Codes', faculty: '', passwordHash: 'x', role: 'student' });
    await db.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', backup: [...plain.hashes, weak, ...strong.hashes] } });
    await startSealUpgrade({ db, log: quiet }).done;
    const stored = (await db.findUserById(user.id)).twoFactor.backup;
    assert.equal(stored.length, 4);
    assert.ok(stored.every((h) => /^scrypt\$32768:8:3\$/.test(h)), 'every entry has the strong settings');
    assert.equal(stored[3], strong.hashes[0], 'a strong one is left alone');
    for (const h of [...plain.hashes, weak.split('$')[3]]) assert.ok(!JSON.stringify(stored).includes(h), 'the weak hash is gone');
    assert.equal(await totp.matchBackupCode(plain.hashes[0], stored), null, 'the old hash is not a code');
    const checker = createCodeCheck(db, { openSecret: () => totp.newSecret() });
    for (const code of [plain.codes[1], weakCode, strong.codes[0], plain.codes[0]]) {
      assert.equal((await checker.use(user, code)).used, 'backup', code);
      assert.equal((await checker.use(user, code)).used, null, 'only once');
    }
    await db.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', backup: stored } });
    assert.deepEqual(await strengthenBackupCodes(db, { log: quiet }), { changed: 0, left: 0 });
    assert.deepEqual((await db.findUserById(user.id)).twoFactor.backup, stored);
    if (typeof db.close === 'function') await db.close();
  }));

  await check('key strength: wrapping old backup codes never undoes a change made meanwhile, and leaves two hashes at a time to sign-ins', () => inFolder(async (tmp) => {
    const { strengthenBackupCodes } = require('../../server/lib/seal-upgrade');
    const db = await jsonDb(root, tmp);
    const { codes, hashes } = totp.backupCodes(3);
    const user = await db.createUser({ studentId: 'codes-2', email: 'codes-2@example.org', name: 'Codes', faculty: '', passwordHash: 'x', role: 'student' });
    await db.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', backup: hashes } });
    const real = crypto.scrypt;
    let calls = 0;
    let inside = 0;
    let most = 0;
    crypto.scrypt = (text, salt, length, options, done) => {
      calls += 1;
      inside += 1;
      most = Math.max(most, inside);
      const used = calls === 2 ? db.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', backup: hashes.slice(1) } }) : Promise.resolve();
      used.then(() => real(text, salt, length, options, (...args) => {
        inside -= 1;
        done(...args);
      }));
    };
    try {
      assert.equal((await strengthenBackupCodes(db, { log: quiet })).changed, 1);
    } finally {
      crypto.scrypt = real;
    }
    assert.equal(most, 1, 'one at a time');
    const stored = (await db.findUserById(user.id)).twoFactor.backup;
    assert.equal(stored.length, 2, 'the code used meanwhile stays used');
    assert.equal(await totp.matchBackupCode(codes[0], stored), null);
    assert.equal(await totp.matchBackupCode(codes[2], stored), stored[1]);
    if (typeof db.close === 'function') await db.close();
  }));
}

const madeKey = () => crypto.randomBytes(32).toString('base64url');
const LIB = path.join(__dirname, '..', '..', 'server', 'lib');

function restartedVault() {
  const files = ['vault.js', 'crypto-suites.js'].map((name) => path.join(LIB, name));
  const kept = files.map((f) => require.cache[f]);
  for (const f of files) delete require.cache[f];
  const vault = require('../../server/lib/vault');
  files.forEach((f, i) => {
    if (kept[i]) require.cache[f] = kept[i];
    else delete require.cache[f];
  });
  return vault;
}

function settingsWith(secrets, overrides = {}) {
  let kept = structuredClone(overrides);
  return {
    privateDir: '', secret: (name) => secrets[name] || '', setSecret(name, value) { secrets[name] = value; }, get: () => structuredClone(kept),
    getOverrides: () => structuredClone(kept), saveOverrides(next) { kept = structuredClone(next); },
  };
}

async function withEnv(values, fn) {
  const before = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function typedKeyChecks({ check, root }) {
  await check('key strength: a key typed by hand is slowed down with scrypt and a salt before it seals anything new, the server says so at start, and the same data opens after a restart', () => inFolder(async (tmp) => {
    const typed = 'my own passphrase, not a key';
    const secrets = { SCX_FILES_KEY: typed, SCX_2FA_KEY: `${typed} 2`, SCX_RECORDS_KEY: madeKey(), SCX_SIGNING_KEY: madeKey() };
    const settings = settingsWith(secrets);
    let vault = restartedVault();
    const db = await jsonDb(root, tmp);
    const said = [];
    const log = { log() {}, error() {}, warn: (line) => said.push(line) };
    await vault.startKeys({ settings, db, log });
    const line = said.find((l) => /typed by hand/.test(l)) || '';
    assert.match(line, /SCX_FILES_KEY, SCX_2FA_KEY:/, 'names the typed keys only');
    assert.ok(!line.includes(typed), 'never the key');
    const one = vault.seal('files', Buffer.from('new data'));
    const two = vault.seal('files', Buffer.from('new data'));
    assert.equal(one.subarray(0, 5).toString(), 'SCXE9');
    assert.deepEqual([one[5], one[6]], [1, 2], 'cipher 1, key made with scrypt');
    const salt = one.subarray(7, 23);
    assert.ok(two.subarray(7, 23).equals(salt), 'one salt for the installation');
    assert.ok(!two.subarray(23, 35).equals(one.subarray(23, 35)), 'a new nonce each time');
    const own = crypto.scryptSync(typed, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    const d = crypto.createDecipheriv('aes-256-gcm', own, one.subarray(23, 35));
    d.setAAD(one.subarray(0, 35));
    d.setAuthTag(one.subarray(35, 51));
    assert.equal(Buffer.concat([d.update(one.subarray(51)), d.final()]).toString(), 'new data');
    assert.throws(() => vault.openBuffer(crypto.hash('sha256', typed, 'buffer'), one), 'the quick key of before does not open it');
    vault = restartedVault();
    await vault.startKeys({ settings, db, log });
    assert.equal(vault.open('files', one).toString(), 'new data');
    assert.ok(vault.seal('files', Buffer.from('later')).subarray(7, 23).equals(salt), 'the same salt after a restart');
    vault = restartedVault();
    vault.useSecrets(settingsWith({ ...secrets }));
    assert.equal(vault.open('files', one).toString(), 'new data', 'the salt is in the data, so losing the settings loses nothing');
    vault.useSecrets(settingsWith({ ...secrets, SCX_FILES_KEY: `${typed}!` }));
    assert.throws(() => vault.open('files', one), 'another passphrase');
    if (typeof db.close === 'function') await db.close();
  }));

  await check('key strength: signatures, grade approvals and the match of waiting record changes made with a typed key use the slowed-down key too', () => {
    const typed = 'my own passphrase, not a key';
    const signing = require('../../server/lib/signing');
    const digest = require('../../server/lib/grades/digest');
    const S = require('../../server/lib/records/store');
    const vault = require('../../server/lib/vault');
    signing.initSigning({ secret: () => typed, setSecret() {} });
    const signed = signing.answer('r1', { id: 's1', userId: 't1' }, { decision: 'signed', note: 'ok', files: [] });
    const about = { sectionId: 'c1', round: 1, digest: 'a'.repeat(64), step: 'submit', by: 't1', at: '2026-01-01T00:00:00.000Z' };
    const sheet = { ...about, seal: digest.sealOf(typed, about) };
    vault.useSecrets({ secret: () => typed, setSecret() {} });
    const hash = S.hashOf('u1', { a: 1 }, ['a']);
    for (const seal of [signed.seal, sheet.seal, hash]) assert.match(seal, /^m1\.[\w-]{22}\.[\w-]{43}$/);
    assert.deepEqual(signing.describe('r1', [signed, { ...signed, note: 'no' }], []).map((s) => s.sealOk), [true, false]);
    assert.equal(digest.sealOk(typed, sheet, about), true);
    assert.equal(digest.sealOk(typed, { ...sheet, by: 'x' }, about), false);
    assert.equal(digest.sealOk(`${typed}!`, sheet, about), false);
    assert.equal(S.hashFits('u1', { a: 1 }, ['a'], hash), true);
    assert.equal(S.hashFits('u1', { a: 2 }, ['a'], hash), false);
    signing.initSigning({ secret: () => madeKey(), setSecret() {} });
  });
}

const NODE = process.execPath;
const SALT_OF_START = `
const { createSettings } = require('./server/lib/settings');
const vault = require('./server/lib/vault');
const dir = process.argv[1];
const settings = createSettings({ appConfig: {}, envState: { dir, file: require('node:path').join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
settings.follow();
vault.startKeys({ settings, db: null, log: { log() {}, warn() {}, error() {} } }).then(() => {
  const salts = ['files', 'twoFactor', 'records'].map((kind) => vault.seal(kind, Buffer.from('x')).subarray(7, 23).toString('base64url'));
  process.stdout.write(JSON.stringify(salts));
  process.exit(0);
}, (err) => {
  console.error(err);
  process.exit(1);
});`;

function startsIn(root, dir, keys) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_'))), SCX_NO_DOTENV: '1', ...keys };
    const child = spawn(NODE, ['-e', SALT_OF_START, dir], { cwd: root, env, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err.slice(-800)))));
  });
}

async function saltChecks({ check, root }) {
  const TYPED = { SCX_FILES_KEY: 'typed one', SCX_2FA_KEY: 'typed two', SCX_RECORDS_KEY: 'typed three', SCX_SIGNING_KEY: 'typed four' };

  await check('key strength: every typed key keeps its one salt over a restart, and so does the one before it while it is being replaced, so nothing new brings another slow key', async () => {
    const settings = settingsWith({ ...TYPED, SCX_RECORDS_KEY_PREVIOUS: 'typed three before' });
    const saltsOfStart = async () => {
      const vault = restartedVault();
      await vault.startKeys({ settings, db: null, log: quiet });
      const seals = ['files', 'twoFactor', 'records'].map((kind) => vault.seal(kind, Buffer.from('x')).subarray(7, 23).toString('base64url'));
      const digests = [vault.keyedDigest('records', 'waiting change'), vault.digestWith(TYPED.SCX_SIGNING_KEY, 'signature')].map((v) => v.split('.')[1]);
      return [...seals, ...digests];
    };
    const first = await saltsOfStart();
    assert.ok(first.every((s) => /^[\w-]{22}$/.test(s)), JSON.stringify(first));
    assert.deepEqual(await saltsOfStart(), first);
    assert.deepEqual(await saltsOfStart(), first);
    assert.deepEqual(Object.keys(settings.getOverrides().keySalts).sort(), Object.keys(TYPED).sort());
  });

  await check('key strength: several server processes that start together with typed keys settle on one salt for each key', () => inFolder(async (tmp) => {
    const dir = path.join(tmp, 'private');
    fs.mkdirSync(dir, { mode: 0o700 });
    const all = await Promise.all(Array.from({ length: 3 }, () => startsIn(root, dir, TYPED)));
    for (const salts of all) assert.deepEqual(salts, all[0]);
    assert.deepEqual(await startsIn(root, dir, TYPED), all[0], 'and one that starts later');
    const kept = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).keySalts;
    assert.deepEqual([kept.SCX_FILES_KEY, kept.SCX_2FA_KEY, kept.SCX_RECORDS_KEY], all[0]);
  }));

  await check('key strength: an admissions key typed by hand seals nothing (admissions stay off), and the start says so without showing it', async () => {
    const typed = 'my own passphrase, not a key';
    const vault = restartedVault();
    const said = [];
    const secrets = { SCX_FILES_KEY: madeKey(), SCX_2FA_KEY: madeKey(), SCX_ADMISSIONS_KEY: typed };
    await vault.startKeys({ settings: settingsWith(secrets), db: null, log: { ...quiet, warn: (line) => said.push(line) } });
    assert.equal(said.filter((l) => l.includes('SCX_ADMISSIONS_KEY')).length, 1);
    assert.ok(!said.join().includes(typed));
    const gate = require('../../server/lib/admissions').forCtx({ settings: { secret: (n) => secrets[n] || '' }, admissionsDb: null, features: { on: () => true } });
    assert.equal(gate.keyState(), 'bad');
    assert.throws(() => gate.seal('x'));
    assert.throws(() => vault.sealWithKey(typed, Buffer.from('x')));
    said.length = 0;
    await restartedVault().startKeys({ settings: settingsWith({ ...secrets, SCX_ADMISSIONS_KEY: madeKey() }), db: null, log: { ...quiet, warn: (line) => said.push(line) } });
    assert.deepEqual(said, []);
  });

  await check('key strength: replacing keys by hand with typed ones keeps the salt the server uses afterwards, and a typed admissions key is refused before anything is sealed with it', () => inFolder(async (tmp) => {
    const { spawnSync } = require('node:child_process');
    const vault = require('../../server/lib/vault');
    const dir = path.join(tmp, 'private');
    const uploads = path.join(tmp, 'uploads');
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.mkdirSync(uploads);
    const before = madeKey();
    fs.writeFileSync(path.join(uploads, 'a'.repeat(32)), vault.sealWithKey(before, Buffer.from('a file')));
    const admissionsFile = path.join(tmp, 'admissions.json');
    const admissionsBefore = madeKey();
    fs.writeFileSync(admissionsFile, JSON.stringify({ applicants: [{ id: 'x', sealed: vault.sealWithKey(admissionsBefore, Buffer.from('{}')).toString('base64') }] }));
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && !/^npm_config_/i.test(k))),
      SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: dir, SCX_UPLOAD_DIR: uploads, SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
      SCX_ADMISSIONS_JSON_FILE: admissionsFile, SCX_FILES_KEY: TYPED.SCX_FILES_KEY, SCX_FILES_KEY_PREVIOUS: before,
    };
    const run = (more = {}) => {
      const r = spawnSync(NODE, ['scripts/rotate-keys.js', 'run'], { cwd: root, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const kept = fs.readFileSync(admissionsFile, 'utf8');
    const refused = run({ SCX_ADMISSIONS_KEY: 'typed admissions key', SCX_ADMISSIONS_KEY_PREVIOUS: admissionsBefore });
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /SCX_ADMISSIONS_KEY is not a key made of 32 random bytes/);
    assert.equal(fs.readFileSync(admissionsFile, 'utf8'), kept);
    const did = run();
    assert.equal(did.code, 0, did.out);
    const sealed = fs.readFileSync(path.join(uploads, 'a'.repeat(32)));
    assert.equal(sealed.subarray(0, 5).toString(), 'SCXE9');
    const [salt] = await startsIn(root, dir, TYPED);
    assert.equal(sealed.subarray(7, 23).toString('base64url'), salt);
  }));
}

async function keyAgeChecks({ check, root }) {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.parse('2027-01-01T00:00:00Z');

  await check('key age: the server notes when it first saw each key without keeping the key, starts over when a key changes, and names keys older than 2 years in its log', () => inFolder(async (tmp) => {
    const { noteKeyDates } = require('../../server/lib/key-ages');
    const typed = 'my own passphrase, not a key';
    const secrets = { SCX_FILES_KEY: madeKey(), SCX_2FA_KEY: madeKey(), SCX_RECORDS_KEY: madeKey(), SCX_SIGNING_KEY: typed, SCX_AUDIT_KEY: madeKey(), SCX_BACKUP_KEY: madeKey() };
    const settings = settingsWith(secrets);
    const vault = require('../../server/lib/vault');
    const db = await jsonDb(root, tmp);
    const earlier = new Date(NOW - 100 * DAY).toISOString();
    await db.addVaultCheck({ name: 'files', check: vault.checkValue(secrets.SCX_FILES_KEY), at: earlier });
    await db.addVaultCheck({ name: 'records', check: vault.checkValue(madeKey()), at: earlier });
    const said = [];
    const log = { ...quiet, warn: (line) => said.push(line) };
    const dates = () => settings.getOverrides().keyDates;
    await noteKeyDates({ settings, db, now: NOW, log });
    assert.deepEqual(Object.keys(dates()).sort(), Object.keys(secrets).sort());
    assert.equal(dates().SCX_FILES_KEY.since, earlier, 'an installation from before counts from what is known');
    assert.equal(dates().SCX_RECORDS_KEY.since, new Date(NOW).toISOString(), 'the date of another key is not taken');
    for (const raw of Object.values(secrets)) assert.ok(!JSON.stringify(dates()).includes(raw));
    assert.ok(!JSON.stringify(dates()).includes(crypto.hash('sha256', typed, 'base64url')), 'a typed key is kept only as a slow hash');
    const first = structuredClone(dates());
    await noteKeyDates({ settings, db, now: NOW + 600 * DAY, log });
    assert.deepEqual(dates(), first);
    assert.deepEqual(said, []);
    await noteKeyDates({ settings, db, now: NOW + 640 * DAY, log });
    assert.equal(said.length, 1);
    assert.match(said[0], /SCX_FILES_KEY \(740 days\)\. .*keys:rotate -- start/);
    assert.ok(!said[0].includes('SCX_2FA_KEY'));
    secrets.SCX_FILES_KEY = madeKey();
    secrets.SCX_SIGNING_KEY = madeKey();
    said.length = 0;
    await noteKeyDates({ settings, db, now: NOW + 731 * DAY, log });
    assert.equal(dates().SCX_FILES_KEY.since, new Date(NOW + 731 * DAY).toISOString());
    assert.equal(dates().SCX_SIGNING_KEY.since, new Date(NOW + 731 * DAY).toISOString());
    assert.match(said[0], /SCX_2FA_KEY.*SCX_AUDIT_KEY.*SCX_BACKUP_KEY/);
    assert.match(said[0], /--kind audit.*SCX_BACKUP_KEY: set a new one and keep the old one/);
    if (typeof db.close === 'function') await db.close();
  }));

  await check('key age: the readiness list (security:check and System health) names keys older than 2 years and keys typed by hand, never their values', () => {
    const { checkReadiness } = require('../../server/lib/readiness');
    const at = (days) => new Date(NOW - days * DAY).toISOString();
    const typed = 'my own passphrase, not a key';
    const env = { SCX_FILES_KEY: madeKey(), SCX_2FA_KEY: typed, SCX_BACKUP_KEY: madeKey() };
    const items = (keyDates) => checkReadiness({
      config: { root, app: {}, database: { adapter: 'postgres' } }, settings: { get: () => ({ ...(keyDates ? { keyDates } : {}) }) }, env, paths: { privateDir: os.tmpdir(), uploads: os.tmpdir() }, now: NOW, look: () => [],
    });
    const find = (list, id) => list.find((i) => i.id === id);
    const old = items({ SCX_FILES_KEY: { since: at(731) }, SCX_2FA_KEY: { since: at(729) }, SCX_ADMISSIONS_KEY: { since: at(900) }, SCX_BACKUP_KEY: { since: at(800) } });
    assert.deepEqual([find(old, 'key-age').state, find(old, 'key-age').code, find(old, 'key-age').data], ['warn', 'keys_old', { n: 2, names: 'SCX_FILES_KEY, SCX_BACKUP_KEY' }]);
    assert.deepEqual([find(old, 'typed-keys').state, find(old, 'typed-keys').data], ['warn', { n: 1, names: 'SCX_2FA_KEY' }]);
    for (const raw of Object.values(env)) assert.ok(!JSON.stringify(old).includes(raw));
    assert.equal(find(items({ SCX_FILES_KEY: { since: at(1) } }), 'key-age').state, 'ok');
    assert.equal(find(items(null), 'key-age').state, 'confirm');
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const key of ['ready.keys_undated', 'ready.keys_ok', 'ready.keys_old', 'readyHow.keys_old', 'ready.keys_typed', 'readyHow.keys_typed']) assert.ok(dict[`health.${key}`], `${lang} ${key}`);
    }
  });

  await check('key strength: a form key typed by hand signs the forms of the contact pages with the slowed-down key', () => {
    const { createMessages } = require('../../server/lib/messages');
    const { slowKey, saltOf } = require('../../server/lib/crypto-suites');
    const made = (raw) => createMessages({ db: {}, settings: { secret: () => raw, get: () => ({}) }, mail: null, siteSettings: () => ({ contact: { categories: [] }, footer: { email: [] } }) }).formToken('contact', 1767225600000).split('.')[1];
    const signed = (key) => crypto.createHmac('sha256', key).update('form|contact|1767225600000').digest('base64url').slice(0, 32);
    const typed = 'my own form key';
    assert.equal(made(typed), signed(slowKey(typed, saltOf(typed))));
    assert.notEqual(made(typed), signed(typed));
    const random = madeKey();
    assert.equal(made(random), signed(random), 'a random key signs as before');
  });
}

async function suiteChecks({ check, root }) {
  const raws = { files: madeKey(), twoFactor: madeKey(), records: madeKey() };
  const secrets = { SCX_FILES_KEY: raws.files, SCX_2FA_KEY: raws.twoFactor, SCX_RECORDS_KEY: raws.records };

  await check('key strength: the way new data is encrypted can be changed in .env (SCX_SEAL_CIPHER): each value says how it was made, so data of either kind opens under either setting, and a changed mark does not open', () => withEnv({ SCX_SEAL_CIPHER: undefined }, async () => {
    const vault = require('../../server/lib/vault');
    vault.useSecrets(settingsWith({ ...secrets }));
    const first = vault.sealText('twoFactor', 'first');
    assert.equal(Buffer.from(first, 'base64').subarray(0, 5).toString(), 'SCXE1', 'nothing changes when it is empty');
    process.env.SCX_SEAL_CIPHER = 'chacha20-poly1305';
    const second = vault.sealText('twoFactor', 'second');
    const raw = Buffer.from(second, 'base64');
    assert.equal(raw.subarray(0, 5).toString(), 'SCXE9');
    assert.deepEqual([raw[5], raw[6]], [2, 1], 'cipher 2, key made with HKDF');
    const own = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(raws.twoFactor, 'base64url'), raw.subarray(7, 23), 'scholaryx seal chacha20-poly1305', 32));
    const d = crypto.createDecipheriv('chacha20-poly1305', own, raw.subarray(23, 35), { authTagLength: 16 });
    d.setAAD(raw.subarray(0, 35), { plaintextLength: raw.length - 51 });
    d.setAuthTag(raw.subarray(35, 51));
    assert.equal(Buffer.concat([d.update(raw.subarray(51)), d.final()]).toString(), 'second');
    for (const setting of ['chacha20-poly1305', 'aes-256-gcm', '']) {
      process.env.SCX_SEAL_CIPHER = setting;
      assert.deepEqual([vault.openText('twoFactor', first), vault.openText('twoFactor', second)], ['first', 'second'], setting);
    }
    for (const at of [5, 6, 8, 30, 40, raw.length - 1]) {
      const changed = Buffer.from(raw);
      changed[at] ^= 3;
      assert.throws(() => vault.open('twoFactor', changed), `byte ${at}`);
    }
    assert.ok(vault.isSealed(raw) && !vault.isSealed(raw.subarray(0, 50)));
  }));

  await check('key strength: backups follow the same setting and open whatever it is later', () => withEnv({ SCX_SEAL_CIPHER: undefined }, () => inFolder(async (tmp) => {
    const C = require('../../server/lib/backups/crypt');
    const key = crypto.randomBytes(32);
    fs.writeFileSync(path.join(tmp, 'plain'), 'a backup');
    for (const [i, setting] of ['aes-256-gcm', 'chacha20-poly1305'].entries()) {
      process.env.SCX_SEAL_CIPHER = setting;
      await C.encryptFile(path.join(tmp, 'plain'), path.join(tmp, setting), key);
      assert.equal(fs.readFileSync(path.join(tmp, setting))[5], i + 1);
    }
    delete process.env.SCX_SEAL_CIPHER;
    for (const name of ['aes-256-gcm', 'chacha20-poly1305']) {
      await C.decryptFile(path.join(tmp, name), path.join(tmp, `${name}-open`), key);
      assert.equal(fs.readFileSync(path.join(tmp, `${name}-open`), 'utf8'), 'a backup');
    }
  })));

  await check('key strength: signatures and grade approvals can use HMAC-SHA512 (SCX_SEAL_MAC), and those of either kind stay valid under either setting', () => withEnv({ SCX_SEAL_MAC: undefined }, async () => {
    const signing = require('../../server/lib/signing');
    const digest = require('../../server/lib/grades/digest');
    const key = madeKey();
    signing.initSigning({ secret: () => key, setSecret() {} });
    const sign = (id) => signing.answer('r1', { id, userId: 't1' }, { decision: 'signed', note: '', files: [] });
    const about = { sectionId: 'c1', round: 1, digest: 'a'.repeat(64), step: 'submit', by: 't1', at: '2026-01-01T00:00:00.000Z' };
    const approve = () => ({ ...about, seal: digest.sealOf(key, about) });
    const signed = [sign('a')];
    const sheets = [approve()];
    process.env.SCX_SEAL_MAC = 'hmac-sha512';
    signed.push(sign('b'));
    sheets.push(approve());
    assert.match(signed[1].seal, /^m2\.\.[\w-]{86}$/);
    assert.match(sheets[1].seal, /^m2\.\.[\w-]{86}$/);
    for (const setting of ['hmac-sha512', 'hmac-sha256', '']) {
      process.env.SCX_SEAL_MAC = setting;
      assert.deepEqual(signing.describe('r1', [...signed, { ...signed[1], note: 'x' }], []).map((s) => s.sealOk), [true, true, false], setting);
      assert.deepEqual(sheets.map((s) => digest.sealOk(key, s, about)), [true, true], setting);
      assert.equal(digest.sealOk(key, { ...sheets[1], by: 'x' }, about), false);
    }
  }));

  await check('key strength: replacing a key seals data of every kind again (older, typed key, other cipher), in the way the setting asks for', () => withEnv({ SCX_SEAL_CIPHER: undefined }, async () => {
    const vault = require('../../server/lib/vault');
    const R = require('../../server/lib/key-rotation');
    const typed = 'my own passphrase, not a key';
    for (const before of [madeKey(), typed]) {
      const now = madeKey();
      const quick = before === typed ? crypto.hash('sha256', typed, 'buffer') : Buffer.from(before, 'base64url');
      delete process.env.SCX_SEAL_CIPHER;
      const values = [vault.sealBuffer(quick, Buffer.from('v0')), vault.sealBuffer(before, Buffer.from('v1'))];
      process.env.SCX_SEAL_CIPHER = 'chacha20-poly1305';
      values.push(vault.sealBuffer(before, Buffer.from('v2')));
      const data = { list: values.map((v) => `s1:${v.toString('base64')}`) };
      const count = R.createCount();
      const ring = R.ringFrom({ current: { files: now }, previous: { files: before } });
      const out = R.rotateJson(ring, data, count);
      assert.deepEqual([count.resealed.files, count.other, R.left(count)], [3, 0, 0]);
      vault.useSecrets(settingsWith({ SCX_FILES_KEY: now }));
      out.value.list.forEach((v, i) => {
        const raw = Buffer.from(v.slice(3), 'base64');
        assert.equal(raw[5], 2, 'the chosen cipher');
        assert.equal(vault.open('files', raw).toString(), `v${i}`);
      });
      assert.equal(R.rotateJson(ring, out.value, R.createCount()).changed, false, 'a second run changes nothing');
    }
  }));

  await check('key strength: a method that does not exist stops the start with its name and the ones that do, before anything is written', () => inFolder(async (tmp) => {
    const vault = require('../../server/lib/vault');
    const db = await jsonDb(root, tmp);
    for (const [name, wanted] of [['SCX_SEAL_CIPHER', /aes-256-gcm, chacha20-poly1305/], ['SCX_SEAL_MAC', /hmac-sha256, hmac-sha512/]]) {
      const made = {};
      await withEnv({ [name]: 'rot13' }, () => assert.rejects(vault.startKeys({ settings: settingsWith(made), db, log: quiet }), (err) => err.code === 'vault_key' && err.message.includes(name) && wanted.test(err.message)));
      assert.deepEqual(made, {}, 'no key is made');
    }
    if (typeof db.close === 'function') await db.close();
  }));
}

async function keyStrengthChecks({ check, root }) {
  await backupFileChecks({ check, root });
  await backupCodeChecks({ check, root });
  await typedKeyChecks({ check, root });
  await saltChecks({ check, root });
  await keyAgeChecks({ check, root });
  await suiteChecks({ check, root });
}

module.exports = { keyStrengthChecks };
