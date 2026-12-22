'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

async function startServer(root, env = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bug-a-'));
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
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const jar = { cookie: '' };
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.cookie ? { Cookie: jar.cookie } : {}), ...headers },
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
    return r;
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
  return { base, call, as, jar, tmp, privateDir, dbFile, stop, log: () => log };
}

async function bugHuntAChecks({ check, root }) {
  const s = await startServer(root);
  try {
    await check('bug hunt A: a switched-off system answers 404 for every method, not 405, to admins and to the signed out', async () => {
      await s.as('admin', 'scholaryx-admin');
      const r = await s.call('POST', '/api/admin/features', { changes: { passkey: false, avatars: false, requests: false }, password: 'scholaryx-admin' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const probes = [['DELETE', '/api/passkeys'], ['PUT', '/api/me/avatar'], ['DELETE', '/api/files/x'], ['PUT', '/api/requests']];
      for (const [method, url] of probes) {
        const res = await s.call(method, url, {});
        assert.equal(res.status, 404, `${method} ${url} as admin: ${res.status}`);
      }
      s.jar.cookie = '';
      for (const [method, url] of [['GET', '/api/auth/passkey/options'], ['PUT', '/api/auth/passkey/verify']]) {
        const res = await s.call(method, url, method === 'GET' ? undefined : {});
        assert.equal(res.status, 404, `${method} ${url} signed out: ${res.status}`);
      }
      await s.as('admin', 'scholaryx-admin');
      assert.equal((await s.call('DELETE', '/api/me')).status, 405, 'a route of a system that is on still says the method is wrong');
      await s.call('POST', '/api/admin/features', { changes: { passkey: true, avatars: true, requests: true }, password: 'scholaryx-admin' });
    });

    await check('bug hunt A: the back-office overview shows the latest change history only to someone who may read the history', async () => {
      await s.as('admin', 'scholaryx-admin');
      assert.ok(Array.isArray((await s.call('GET', '/api/admin/overview')).data.latest), 'an admin sees the latest changes');
      let r = await s.call('POST', '/api/admin/roles', { id: 'bug_a_settings', name: { en: 'Settings only', th: 'ตั้งค่าอย่างเดียว' }, permissions: ['admin.settings'], password: 'scholaryx-admin' });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      r = await s.call('POST', '/api/admin/users', { studentId: 'bug-a-settings', name: 'Settings Keeper', email: 'keeper.a@example.edu', role: 'student', password: 'scholaryx-admin' });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const { id } = r.data.user;
      const temporary = r.data.temporaryPassword;
      const { rootId } = (await s.call('GET', '/api/admin/org-units')).data;
      r = await s.call('POST', `/api/admin/users/${id}/roles`, { orgUnitId: rootId, roles: [{ roleId: 'bug_a_settings', scopeUnitId: rootId }], password: 'scholaryx-admin' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await s.as('bug-a-settings', temporary);
      r = await s.call('POST', '/api/me/password', { current: temporary, next: 'Qz-Long-Pass-2026!' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual((await s.call('GET', '/api/me')).data.permissions, ['admin.settings']);
      assert.equal((await s.call('GET', '/api/admin/audit')).status, 403, 'the history itself is refused');
      const overview = await s.call('GET', '/api/admin/overview');
      assert.equal(overview.status, 200);
      assert.equal(overview.data.latest, undefined, 'no history lines (names, addresses) in the overview either');
    });
  } finally {
    s.stop();
  }
}

module.exports = { bugHuntAChecks, startServer };
