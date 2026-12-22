'use strict';

/**
 * A throwaway server for the API fuzz check, and a raw HTTP client for it.
 * The client uses node:http (not fetch) so addresses go out exactly as written ("..", "%2F", NUL) and
 * bodies can be any bytes. Every request has a time limit; the server's output is kept so a request
 * that printed an error can be named.
 */

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startError } = require('../lib/ports');

const HANG_MS = 5000;
// Reused connections: tens of thousands of fresh ones would run out of local ports on Windows.
const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });

/** Starts server/index.js on `port` with its own database and folders. `siteFrom`: a site folder to copy. */
async function startServer({ root, port, siteFrom = '', env = {} }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-fuzz-'));
  const dirs = {
    tmp,
    db: path.join(tmp, 'db.json'),
    private: path.join(tmp, 'private'),
    uploads: path.join(tmp, 'uploads'),
    forms: path.join(tmp, 'forms'),
    site: path.join(tmp, 'site'),
  };
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), dirs.forms, { recursive: true });
  if (siteFrom) fs.cpSync(siteFrom, dirs.site, { recursive: true });

  const childEnv = {
    ...process.env,
    SCX_NO_DOTENV: '1',
    NODE_ENV: 'development',
    PORT: String(port),
    HOST: '127.0.0.1',
    SCX_DB_ADAPTER: 'json',
    SCX_JSON_FILE: dirs.db,
    SCX_SEED_FILE: require('../lib/fixtures').SAMPLE_SEED,
    SCX_PRIVATE_DIR: dirs.private,
    SCX_UPLOAD_DIR: dirs.uploads,
    SCX_FORMS_DIR: dirs.forms,
    SCX_SITE_DIR: dirs.site,
    SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    SCX_TWO_FACTOR_ROLES: '',
    ...env,
  };
  // state.log keeps the output of every start; state.exited is set when the current process stops.
  const state = { log: '', exited: null, starts: 0 };
  let child;

  async function launch() {
    state.exited = null;
    state.starts += 1;
    const from = state.log.length;
    child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (state.log += d));
    child.stderr.on('data', (d) => (state.log += d));
    child.on('exit', (code, signal) => (state.exited = { code, signal }));
    for (let i = 0; i < 100; i++) {
      if (state.exited) break;
      try {
        await new Promise((resolve, reject) => {
          const r = http.get({ host: '127.0.0.1', port, path: '/api/branding', timeout: 1000 }, (res) => { res.resume(); resolve(); });
          r.on('error', reject);
          r.on('timeout', () => r.destroy(new Error('timeout')));
        });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (state.exited) throw startError(port, state.log.slice(from));
  }
  await launch();

  return {
    port,
    dirs,
    state,
    /** Server output written since `from` (a position in the log). */
    logSince: (from) => state.log.slice(from),
    logPos: () => state.log.length,
    /** Starts it again on the same data after it stopped (sessions are kept on disk, so cookies still work). */
    restart: launch,
    env: childEnv,
    async halt() {
      if (state.exited) return;
      child.kill();
      await new Promise((r) => {
        if (state.exited) return r();
        child.once('exit', r);
        setTimeout(r, 3000);
      });
    },
    async stop() {
      if (!state.exited) {
        child.kill();
        await new Promise((r) => {
          if (state.exited) return r();
          child.once('exit', r);
          setTimeout(r, 3000);
        });
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

/**
 * One request. `body`: undefined, a string, a Buffer, or anything else (sent as JSON).
 * Returns { status, headers, text, data (parsed JSON or null), ms, error ('hang' | message) }.
 */
function send(port, { method = 'GET', path: p, body, headers = {}, timeout = HANG_MS }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let payload;
    if (body === undefined) payload = undefined;
    else if (Buffer.isBuffer(body)) payload = body;
    else if (typeof body === 'string') payload = Buffer.from(body, 'utf8');
    else payload = Buffer.from(JSON.stringify(body), 'utf8');
    const h = { ...headers };
    if (payload !== undefined) h['Content-Length'] = payload.length;
    let done = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      resolve({ ms: Date.now() - started, ...out });
    };
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h, agent }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let data = null;
        if (/json/.test(res.headers['content-type'] || '')) {
          try {
            data = JSON.parse(text);
          } catch {
            data = null;
          }
        }
        finish({ status: res.statusCode, headers: res.headers, text, data, bytes: buf.length });
      });
      res.on('error', (err) => finish({ status: 0, headers: {}, text: '', data: null, error: err.code || err.message }));
    });
    req.setTimeout(timeout, () => {
      finish({ status: 0, headers: {}, text: '', data: null, error: 'hang' });
      req.destroy();
    });
    req.on('error', (err) => finish({ status: 0, headers: {}, text: '', data: null, error: err.code || err.message }));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Closes the kept connections so the process can end. */
const closeClient = () => agent.destroy();

module.exports = { startServer, send, closeClient, HANG_MS };
