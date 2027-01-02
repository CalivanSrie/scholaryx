// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PDF, makeWebp } = require('../lib/test-files');
const { SAMPLE_SEED } = require('../lib/fixtures');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const newKey = () => crypto.randomBytes(32).toString('base64url');
const quiet = { log() {}, warn() {}, error() {} };
const codeOf = (promise) => promise.then(() => 'ok', (err) => err.code || err.message);

async function inFolder(prefix, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function preload(tmp, root, body) {
  const file = path.join(tmp, 'preload.js');
  fs.writeFileSync(file, `'use strict';\nconst root = ${JSON.stringify(root)};\n${body}\n`);
  return `--require "${file.replace(/\\/g, '/')}"`;
}

function routesOf(api, ctx) {
  const routes = {};
  api.register((method, pattern, fn) => { routes[`${method} ${pattern}`] = fn; }, ctx);
  return routes;
}

async function uploadUnitChecks({ check }) {
  await check('request files: a file counted from an older reading of the quota while another one is saved does not get past the quota', async () => {
    const size = PDF.ok.length;
    const request = { id: 'r1', userId: 'u1', reference: 'SCX-TEST0001', status: 'submitted' };
    const stored = [];
    let readings = 0;
    const db = {
      getRequest: async () => request,
      listRequests: async () => [request],
      listFiles: async () => {
        readings += 1;
        const seen = [...stored];
        await sleep(readings === 2 ? 120 : 0);
        return seen;
      },
      addFile: async (file) => {
        stored.push(file);
        return file;
      },
    };
    const before = process.env.SCX_UPLOAD_QUOTA_MB;
    process.env.SCX_UPLOAD_QUOTA_MB = String((size + 10) / 1024 / 1024);
    let routes;
    try {
      routes = routesOf(require('../../server/api/files'), {
        db, uploads: { save: async () => 'x', remove: async () => {} }, access: { require() {} }, settings: { audit() {} }, config: { app: { server: {} } },
      });
    } finally {
      if (before === undefined) delete process.env.SCX_UPLOAD_QUOTA_MB;
      else process.env.SCX_UPLOAD_QUOTA_MB = before;
    }
    const send = () => codeOf(routes['POST /api/requests/:id/files']({
      req: { headers: { 'x-file-name': 'scan.pdf' } }, res: {}, user: { id: 'u1', studentId: '64000099' }, params: { id: 'r1' }, body: PDF.ok, purpose: 'student',
    }));
    assert.deepEqual((await Promise.all([send(), send()])).sort(), ['ok', 'upload_quota_full']);
    assert.equal(stored.length, 1);
  });

  await check('profile picture: two pictures sent at the same moment leave the one the account points to in the folder', async () => {
    const files = new Set();
    let saves = 0;
    let clears = 0;
    let current = null;
    const uploads = {
      save: async () => {
        saves += 1;
        const id = `64000099/profile/${saves}.webp`;
        files.add(id);
        return id;
      },
      remove: async (id) => { files.delete(id); },
      clearArea: async (owner, area, keep = '') => {
        clears += 1;
        await sleep(clears === 1 ? 60 : 0);
        for (const id of [...files]) if (id !== keep) files.delete(id);
      },
    };
    const db = {
      setUserAvatar: async (id, avatar) => {
        const previous = current;
        current = avatar;
        return previous;
      },
    };
    const routes = routesOf(require('../../server/api/avatar'), { db, uploads, rateLimits: { take() {} }, features: { on: () => false }, access: { is: { student: () => false } } });
    const user = { id: 'u1', studentId: '64000099' };
    const body = await makeWebp(128, 128);
    const send = () => routes['POST /api/me/avatar']({ user, body, purpose: 'avatar' });
    await Promise.all([send(), sleep(10).then(send)]);
    assert.ok(files.has(current.storeId), 'the picture in use is still there');
    assert.equal(files.size, 1, 'and nothing else');

    clears = 0;
    await Promise.all([routes['POST /api/me/avatar/delete']({ user }), sleep(10).then(send)]);
    assert.ok(current && files.has(current.storeId), 'a picture sent while the old one is being removed stays');
  });

  await check('public media: an empty file is answered with an empty body, not a broken connection', () => inFolder('scx-entry-media-', async (tmp) => {
    const { sendMedia } = require('../../server/lib/static');
    const file = path.join(tmp, 'empty.webm');
    fs.writeFileSync(file, '');
    const server = http.createServer((req, res) => {
      sendMedia(req, res, file).catch(() => res.destroy());
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const at = `http://127.0.0.1:${server.address().port}/`;
      const got = await fetch(at, { headers: { Connection: 'close' } }).then(async (r) => [r.status, r.headers.get('content-length'), (await r.arrayBuffer()).byteLength], (err) => [err.message]);
      assert.deepEqual(got, [200, '0', 0]);
      const range = await fetch(at, { headers: { Range: 'bytes=0-9', Connection: 'close' } });
      assert.deepEqual([range.status, range.headers.get('content-range')], [416, 'bytes */0']);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    }
  }));
}

async function signatureUnitChecks({ check }) {
  await check('signing: one teacher who is both the advisor and the course teacher satisfies a document that needs both by signing as each, in any order', async () => {
    const signing = require('../../server/lib/signing');
    signing.initSigning({ secret: () => 'entry-check-key', setSecret: () => {} });
    const files = [{ id: 'f1', kind: 'student', sha256: 'aa' }];
    const item = { signing: { advisor: true, course: true } };
    const entry = (userId, relation, decision, seen = files) => {
      const asked = { ...signing.newSigner({ id: userId, name: userId }, { id: 's', name: 'S' }, 'student'), relation, ...(relation === 'course' ? { course: { sectionId: 'c1' } } : {}) };
      return decision === 'waiting' ? asked : signing.answer('r', asked, { decision, note: decision === 'declined' ? 'no' : '', files: seen });
    };
    const blocker = (...signers) => signing.approvalBlocker('r', signers, files, item);
    assert.equal(blocker(entry('t', 'advisor', 'signed'), entry('t', 'course', 'signed')), null, 'advisor, then course');
    assert.equal(blocker(entry('t', 'course', 'signed'), entry('t', 'advisor', 'signed')), null, 'course, then advisor');
    assert.equal(blocker(entry('t', 'advisor', 'signed')), 'needs_course_signature');
    assert.equal(blocker(entry('t', 'course', 'signed')), 'needs_advisor_signature');
    assert.equal(blocker(entry('t', 'advisor', 'signed'), entry('t', 'course', 'waiting')), 'waiting_for_signature');
    assert.equal(blocker(entry('t', 'advisor', 'signed'), entry('t', 'course', 'declined')), 'signature_declined', 'the latest refusal still stops the approval');
    assert.equal(blocker(entry('t', 'advisor', 'declined'), entry('t', 'course', 'signed')), 'needs_advisor_signature', 'a refusal as the advisor is not made up for by signing as the course teacher');
    assert.equal(blocker(entry('t', 'advisor', 'signed'), entry('t', 'advisor', 'declined'), entry('t', 'course', 'signed')), 'needs_advisor_signature', 'nor is one given after an earlier signature');
    assert.equal(blocker(entry('t', 'advisor', 'signed', []), entry('t', 'course', 'signed')), 'needs_advisor_signature', 'an earlier signature on other files does not count');
    assert.equal(blocker({ ...entry('t', 'advisor', 'declined'), status: 'signed' }, entry('t', 'course', 'signed')), 'needs_advisor_signature', 'nor does one whose seal is broken');
    assert.equal(blocker(entry('t', 'advisor', 'signed'), entry('t', 'course', 'signed'), entry('x', 'staff', 'declined')), 'signature_declined', 'another teacher\'s refusal counts as before');
  });
}

function keyWorld({ secrets = {}, users = [], changes = [] } = {}) {
  const checks = {};
  let overrides = {};
  return {
    secrets,
    checks,
    settings: {
      secret: (name) => secrets[name] || '',
      setSecret: (name, value) => { secrets[name] = value; },
      getOverrides: () => overrides,
      saveOverrides: (next) => { overrides = next; },
    },
    db: {
      listUsers: async () => users,
      listRecordChanges: async () => changes,
      getVaultCheck: async (name) => (checks[name] ? { name, check: checks[name] } : null),
      addVaultCheck: async (row) => { checks[row.name] = row.check; },
    },
  };
}

async function keyChecks({ check }) {
  const vault = require('../../server/lib/vault');
  const R = require('../../server/lib/key-rotation');
  const sealed = (raw, text) => vault.sealWithKey(raw, Buffer.from(text)).toString('base64');
  const plain = (text) => Buffer.from(text).toString('base64');

  await check('keys: data kept without encryption never vouches for a key: a wrong key is refused from the first sealed value after it', () => inFolder('scx-entry-keys-', async (tmp) => {
    const right = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey() };
    const uploadsDir = path.join(tmp, 'uploads');
    fs.mkdirSync(uploadsDir);
    fs.writeFileSync(path.join(uploadsDir, 'a-cut.bin'), 'SCXE1 only looks sealed');
    fs.writeFileSync(path.join(uploadsDir, 'b.bin'), vault.sealWithKey(right.SCX_FILES_KEY, Buffer.from('file')));
    const users = [
      { id: 'u1', twoFactor: { enabled: true, secret: plain('JBSWY3DPEHPK3PXP') } },
      { id: 'u2', twoFactor: { enabled: true, secret: sealed(right.SCX_2FA_KEY, 'JBSWY3DPEHPK3PXP') } },
    ];
    const changes = [{ sealed: plain('{"values":{"a":"1"}}') }, { sealed: sealed(right.SCX_RECORDS_KEY, '{"values":{}}') }];
    const world = (secrets) => keyWorld({ secrets: { ...right, ...secrets }, users, changes });

    const wrongCode = world({ SCX_2FA_KEY: newKey() });
    assert.equal(await codeOf(vault.startKeys({ settings: wrongCode.settings, db: wrongCode.db, uploadsDir, log: quiet })), 'vault_key');
    assert.equal(wrongCode.checks.twoFactor, undefined, 'the wrong key is not written down as the right one');

    const wrongRecords = world({ SCX_RECORDS_KEY: newKey() });
    assert.equal(await vault.startRecordsKey({ settings: wrongRecords.settings, db: wrongRecords.db, log: quiet }), 'mismatch');
    assert.equal(wrongRecords.checks.records, undefined);

    const good = world({});
    assert.equal(await codeOf(vault.startKeys({ settings: good.settings, db: good.db, uploadsDir, log: quiet })), 'ok', 'the right keys start, past a file that is cut short');
    assert.equal(await vault.startRecordsKey({ settings: good.settings, db: good.db, log: quiet }), 'ok');
    assert.deepEqual(Object.keys(good.checks).sort(), ['files', 'records', 'twoFactor']);
  }));

  await check('keys: while data still opens only with the previous key, the new key is not written down as the one it was sealed with', () => inFolder('scx-entry-prev-', async (tmp) => {
    const old = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey() };
    const uploadsDir = path.join(tmp, 'uploads');
    fs.mkdirSync(uploadsDir);
    fs.writeFileSync(path.join(uploadsDir, 'a.bin'), vault.sealWithKey(old.SCX_FILES_KEY, Buffer.from('file')));
    const secrets = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey(), ...Object.fromEntries(Object.entries(old).map(([k, v]) => [`${k}_PREVIOUS`, v])) };
    const w = keyWorld({
      secrets,
      users: [{ id: 'u1', twoFactor: { enabled: true, secret: sealed(old.SCX_2FA_KEY, 'JBSWY3DPEHPK3PXP') } }],
      changes: [{ sealed: sealed(old.SCX_RECORDS_KEY, '{"values":{}}') }],
    });
    const start = () => codeOf(vault.startKeys({ settings: w.settings, db: w.db, uploadsDir, log: quiet }));
    assert.equal(await start(), 'ok', 'the change of keys is under way');
    assert.equal(await vault.startRecordsKey({ settings: w.settings, db: w.db, log: quiet }), 'ok');
    assert.deepEqual(w.checks, {});
    for (const name of Object.keys(old)) delete secrets[`${name}_PREVIOUS`];
    assert.equal(await start(), 'vault_key', 'without the previous key the server says so instead of starting');
    assert.equal(await vault.startRecordsKey({ settings: w.settings, db: w.db, log: quiet }), 'mismatch');
  }));

  await check('keys: sealing PostgreSQL rows again counts a row that moved meanwhile as still waiting, not as done', async () => {
    const raws = { current: { files: newKey() }, previous: { files: newKey() } };
    const ring = R.ringFrom(raws);
    const rows = [1, 2, 3].map((n) => ({ at: `(0,${n})`, v: sealed(raws.previous.files, `row ${n}`) }));
    const query = async (sql, params = []) => {
      if (/information_schema/.test(sql)) return { rows: [{ table_name: 't', column_name: 'c', data_type: 'text' }] };
      if (/^SELECT ctid/.test(sql)) return { rows };
      if (/^UPDATE/.test(sql)) return { rows: [], rowCount: params[1] === '(0,2)' ? 0 : 1 };
      return { rows: [], rowCount: null };
    };
    const count = R.createCount();
    const done = await R.rotatePg({ query, connect: async () => ({ query, release() {} }) }, ring, count);
    assert.deepEqual([count.resealed.files, count.waiting.files, done.written, R.left(count)], [2, 1, 2, 1]);
  });
}

async function demoQuotaChecks({ check }) {
  const { createDemoGuard, dirBytes } = require('../../server/lib/demo-guard');
  const { createAccess } = require('../../server/lib/access');
  const sendTo = (guard, size) => {
    try {
      guard.before({ method: 'POST', pathname: '/api/requests/x/files', user: null, upload: 'student', req: { headers: size === undefined ? {} : { 'content-length': String(size) } } });
      return 'ok';
    } catch (err) {
      return err.code;
    }
  };
  const guardOf = (dir) => createDemoGuard({ access: createAccess({}), uploadBytes: 400, quotaBytes: 1000, dirs: [dir] });

  await check('demo quota: the upload folder is read once in a while, not again for every upload', () => inFolder('scx-entry-scan-', async (tmp) => {
    fs.writeFileSync(path.join(tmp, 'a.bin'), Buffer.alloc(100));
    const guard = guardOf(tmp);
    const read = fs.readdirSync;
    let scans = 0;
    fs.readdirSync = (...args) => {
      if (args[0] === tmp) scans += 1;
      return read(...args);
    };
    try {
      for (let i = 0; i < 5; i += 1) assert.equal(sendTo(guard, 100), 'ok');
    } finally {
      fs.readdirSync = read;
    }
    assert.equal(scans, 1);
  }));

  await check('demo quota: the size of the file being sent counts, uploads under way count, and a refused one gives its room back', () => inFolder('scx-entry-quota-', async (tmp) => {
    fs.writeFileSync(path.join(tmp, 'a.bin'), Buffer.alloc(700));
    const guard = guardOf(tmp);
    assert.equal(sendTo(guard, 400), 'demo_quota_full', '700 + 400 is over 1000');
    assert.equal(sendTo(guard), 'demo_quota_full', 'without a declared size the largest one is counted');
    assert.equal(sendTo(guard, 401), 'file_too_large');
    assert.equal(sendTo(guard, 200), 'ok');
    const settle = guard.reserve({ headers: { 'content-length': '200' } });
    assert.equal(sendTo(guard, 200), 'demo_quota_full', 'the one under way counts');
    settle(0);
    assert.equal(sendTo(guard, 200), 'ok', 'refused later: the room is free again');
    guard.reserve({ headers: { 'content-length': '200' } })(200);
    assert.equal(sendTo(guard, 200), 'demo_quota_full', 'a stored one keeps counting before the folder is read again');
    assert.equal(sendTo(guard, 100), 'ok');
  }));

  await check('demo quota: a folder too large to add up counts as full, not as what was read so far', () => inFolder('scx-entry-cap-', async (tmp) => {
    for (const name of ['a', 'b', 'c']) {
      fs.mkdirSync(path.join(tmp, name));
      fs.writeFileSync(path.join(tmp, name, 'x.bin'), Buffer.alloc(10));
    }
    assert.equal(dirBytes(tmp), 30);
    assert.equal(dirBytes(tmp, 4), Infinity);
  }));
}

async function liveSettingsChecks({ check, root }) {
  await check('live site: opening the real data set checks the settings every time, so a second try with unsafe ones is refused too', () => inFolder('scx-entry-live-', async (tmp) => {
    const options = preload(tmp, root, `
const host = require(root + '/server/lib/site-host');
host.createSiteHost = ({ open }) => ({
  markNote() {}, flush() {}, close: async () => {}, current: () => null, mode: () => 'real',
  async start() {
    const out = [];
    for (let i = 0; i < 2; i += 1) out.push(await open('real').then(() => 'opened', (err) => err.code || err.message));
    console.log('TRIES ' + JSON.stringify(out));
    process.exit(0);
  },
});`);
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: root,
      env: {
        ...process.env, NODE_OPTIONS: options, NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
        SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
        SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_SMTP_URL: '',
        SCX_PUBLIC_URL: 'https://docs.example.ac.th', SCX_TWO_FACTOR_ROLES: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    await new Promise((resolve) => { child.once('close', resolve); });
    clearTimeout(timer);
    const found = /TRIES (\[.*\])/.exec(log);
    assert.ok(found, log.slice(-800));
    assert.deepEqual(JSON.parse(found[1]), ['unsafe_live_settings', 'unsafe_live_settings']);
  }));
}

async function uploadGateChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');
  await inFolder('scx-entry-gate-', async (tmp) => {
    const s = await startServer(root, {
      NODE_OPTIONS: preload(tmp, root, `
const store = require(root + '/server/db');
const open = store.createDb;
store.createDb = async (...args) => {
  const db = await open(...args);
  const list = db.listRequests;
  db.listRequests = async (...given) => {
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    return list.apply(db, given);
  };
  return db;
};`),
    });
    try {
      await s.as('64000001', 'scholaryx-demo');
      const headers = { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'a.pdf', Cookie: s.jar.cookie };
      const send = async (id) => {
        const r = await fetch(`${s.base}/api/requests/${id}/files`, { method: 'POST', headers, body: PDF.ok });
        const data = await r.json();
        return r.status === 201 ? 201 : data.error;
      };

      await check('uploads: files sent at the same moment to one request get two places per account, also while the quota is being read', async () => {
        const items = (await s.call('GET', '/api/items?kind=form&sort=name')).data.items;
        let id = '';
        for (const item of items) {
          const made = await s.call('POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id });
          if (made.status === 201) id = made.data.request.id;
          if (id) break;
        }
        assert.ok(id, 'a request was made');
        const answers = await Promise.all(Array.from({ length: 5 }, () => send(id)));
        assert.deepEqual(answers.map(String).sort(), ['201', '201', 'too_many_uploads', 'too_many_uploads', 'too_many_uploads']);
        assert.equal(await send(id), 201, 'the places are free again');
      });

      await check('uploads: an upload that ends while the next one waits for the quota leaves no place taken for good', async () => {
        const target = new URL(s.base);
        const slowOne = async () => {
          const req = http.request({ host: target.hostname, port: target.port, method: 'POST', path: '/api/requests/none/files', headers: { ...headers, 'Content-Length': 5000 } });
          req.on('error', () => {});
          req.write('%PDF-');
          await sleep(500);
          return req;
        };
        const first = await slowOne();
        const second = send('none');
        await sleep(100);
        first.destroy();
        assert.equal(await second, 'not_found');
        await sleep(100);
        const held = await slowOne();
        try {
          assert.equal(await send('none'), 'not_found', 'both places of the account are there');
        } finally {
          held.destroy();
        }
      });
    } finally {
      s.stop();
    }
  });
}

async function seedPeople(file, root) {
  const createJson = require('../../server/db/adapters/json');
  const db = await createJson({ file, seed: SAMPLE_SEED }, { root });
  const now = new Date().toISOString();
  const top = await db.createOrgUnit({ id: 'ou_entrytop', kind: 'university', subtype: '', parentId: null, code: 'university', siteCode: '', name: { en: 'University', th: 'มหาวิทยาลัย' }, active: true, sort: 0, createdAt: now, updatedAt: now });
  const at = (roleId) => ({ orgUnitId: top.id, roles: [{ roleId, scopeUnitId: top.id }] });
  const name = (text) => ({ en: text, th: text });
  const records = await db.createRole({ id: 'web_records', name: name('Web and records'), permissions: ['site.edit', 'faculty.site', 'records.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'web_code', name: name('Web with a code'), permissions: ['site.edit', 'faculty.site'], builtIn: false, requireTwoFactor: true, idleMinutes: 0 });
  const held = await db.findUserByLogin('teacher-002');
  await db.updateUser(held.id, { ...at('web_records'), confirmed: [{ roleId: 'web_records', scopeUnitId: top.id, right: 'records.manage', token: records.rightIds['records.manage'] }] });
  await db.addProtectedHold({ id: 'hold_entry', kind: 'hold', userId: held.id, reason: 'password_reset', at: now, until: new Date(Date.now() + 24 * 3600e3).toISOString(), by: '', byName: '' });
  await db.updateUser((await db.findUserByLogin('teacher-003')).id, at('web_code'));
  await db.createRole({ id: 'web_plain', name: name('Web'), permissions: ['site.edit', 'faculty.site'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.updateUser((await db.findUserByLogin('staff-002')).id, { ...at('web_plain'), mustChangePassword: true });
  await db.close();
}

async function siteRightsChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');
  const ADMIN_PW = 'scholaryx-admin';
  const LISTED = '203.0.113.9';
  const AWAY = '198.51.100.7';
  await inFolder('scx-entry-site-', async (tmp) => {
    const file = path.join(tmp, 'db.json');
    await seedPeople(file, root);
    const s = await startServer(root, { SCX_TRUST_PROXY: 'true', SCX_JSON_FILE: file });
    const from = (ip, method, url, body) => s.call(method, url, body, { 'X-Forwarded-For': ip });
    try {
      await check('signing (server): a document that needs the advisor and the course teacher is approved once the one teacher who is both has signed as each', async () => {
        await s.as('staff-001', 'scholaryx-staff');
        const categoryId = (await s.call('GET', '/api/categories')).data.categories[0].id;
        const item = (await s.call('POST', '/api/staff/items', { kind: 'form', categoryId, titleTh: 'ทดสอบลงนามสองฐานะ', titleEn: 'Both signatures', needAdvisor: true, needCourse: true })).data.item;
        await s.as('64000001', 'scholaryx-demo');
        const made = await s.call('POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id });
        assert.equal(made.status, 201, JSON.stringify(made.data));
        const { id } = made.data.request;
        const options = (await s.call('GET', '/api/me/signer-options')).data;
        const teacher = options.advisor.id;
        const section = options.courses.find((c) => c.teachers.some((t) => t.id === teacher)).sectionId;
        const approve = async () => {
          await s.as('staff-001', 'scholaryx-staff');
          const { version } = (await s.call('GET', `/api/staff/requests/${id}`)).data.request;
          return s.call('POST', `/api/staff/requests/${id}/status`, { status: 'approved', note: '', version });
        };
        const sign = async (body, decision, note = '') => {
          await s.as('64000001', 'scholaryx-demo');
          const asked = await s.call('POST', `/api/requests/${id}/signers`, { userId: teacher, ...body });
          assert.equal(asked.status, 200, JSON.stringify(asked.data));
          await s.as('teacher-001', 'scholaryx-teacher');
          const { version } = (await s.call('GET', `/api/teacher/requests/${id}`)).data.request;
          const done = await s.call('POST', `/api/teacher/requests/${id}/sign`, { decision, note, version });
          assert.equal(done.status, 200, JSON.stringify(done.data));
        };
        await sign({ relation: 'advisor' }, 'signed');
        assert.equal((await approve()).data.error, 'needs_course_signature');
        await sign({ relation: 'course', sectionId: section }, 'declined', 'not yet');
        assert.equal((await approve()).data.error, 'signature_declined', 'the latest refusal stops it');
        await sign({ relation: 'course', sectionId: section }, 'signed');
        const done = await approve();
        assert.equal(done.status, 200, JSON.stringify(done.data));
        assert.equal(done.data.request.status, 'approved');
      });

      let draft = '';
      let media = '';
      const opens = async (ip = LISTED) => [(await from(ip, 'GET', draft)).status, (await from(ip, 'GET', media)).status];
      await check('website drafts: an account that must first change its password or turn on two-step sign-in cannot open unpublished pages and pictures', async () => {
        await s.as('staff-001', 'scholaryx-staff');
        const made = await s.call('POST', '/api/site/faculties', { code: 'entry', kind: 'faculty', faculty: { th: 'คณะร่าง', en: 'Draft faculty' } });
        assert.equal(made.status, 200, JSON.stringify(made.data));
        const { folder } = (await s.call('GET', '/api/site')).data.settings;
        draft = `/${folder}/entry/`;
        const saved = await fetch(`${s.base}/api/site/media/image`, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'a.webp', Cookie: s.jar.cookie }, body: await makeWebp(640, 360),
        }).then((r) => r.json());
        media = saved.url || `/media/${saved.file}`;
        assert.deepEqual(await opens(), [200, 200], 'an editor opens them');
        await s.as('staff-002', 'scholaryx-staff2');
        assert.deepEqual(await opens(), [404, 404], 'password to change first');
        await s.as('teacher-003', 'scholaryx-teacher3');
        assert.deepEqual(await opens(), [404, 404], 'two-step sign-in to turn on first');
        s.jar.cookie = '';
        assert.deepEqual(await opens(), [404, 404], 'signed out');
      });

      await s.as('admin', ADMIN_PW);
      const lock = await from(LISTED, 'POST', '/api/admin/network', {
        allowlist: [{ address: '203.0.113.0/24', note: 'Main campus' }], adminOnlyFromAllowlist: true,
        listedLimits: { apiPerAddress: 6000, loginPerAddress: 1000 },
        limits: { apiPerAccount: 300, apiPerAddress: 600, uploads: 60, downloads: 300, loginPerAccount: 10, loginPerAddress: 100 },
        password: ADMIN_PW,
      });
      assert.equal(lock.status, 200, JSON.stringify(lock.data));

      await check('website drafts: an admin account opens them only from the listed addresses when the back office is locked to those', async () => {
        assert.deepEqual(await opens(LISTED), [200, 200]);
        assert.deepEqual(await opens(AWAY), [404, 404]);
        await s.as('staff-001', 'scholaryx-staff');
        assert.deepEqual(await opens(AWAY), [200, 200], 'an editor without admin rights is not affected');
      });

      await check('network: a signed-out visitor is asked to sign in before the back office says which address it saw', async () => {
        s.jar.cookie = '';
        const out = await from(AWAY, 'GET', '/api/admin/settings');
        assert.deepEqual([out.status, out.data.error, out.data.detail], [401, 'unauthorized', undefined]);
        await s.as('admin', ADMIN_PW);
        const inside = await from(AWAY, 'GET', '/api/admin/settings');
        assert.deepEqual([inside.status, inside.data.error, inside.data.detail], [403, 'admin_address_not_allowed', AWAY]);
      });

      await check('network: an account whose protected rights are paused stays locked to the listed addresses', async () => {
        await s.as('teacher-002', 'scholaryx-teacher2');
        const me = (await from(LISTED, 'GET', '/api/me')).data;
        assert.ok(me.hold && !me.permissions.includes('records.manage'), 'its record right is paused');
        const away = await from(AWAY, 'POST', '/api/me/language', { lang: 'en' });
        assert.deepEqual([away.status, away.data.error], [403, 'admin_address_not_allowed']);
        assert.equal((await from(LISTED, 'POST', '/api/me/language', { lang: 'en' })).status, 200);
      });
    } finally {
      s.stop();
    }
  });
}

async function applicantLimitChecks({ check, root }) {
  await check('apply (server): past the limit for an address, requests with an unknown applicant cookie are refused without looking it up',() => inFolder('scx-entry-apply-', async (tmp) => {
    const { startAdmissionsServer } = require('./admissions-fixture');
    const s = await startAdmissionsServer(root, {
      settings: { security: { rateLimits: { api: { perAccount: 300, perAddress: 20 } } } },
      env: {
        NODE_OPTIONS: preload(tmp, root, `
const store = require(root + '/server/db/admissions');
const open = store.createAdmissionsDb;
store.createAdmissionsDb = async (...args) => {
  const db = await open(...args);
  const find = db.getApplySession;
  db.getApplySession = (...given) => {
    console.log('[looked up]');
    return find.apply(db, given);
  };
  return db;
};`),
      },
    });
    try {
      const cookie = () => ({ Cookie: `scx_apply=${crypto.randomBytes(32).toString('base64url')}` });
      const answers = [];
      for (let i = 0; i < 40; i += 1) answers.push((await s.call('GET', '/api/branding', { headers: cookie() })).status);
      assert.equal(answers[0], 200);
      assert.ok(answers.slice(20).every((a) => a === 429), JSON.stringify(answers));
      const machine = await s.call('GET', '/api/v1/people', { headers: cookie() });
      await sleep(200);
      assert.equal(s.log().split('[looked up]').length - 1, 20, 'no look-up past the limit');
      assert.equal(machine.status, 429, 'the address for other systems counts the same way');
    } finally {
      await s.stop();
    }
  }));
}

async function pub1EntryChecks({ check, root }) {
  await uploadUnitChecks({ check });
  await signatureUnitChecks({ check });
  await keyChecks({ check });
  await demoQuotaChecks({ check });
  await liveSettingsChecks({ check, root });
  await uploadGateChecks({ check, root });
  await siteRightsChecks({ check, root });
  await applicantLimitChecks({ check, root });
}

module.exports = { pub1EntryChecks };
