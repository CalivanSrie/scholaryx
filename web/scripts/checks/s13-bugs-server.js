// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const ADMIN = ['admin', 'scholaryx-admin'];

async function startServer(root) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-bs-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const createJson = require('../../server/db/adapters/json');
  await createJson({ file: dbFile, seed: SAMPLE_SEED }, { root });
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', SCX_JOBS: '0',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const jar = { cookie: '' };
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.cookie ? { Cookie: jar.cookie } : {}), Origin: base },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jar.cookie = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const as = async (identifier, password) => {
    jar.cookie = '';
    const r = await call('POST', '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier} signs in: ${JSON.stringify(r.data)}`);
  };
  const stop = () => {
    server.kill();
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      return;
    }
  };
  try {
    await waitForServer(server, port, () => log);
  } catch (err) {
    stop();
    throw err;
  }
  return { call, as, jar, stop, log: () => log };
}

async function postgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require(path.join(root, 'server', 'db'));
  const { loadConfig } = require(path.join(root, 'server', 'lib', 'config'));
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  try {
    await check('s13 server bugs (postgres): a privacy notice acknowledged twice at once answers the stored acknowledgement to both, never nothing', async () => {
      for (let round = 0; round < 20; round += 1) {
        const noticeId = `pn_${crypto.randomUUID()}`;
        const rows = await Promise.all(Array.from({ length: 12 }, () => db.savePrivacyAck({ noticeId, userId: 'u-s13-ack', at: new Date().toISOString() })));
        assert.ok(rows.every(Boolean), `round ${round}: ${rows.filter((r) => !r).length} of 12 answers were empty`);
        assert.equal(new Set(rows.map((r) => r.at)).size, 1, 'the first acknowledgement wins for every caller');
      }
    });
  } finally {
    await db.close();
  }
}

function transcriptRoutes(root) {
  const features = require(path.join(root, 'server', 'lib', 'features'));
  const apiFile = path.join(root, 'server', 'api', 'grades-transcript.js');
  const real = features.validSpec;
  delete require.cache[apiFile];
  if (!real('grades')) features.validSpec = (spec) => spec === 'grades' || real(spec);
  try {
    return require(apiFile);
  } finally {
    features.validSpec = real;
    delete require.cache[apiFile];
  }
}

async function transcriptChecks({ check, root }) {
  const { createDb } = require(path.join(root, 'server', 'db'));
  const docgen = require(path.join(root, 'server', 'lib', 'docgen'));
  const transcript = require(path.join(root, 'server', 'lib', 'grades', 'transcript'));
  const { hashPassword } = require(path.join(root, 'server', 'lib', 'password'));
  const vault = require(path.join(root, 'server', 'lib', 'vault'));
  vault.initVault({ secret: () => 's13-bugs-server-check-key', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-bs-tr-'));
  const saved = { viewOf: transcript.viewOf, hasGrades: transcript.hasGrades, anyLocked: transcript.anyLocked };
  Object.assign(transcript, { viewOf: async () => ({ terms: [] }), hasGrades: () => true, anyLocked: () => false });
  try {
    await check('s13 server bugs: five official-transcript requests sent at once open one approval case, the others answer 409 transcript_pending', async () => {
      const realDb = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
      const student = await realDb.findUserByLogin('64000001');
      const passwordHash = await hashPassword('S13-transcript-check-2569');
      const openCases = [];
      const db = Object.assign(Object.create(Object.getPrototypeOf(realDb)), realDb, {
        listCases: async (q) => openCases.filter((c) => c.subjectUserId === q.subjectUserId),
        findUserById: async (id) => {
          const found = await realDb.findUserById(id);
          return found && found.id === student.id ? { ...found, passwordHash } : found;
        },
      });
      const access = { can: () => false, is: { student: (u) => Boolean(u) && u.role === 'student' } };
      const ctx = {
        db, access, features: { on: () => true }, config: {}, mail: null,
        settings: { get: () => ({ site: { publicUrl: 'https://grades.example.edu' } }), audit: () => {} },
        auth: { listSessions: () => [] },
        workflow: {
          ready: () => true,
          start: async (c) => {
            await new Promise((r) => setTimeout(r, 30));
            const made = { id: `wf_s13_${openCases.length}`, reference: `TR-${openCases.length}`, status: 'pending', ...c };
            openCases.push(made);
            return made;
          },
        },
      };
      ctx.docgen = docgen.createDocgen({ db, access, settings: ctx.settings, features: ctx.features });
      const routes = new Map();
      transcriptRoutes(root).register((method, pattern, handler) => routes.set(`${method} ${pattern}`, handler), ctx);
      const ask = routes.get('POST /api/grades/me/transcript/request');
      const me = { ...student, passwordHash };
      const res = () => ({ statusCode: 200, setHeader() {}, writeHead() {}, end() {} });
      const all = await Promise.allSettled(Array.from({ length: 5 }, () => ask({ req: { headers: {}, socket: {} }, res: res(), user: me, body: { lang: 'en', password: 'S13-transcript-check-2569' } })));
      const made = all.filter((r) => r.status === 'fulfilled');
      const refused = all.filter((r) => r.status === 'rejected').map((r) => `${r.reason.status} ${r.reason.code}`);
      assert.equal(openCases.length, 1, `approval cases opened: ${openCases.length}`);
      assert.equal(made.length, 1);
      assert.deepEqual(refused, Array(4).fill('409 transcript_pending'));
    });
  } finally {
    Object.assign(transcript, saved);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function s13BugsServerChecks({ check, root }) {
  await postgresChecks({ check, root });
  await transcriptChecks({ check, root });
  const s = await startServer(root);
  try {
    await check('s13 server bugs: the sign-in history refuses a month outside 1970–9998 with 400 instead of passing a year-10000 date to the database', async () => {
      await s.as(...ADMIN);
      await s.call('POST', '/api/admin/features', { changes: { signInStats: true }, password: ADMIN[1] });
      await s.as('64000001', 'scholaryx-demo');
      assert.equal((await s.call('GET', '/api/me/sign-ins?month=2026-12')).status, 200);
      for (const month of ['9999-12', '9999-01', '0000-01', '0001-01', '1969-12']) {
        const r = await s.call('GET', `/api/me/sign-ins?month=${month}`);
        assert.equal(r.status, 400, `${month}: ${r.status} ${JSON.stringify(r.data)}`);
      }
      assert.doesNotMatch(s.log(), /unexpected error/);
    });

    await check('s13 server bugs: a date filter before 1900 (0000-01-01, 0099-12-31) is refused with 400 on activities, bookings, problem reports, advising and the record-views page, instead of becoming a year the database cannot store', async () => {
      await s.as(...ADMIN);
      const listed = await s.call('GET', '/api/admin/features');
      const changes = Object.fromEntries((listed.data.features || []).filter((f) => f.on === false && !f.locked).map((f) => [f.key, true]));
      if (Object.keys(changes).length) assert.equal((await s.call('POST', '/api/admin/features', { changes, password: ADMIN[1] })).status, 200);
      const probes = [
        ['64000001', 'scholaryx-demo', ['/api/activities?from=', '/api/privacy/views?from=', '/api/privacy/views?to=']],
        ['staff-001', 'scholaryx-staff', ['/api/bookings/office/bookings?from=', '/api/issues/office?from=', '/api/issues/office?to=', '/api/activities/office?to=']],
        ['teacher-001', 'scholaryx-teacher', ['/api/advisors/appointments?from=', '/api/advisors/appointments?to=']],
      ];
      for (const [id, password, urls] of probes) {
        await s.as(id, password);
        for (const url of urls) {
          assert.equal((await s.call('GET', `${url}2026-12-01`)).status, 200, `${url}2026-12-01 as ${id}`);
          for (const day of ['0000-01-01', '0099-12-31', '1899-12-31']) {
            const r = await s.call('GET', `${url}${day}`);
            assert.equal(r.status, 400, `${url}${day} as ${id}: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
          }
        }
      }
      assert.doesNotMatch(s.log(), /unexpected error/);
    });

    await check('s13 server bugs: a thesis topic or a special-assistance request sent six times at once by one student is accepted once; the other five are refused as already open', async () => {
      await s.as('64000001', 'scholaryx-demo');
      const burst = (url, body) => Promise.all(Array.from({ length: 6 }, () => s.call('POST', url, body)));
      const topics = await burst('/api/thesis/me', { kind: 'thesis', title: { en: 'Race topic', th: 'หัวข้อทดสอบ' }, advisorId: 'u-demo-teacher-eng' });
      assert.deepEqual(topics.map((r) => r.status).sort(), [202, 409, 409, 409, 409, 409], JSON.stringify(topics.map((r) => [r.status, r.data.error])));
      assert.ok(topics.filter((r) => r.status === 409).every((r) => r.data.error === 'thesis_open'));
      const mine = await s.call('GET', '/api/thesis/me');
      assert.equal(mine.status, 200);
      assert.equal(JSON.stringify(mine.data).match(/"status":"proposed"/g).length, 1, 'one open topic');
      const asks = await burst('/api/assistance/me/requests', { needs: ['large_print'], validTo: '2027-06-30', consentShare: true, password: 'scholaryx-demo' });
      assert.deepEqual(asks.map((r) => r.status).sort(), [202, 409, 409, 409, 409, 409], JSON.stringify(asks.map((r) => [r.status, r.data.error])));
      assert.ok(asks.filter((r) => r.status === 409).every((r) => r.data.error === 'request_pending'));
      const pending = (await s.call('GET', '/api/assistance/me')).data.requests.filter((r) => r.status === 'pending');
      assert.equal(pending.length, 1, 'one pending assistance request');
    });
  } finally {
    s.stop();
  }
}

module.exports = { s13BugsServerChecks };
