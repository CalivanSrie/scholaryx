// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const testFiles = require('../lib/test-files');

const newKey = () => crypto.randomBytes(32).toString('base64url');
const digest = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const MARK = Buffer.from('SCXE1');
const NAME = 'secret-diagnosis';
const OLD_AT = '2026-01-02T03:04:05.000Z';

async function inFolder(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sealed-files-'));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
}

const useKeys = (keys) => require('../../server/lib/vault').useSecrets({ secret: (n) => keys[n] || '' });

function storesOf(uploads) {
  const hand = require('../../server/lib/assignments/files').createFileArea(uploads);
  const photo = require('../../server/lib/issues/files').createFileArea(uploads);
  const { createFileStore } = require('../../server/lib/integrity/files');
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'lib', 'thesis', 'index.js'), 'utf8');
  const options = /createFileStore\(uploads\.dir, 'thesis', (\{[^}]*\})\)/.exec(source);
  assert.ok(options,'the thesis system makes its store the known way');
  const thesis = createFileStore(uploads, 'thesis', require('node:vm').runInNewContext(`(${options[1]})`));
  return { hand, photo, thesis };
}

const KINDS = [
  { key: 'hand', bytes: testFiles.DOCX.ok, save: (s, b) => s.hand.save('sec-1', 'person-1', b, `${NAME}.docx`), read: (s, id) => s.hand.read('sec-1', 'person-1', id) },
  { key: 'photo', bytes: testFiles.WEBP.lossy, save: (s, b) => s.photo.save('person-1', b, `${NAME}.webp`), read: (s, id) => s.photo.read('person-1', id) },
  { key: 'thesis', bytes: testFiles.PDF.ok, save: (s, b) => s.thesis.save('64000001', b), read: (s, id) => s.thesis.read('64000001', id) },
];

function writeOlder(uploads) {
  const put = (dir, ext, bytes, sidecar) => {
    const hex = crypto.randomBytes(16).toString('hex');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${hex}.${ext}`), bytes, { mode: 0o600 });
    if (sidecar) fs.writeFileSync(path.join(dir, `${hex}.json`), JSON.stringify({ name: `${NAME}.${ext}`, size: bytes.length, ext, sha256: digest(bytes), at: OLD_AT }), { mode: 0o600 });
    return hex;
  };
  const section = Buffer.from('sec-1').toString('base64url');
  return {
    hand: `af_${put(path.join(uploads, 'step8', 'assignments', section, 'person-1'), 'docx', testFiles.DOCX.ok, true)}`,
    photo: `ip_${put(path.join(uploads, 'step9', 'issues', 'person-1'), 'webp', testFiles.WEBP.lossy, true)}`,
    thesis: `f_${put(path.join(uploads, '64000001', 'thesis'), 'pdf', testFiles.PDF.ok, false)}`,
  };
}

async function readsAll(uploads, ids, why) {
  const s = storesOf(uploads);
  for (const k of KINDS) {
    const got = await k.read(s, ids[k.key]);
    assert.ok(got && got.buffer.equals(k.bytes), `${why}: ${k.key}`);
    if (k.key !== 'thesis') assert.ok(got.name.startsWith(NAME), `${why}: ${k.key} keeps its name`);
  }
}

function allSealed(uploads, why) {
  for (const file of filesUnder(uploads)) {
    const raw = fs.readFileSync(file);
    assert.ok(raw.subarray(0, 5).equals(MARK), `${why}: ${path.relative(uploads, file)}`);
    assert.ok(!raw.includes(NAME), `${why}: a file name can be read on the disk`);
  }
}

function scriptRunner(root, tmp, uploads, privateDir) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && k !== 'NODE_ENV'));
  const env = {
    ...base, NODE_ENV: 'development', SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: uploads, SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
  };
  return (script, ...args) => {
    const r = spawnSync(process.execPath, [path.join('scripts', script), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
}

function writeKeys(privateDir, keys) {
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(privateDir, 'secrets.env'), Object.entries(keys).map(([k, v]) => `${k}="${v}"\n`).join(''), { mode: 0o600 });
}

function readKeys(privateDir) {
  return Object.fromEntries([...fs.readFileSync(path.join(privateDir, 'secrets.env'), 'utf8').matchAll(/^(\w+)="?([^"\n]*)"?$/gm)].map((m) => [m[1], m[2]]));
}

async function sealedFileChecks({ check, root }) {
  const vault = require('../../server/lib/vault');

  await check('sealed files: assignment hand-ins, problem-report photos and thesis files are stored encrypted with their names, open unchanged, and are refused without the key', () => inFolder(async (tmp) => {
    useKeys({ SCX_RECORDS_KEY: newKey() });
    const s = storesOf(tmp);
    const ids = {};
    for (const k of KINDS) ids[k.key] = (await k.save(s, k.bytes)).id;
    assert.equal(filesUnder(tmp).length, 5);
    allSealed(tmp, 'a new file');
    await readsAll(tmp, ids, 'a new file opens');
    const [listed] = await s.photo.list('person-1');
    assert.deepEqual([listed.id, listed.size], [ids.photo, testFiles.WEBP.lossy.length]);

    const before = filesUnder(tmp);
    useKeys({});
    for (const k of KINDS) await assert.rejects(k.save(s, k.bytes), (err) => err.status === 503 && /key_missing$/.test(err.code || err.message), k.key);
    assert.deepEqual(filesUnder(tmp), before, 'a refused file leaves nothing behind');
    useKeys({ SCX_RECORDS_KEY: newKey() });
    for (const k of KINDS) assert.equal(await k.read(s, ids[k.key]), null, `${k.key} never opens with another key`);
  }));

  await check('sealed files: files from before still open, are encrypted in place without losing any, a stopped run goes on, and a file that changed is left alone and named', () => inFolder(async (tmp) => {
    const { sealOlderFiles, TMP_SUFFIX } = require('../../server/lib/sealed-files');
    useKeys({ SCX_RECORDS_KEY: newKey() });
    const ids = writeOlder(tmp);
    await readsAll(tmp, ids, 'an older file opens');
    const photo = filesUnder(tmp).find((f) => f.endsWith('.webp'));
    fs.writeFileSync(photo, vault.seal('records', fs.readFileSync(photo)));
    fs.writeFileSync(`${photo}${TMP_SUFFIX}`, 'half');
    await readsAll(tmp, ids, 'stopped between a file and its name');
    const first = await sealOlderFiles(tmp);
    assert.deepEqual([first.sealed, first.already, first.problems], [4, 1, []]);
    assert.equal(filesUnder(tmp).length, 5, 'the half-written copy is gone');
    allSealed(tmp, 'after the change');
    await readsAll(tmp, ids, 'after the change');
    assert.deepEqual(await sealOlderFiles(tmp), { sealed: 0, already: 5, problems: [] });

    const other = path.join(tmp, 'other');
    const bad = writeOlder(other);
    const hand = filesUnder(other).find((f) => f.endsWith('.docx'));
    fs.appendFileSync(hand, 'x');
    const changed = fs.readFileSync(hand);
    const r = await sealOlderFiles(other);
    assert.deepEqual(r.problems.map((p) => p.file), [path.relative(other, hand).split(path.sep).join('/')]);
    assert.ok(fs.readFileSync(hand).equals(changed), 'a changed file is not touched');
    assert.equal(await storesOf(other).hand.read('sec-1', 'person-1', bad.hand), null);

    const stuck = path.join(tmp, 'stuck');
    writeOlder(stuck);
    const bytes = filesUnder(stuck).map((f) => digest(fs.readFileSync(f)));
    useKeys({});
    const none = await sealOlderFiles(stuck);
    assert.equal(none.sealed, 0);
    assert.ok(none.problems.length === 5 && none.problems.every((p) => p.reason === 'records_key_missing'));
    assert.deepEqual(filesUnder(stuck).map((f) => digest(fs.readFileSync(f))), bytes, 'without the key nothing changes');
  }));

  await check('sealed files: unused files, older and encrypted alike, are still found with their age and removed with their name', () => inFolder(async (tmp) => {
    useKeys({ SCX_RECORDS_KEY: newKey() });
    const ids = writeOlder(tmp);
    const s = storesOf(tmp);
    const fresh = await s.hand.save('sec-1', 'person-1', testFiles.PDF.ok, 'new.pdf');
    const hands = await s.hand.list('sec-1', 'person-1');
    assert.deepEqual(hands.map((f) => f.id).sort(), [ids.hand, fresh.id].sort());
    assert.equal(hands.find((f) => f.id === ids.hand).at, OLD_AT);
    assert.ok(Date.parse(hands.find((f) => f.id === fresh.id).at) > Date.parse(OLD_AT));
    for (const f of hands) assert.equal(await s.hand.remove('sec-1', 'person-1', f.id), true);
    assert.equal(await s.photo.remove('person-1', ids.photo), true);
    assert.deepEqual(filesUnder(tmp).map((f) => path.extname(f)), ['.pdf'], 'only the thesis is left');
  }));

  await check('sealed files: uploads:organize encrypts older files, keys:rotate seals them again and does not finish before it has, and a copy of the uploads and the private folder opens them', () => inFolder(async (tmp) => {
    const uploads = path.join(tmp, 'uploads');
    const privateDir = path.join(tmp, 'private');
    const old = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey() };
    const run = scriptRunner(root, tmp, uploads, privateDir);
    const ids = writeOlder(uploads);
    writeKeys(privateDir, old);
    const early = run('organize-uploads.js');
    assert.equal(early.code, 1, early.out);
    assert.match(early.out, /There is no SCX_RECORDS_KEY/);
    old.SCX_RECORDS_KEY = newKey();
    writeKeys(privateDir, old);
    const done = run('organize-uploads.js');
    assert.equal(done.code, 0, done.out);
    assert.match(done.out, /Encrypted 5 file\(s\)/);
    allSealed(uploads, 'uploads:organize');
    useKeys(old);
    await readsAll(uploads, ids, 'after uploads:organize');

    assert.equal(run('rotate-keys.js', 'start', '--kind', 'records').code, 0);
    const refused = run('rotate-keys.js', 'finish');
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /still sealed with an old key \(.*SCX_RECORDS_KEY [5-9]/);
    useKeys(readKeys(privateDir));
    await readsAll(uploads, ids, 'while the key is being replaced');
    assert.equal(run('rotate-keys.js', 'run').code, 0);
    const end = run('rotate-keys.js', 'finish');
    assert.equal(end.code, 0, end.out);
    const now = readKeys(privateDir);
    assert.ok(now.SCX_RECORDS_KEY !== old.SCX_RECORDS_KEY && !now.SCX_RECORDS_KEY_PREVIOUS);

    const saved = path.join(tmp, 'saved');
    fs.cpSync(uploads, path.join(saved, 'uploads'), { recursive: true });
    fs.cpSync(privateDir, path.join(saved, 'private'), { recursive: true });
    fs.rmSync(uploads, { recursive: true, force: true });
    fs.rmSync(privateDir, { recursive: true, force: true });
    fs.cpSync(path.join(saved, 'uploads'), uploads, { recursive: true });
    fs.cpSync(path.join(saved, 'private'), privateDir, { recursive: true });
    useKeys(readKeys(privateDir));
    await readsAll(uploads, ids, 'put back from a copy, with the new key alone');
    useKeys(old);
    assert.equal(await storesOf(uploads).hand.read('sec-1', 'person-1', ids.hand), null, 'the old key opens nothing any more');
  }));
}

module.exports = { sealedFileChecks };
