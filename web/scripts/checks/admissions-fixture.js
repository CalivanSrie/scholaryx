'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const ADMIN = { identifier: 'admin', password: 'scholaryx-admin' };
const STUDENT = { identifier: '64000001', password: 'scholaryx-demo' };
const newKey = () => crypto.randomBytes(32).toString('base64url');

async function startAdmissionsServer(root, { features = { admissions: true }, key = newKey(), env = {}, settings = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admissions-'));
  const privateDir = env.SCX_JSON_FILE ? path.join(path.dirname(env.SCX_JSON_FILE), 'private') : path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  useSampleConfig(privateDir);
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ ...settings, features: { ...(settings.features || {}), ...features } }), { mode: 0o600 });
  const dbFile = path.join(tmp, 'db.json');
  const admissionsFile = path.join(tmp, 'admissions', 'admissions.json');
  const port = await testPort(process.env.SCX_ADMISSIONS_PORT, 'SCX_ADMISSIONS_PORT');
  const base = `http://127.0.0.1:${port}`;
  const childEnv = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: dbFile, SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real',
    SCX_ADMISSIONS_JSON_FILE: admissionsFile, SCX_ADMISSIONS_KEY: key || '',
  };
  for (const name of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_FEATURES_OFF']) delete childEnv[name];
  Object.assign(childEnv, env);
  for (const [k, v] of Object.entries(childEnv)) if (v === undefined || v === null) delete childEnv[k];
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    await waitForServer(child, port, () => log);
  } catch (err) {
    child.kill();
    throw err;
  }

  const jars = new Map();
  async function call(method, url, { body, headers = {}, as = null } = {}) {
    const jar = as ? jars.get(as) : '';
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar ? { Cookie: jar } : {}), Origin: base, ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (as) for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars.set(as, line.split(';')[0]);
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
  async function signIn(as, who = as === 'admin' ? ADMIN : STUDENT) {
    jars.delete(as);
    const r = await call('POST', '/api/auth/login', { as, body: who });
    if (r.status !== 200) throw new Error(`${as} could not sign in: ${JSON.stringify(r.data)}`);
    return r;
  }
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { base, port, tmp, privateDir, dbFile, admissionsFile, key, call, signIn, stop, log: () => log };
}

module.exports = { startAdmissionsServer, newKey, ADMIN, STUDENT };
