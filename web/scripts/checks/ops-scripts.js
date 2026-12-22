'use strict';

/**
 * The installer's scripts (npm run create-admin, reset-demo, forms, uploads:organize, demo:university) and
 * .gitignore, without a database server: each script runs on throwaway folders and a throwaway json file.
 *   - create-admin keeps the password hidden (also after a backspace), uses the server's password rules,
 *     refuses the README demo passwords, and works with answers piped in
 *   - reset-demo removes only the json file in use, and nothing with another database
 *   - forms never replaces a form already in the forms folder
 *   - uploads:organize never encrypts with a key the server does not have
 *   - demo:university never replaces a real university sign-in, and never runs on a live site
 *   - git ignores every json database copy and database dump, but keeps the demo seed
 *   - create-admin, uploads:organize and reset-demo refuse to write a json database a running server holds
 *     in memory (it would overwrite their change), and run once that server has stopped
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { PassThrough, Writable } = require('node:stream');

async function opsScriptChecks({ check, root, serverJsonFile = '' }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ops-'));
  const env = (extra) => ({ ...process.env, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(tmp, 'private'), ...extra });
  const run = (script, { args = [], input = '', extra = {} } = {}) => spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
    cwd: root, env: env(extra), input, encoding: 'utf8', timeout: 30000,
  });

  await check('ops: create-admin never draws the password, also when the line is redrawn after a backspace', async () => {
    const { createAsker } = require('../create-admin');
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => {};
    let shown = '';
    const output = new Writable({ write(c, e, cb) { shown += c.toString(); cb(); } });
    output.isTTY = true;
    output.columns = 80;
    const asker = createAsker({ input, output });
    const answer = asker.ask('Password: ', { hidden: true });
    input.write('topsecretpw1');
    input.write('\x7f');
    input.write('X\r');
    assert.equal(await answer, 'topsecretpwX');
    asker.close();
    assert.ok(shown.includes('Password: '));
    assert.ok(!/topsecret/.test(shown), 'the password was drawn on the screen');
  });

  await check('ops: create-admin uses the server password rules, refuses demo passwords, works with piped answers', async () => {
    const db = path.join(tmp, 'admin.json');
    const make = (pw, id = 'it-admin') => run('create-admin.js', { input: `${id}\nit@uni.example\nIT Admin\n${pw}\n${pw}\n`, extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: db } });
    for (const [pw, why] of [['scholaryx-admin', /demo password/], ['it-admin-2026-pass', /must not contain the ID/], ['aaaaaaaaaaaaaa', /too common/], ['short', /at least 12/]]) {
      const r = make(pw);
      assert.equal(r.status, 1, `${pw} was accepted`);
      assert.match(r.stderr, why);
    }
    const ok = make('Correct-Horse-77');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Admin account created for it@uni\.example/);
    const users = JSON.parse(fs.readFileSync(db, 'utf8')).users;
    assert.ok(users.some((u) => u.studentId === 'it-admin' && u.role === 'admin'));
    const short = run('create-admin.js', { input: 'x-admin\nx@uni.example\n', extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: db } });
    assert.equal(short.status, 1, 'answers that end early must not end with success');
    assert.match(short.stderr, /ended before every question/);
  });

  await check('ops: reset-demo removes the json file in use, and nothing with another database', async () => {
    const db = path.join(tmp, 'reset.json');
    fs.writeFileSync(db, '{}');
    const other = run('reset-demo.js', { extra: { SCX_DB_ADAPTER: 'postgres', SCX_JSON_FILE: db } });
    assert.equal(other.status, 1);
    assert.ok(fs.existsSync(db), 'removed the json file while the database is PostgreSQL');
    const json = run('reset-demo.js', { extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: db } });
    assert.equal(json.status, 0, json.stderr);
    assert.ok(!fs.existsSync(db), 'the configured json file is still there');
  });

  await check('ops: npm run forms keeps a real form already in the forms folder', async () => {
    const forms = path.join(tmp, 'forms');
    fs.mkdirSync(forms, { recursive: true });
    fs.writeFileSync(path.join(forms, 'general-request.pdf'), '%PDF-1.4 the real form');
    const r = run('make-sample-forms.js', { extra: { SCX_FORMS_DIR: forms } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(forms, 'general-request.pdf'), 'utf8'), '%PDF-1.4 the real form');
    assert.ok(fs.existsSync(path.join(forms, 'leave-of-absence.pdf')), 'missing placeholders are written');
  });

  await check('ops: uploads:organize stops without the server\'s file key, and changes nothing', async () => {
    const up = path.join(tmp, 'uploads', '64000001', 'requests', 'SCX-ABCD');
    fs.mkdirSync(up, { recursive: true });
    const file = path.join(up, '0123456789abcdef0123456789abcdef.pdf');
    fs.writeFileSync(file, '%PDF-1.4 plain');
    const fresh = path.join(tmp, 'other-private');
    const r = run('organize-uploads.js', { extra: { SCX_PRIVATE_DIR: fresh, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'org.json'), SCX_FILES_KEY: '' } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No SCX_FILES_KEY/);
    assert.equal(fs.readFileSync(file, 'utf8'), '%PDF-1.4 plain');
    assert.ok(!fs.existsSync(path.join(fresh, 'secrets.env')), 'a new key was made');
  });

  await check('ops: uploads:organize deletes what students sent to requests they cancelled, and keeps the records', async () => {
    const { createDb } = require('../../server/db');
    const dbFile = path.join(tmp, 'cancelled.json');
    const upDir = path.join(tmp, 'cancelled-uploads');
    const db = await createDb({ adapter: 'json', json: { file: dbFile, seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    const student = await db.createUser({ studentId: '64000777', email: 'cancel@example.org', name: 'Cancel', passwordHash: 'x', role: 'student' });
    const itemId = (await db.listItems({ limit: 1 }))[0].id;
    const request = await db.createRequest({ userId: student.id, itemId });
    const folder = path.join(upDir, student.studentId, 'requests', request.reference);
    fs.mkdirSync(folder, { recursive: true });
    const names = { student: `${'1'.repeat(32)}.pdf`, issued: `${'2'.repeat(32)}.pdf` };
    for (const [kind, name] of Object.entries(names)) {
      fs.writeFileSync(path.join(folder, name), '%PDF-1.4 plain');
      await db.addFile({ id: `f-${kind}`, requestId: request.id, ownerId: student.id, kind, name, mime: 'application/pdf', size: 14, storeId: `${student.studentId}/requests/${request.reference}/${name}`, sha256: null, createdAt: new Date().toISOString() });
    }
    await db.updateRequest(request.id, { status: 'cancelled', from: 'submitted', entry: { status: 'cancelled', at: new Date().toISOString() } });
    const extra = { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: dbFile, SCX_UPLOAD_DIR: upDir, SCX_FILES_KEY: 'a'.repeat(64) };
    const r = run('organize-uploads.js', { extra });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Deleted 1 file\(s\) of cancelled requests/);
    assert.ok(!fs.existsSync(path.join(folder, names.student)));
    assert.ok(fs.existsSync(path.join(folder, names.issued)), 'the document staff issued stays');
    assert.equal(JSON.parse(fs.readFileSync(dbFile, 'utf8')).files.filter((f) => f.requestId === request.id).length, 2);
    const again = run('organize-uploads.js', { extra });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /No file of a cancelled request is left/);
  });

  await check('ops: demo:university never replaces a real university sign-in, and never runs on a live site', async () => {
    const priv = path.join(tmp, 'sso-private');
    fs.mkdirSync(priv, { recursive: true });
    fs.writeFileSync(path.join(priv, 'settings.json'), JSON.stringify({ auth: { sso: { enabled: true, issuer: 'https://login.example/v2.0', clientId: 'real-client' } } }));
    fs.writeFileSync(path.join(priv, 'secrets.env'), 'SCX_SSO_CLIENT_SECRET="real-secret"\n');
    const r = run('demo-university.js', { extra: { SCX_PRIVATE_DIR: priv, SCX_SSO_CLIENT_SECRET: '', DEMO_IDP_PORT: '3199' } });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /already set up/);
    assert.match(fs.readFileSync(path.join(priv, 'secrets.env'), 'utf8'), /real-secret/);
    assert.match(fs.readFileSync(path.join(priv, 'settings.json'), 'utf8'), /real-client/);
    const live = run('demo-university.js', { extra: { SCX_PRIVATE_DIR: path.join(tmp, 'live-private'), SCX_PUBLIC_URL: 'https://docs.uni.example', DEMO_IDP_PORT: '3199' } });
    assert.equal(live.status, 1, live.stdout);
    assert.match(live.stderr, /live site/);
  });

  await check('ops: scripts refuse to write a json database while a server holds it, and run once it stopped', async () => {
    const answers = (id) => `${id}\nadm@uni.example\nIT Admin\nCorrect-Horse-77\nCorrect-Horse-77\n`;
    const usersIn = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).users.map((u) => u.studentId);
    if (serverJsonFile) {
      // The test server itself: it leaves a note next to its json file while it runs.
      const note = JSON.parse(fs.readFileSync(`${serverJsonFile}.server`, 'utf8'));
      assert.ok(Number.isInteger(note.pid) && note.pid !== process.pid, 'the running server left no note');
      const live = require('../../server/lib/running-server').startTimeOf(note.pid);
      if (live) assert.equal(note.started, live, 'the note of the running server carries its start time');
      const r = run('create-admin.js', { input: answers('busy-admin'), extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: serverJsonFile } });
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, /Stop the server first/);
      assert.ok(!usersIn(serverJsonFile).includes('busy-admin'));
    }
    // A note from a process that is alive (this one) stands for a running server.
    const db = path.join(tmp, 'busy.json');
    fs.writeFileSync(db, JSON.stringify({ version: 1, users: [] }));
    fs.writeFileSync(`${db}.server`, JSON.stringify({ pid: process.pid, port: 3000 }));
    const json = { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: db };
    const admin = run('create-admin.js', { input: answers('busy-admin'), extra: json });
    assert.equal(admin.status, 1, admin.stdout);
    assert.match(admin.stderr, /running \(process \d+, port 3000\)[\s\S]*Stop the server first/);
    const reset = run('reset-demo.js', { extra: json });
    assert.equal(reset.status, 1, reset.stdout);
    assert.ok(fs.existsSync(db), 'reset-demo removed the file under a running server');
    const organize = run('organize-uploads.js', { extra: { ...json, SCX_FILES_KEY: 'a'.repeat(64), SCX_UPLOAD_DIR: path.join(tmp, 'busy-uploads') } });
    assert.equal(organize.status, 1, organize.stdout);
    assert.match(organize.stderr, /Stop the server first/);
    // A note left by a server that was killed (its process is gone) does not block anything.
    const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    fs.writeFileSync(`${db}.server`, JSON.stringify({ pid: Number(gone.stdout), port: 3000 }));
    const ok = run('create-admin.js', { input: answers('late-admin'), extra: json });
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(usersIn(db).includes('late-admin'));
    const running = require('../../server/lib/running-server');
    const mine = running.startTimeOf(process.pid);
    const reused = path.join(tmp, 'reused.json');
    fs.writeFileSync(reused, JSON.stringify({ version: 1, users: [] }));
    const reusedEnv = { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: reused };
    fs.writeFileSync(`${reused}.server`, JSON.stringify({ pid: process.pid, port: 3000, started: 'a start time this process never had' }));
    const stale = run('create-admin.js', { input: answers('reused-admin'), extra: reusedEnv });
    assert.equal(stale.status, 0, stale.stderr);
    assert.ok(usersIn(reused).includes('reused-admin'), 'a note with another start time blocked the script');
    if (mine) {
      fs.writeFileSync(`${reused}.server`, JSON.stringify({ pid: process.pid, port: 3000, started: mine }));
      const genuine = run('create-admin.js', { input: answers('reused-two'), extra: reusedEnv });
      assert.equal(genuine.status, 1, genuine.stdout);
      assert.match(genuine.stderr, /running \(process \d+, port 3000\)[\s\S]*Stop the server first/);
      assert.ok(!usersIn(reused).includes('reused-two'));
    }
    const installNote = path.join(tmp, 'private', 'site-mode.server');
    fs.mkdirSync(path.dirname(installNote), { recursive: true });
    try {
      fs.writeFileSync(installNote, JSON.stringify({ pid: process.pid, port: 3000, started: 'a start time this process never had' }));
      const fresh = path.join(tmp, 'reused-fresh.json');
      fs.writeFileSync(fresh, JSON.stringify({ version: 1, users: [] }));
      const staleInstall = run('create-admin.js', { input: answers('reused-three'), extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: fresh } });
      assert.equal(staleInstall.status, 0, staleInstall.stderr);
      if (mine) {
        fs.writeFileSync(installNote, JSON.stringify({ pid: process.pid, port: 3000, started: mine }));
        const genuineInstall = run('create-admin.js', { input: answers('reused-four'), extra: { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: fresh } });
        assert.equal(genuineInstall.status, 1, genuineInstall.stdout);
        assert.match(genuineInstall.stderr, /for this installation[\s\S]*Stop the server first/);
      }
    } finally {
      fs.rmSync(installNote, { force: true });
      fs.rmSync(`${reused}.server`, { force: true });
    }
    assert.equal(running.isLive({ pid: process.pid }), true, 'a note without a start time counts as running');
    assert.equal(running.isLive({ pid: Number(gone.stdout), started: mine }), false);
    // PostgreSQL is shared by design: no note is read for it.
    assert.equal(require('../../server/lib/running-server').jsonFileOf({ adapter: 'postgres' }, root), '');
  });

  await check('ops: git ignores json database copies and dumps, and keeps the demo seed', async () => {
    const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (git(['rev-parse', '--is-inside-work-tree']).status !== 0) return; // a release zip has no git
    const ignored = (p) => git(['check-ignore', '-q', '--no-index', p]).status === 0;
    for (const p of ['data/db.json', 'data/live.json', 'data/db.json.bak', 'data/uploads/x', 'data/site/x', 'scholaryx-20261116-000000.dump', '.env']) {
      assert.ok(ignored(p), `${p} is not ignored`);
    }
    assert.ok(!ignored('data/seed.json'), 'data/seed.json must stay in git');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
}

module.exports = { opsScriptChecks };
