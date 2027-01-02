'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SAMPLE_SEED } = require('../lib/fixtures');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => 'still waiting')]);
const EMPTY = '{"users":[]}';
const RESET_DONE = /"action":"demo_reset"/;

async function until(what, fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(25);
  }
  assert.fail(`timed out waiting for ${what}`);
}

function setEnv(values) {
  const saved = Object.keys(values).map((k) => [k, process.env[k]]);
  Object.assign(process.env, values);
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

async function bodyChecks({ check }) {
  const H = require('../../server/lib/http');
  const readers = [
    ['JSON', (req) => H.readJsonBody(req), '{"a":1}'],
    ['raw', (req) => H.readRawBody(req, 64 * 1024), 'raw-bytes'],
    ['form', (req) => H.readFormBody(req), 'a=1'],
  ];
  const READ_AT = 120;
  const OWN_PATH = '/cut-off-check';

  async function exchange(read, { send, length, chunk, cutAt }) {
    let finished;
    const outcome = new Promise((r) => { finished = r; });
    const server = http.createServer(async (req, res) => {
      if (req.url !== OWN_PATH) {
        res.writeHead(404).end();
        return;
      }
      const gone = new Promise((r) => req.socket.once('close', r));
      await sleep(READ_AT);
      if (send === 'before') await gone;
      const result = await read(req).then((value) => ({ value }), (err) => ({ status: err.status, code: err.code, close: err.close }));
      if (send === 'after') await gone;
      if (!req.socket.destroyed) {
        if (result.close) res.setHeader('Connection', 'close');
        H.sendJson(res, result.status || 200, {});
      }
      finished(result);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const headers = length === null ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': String(length) };
    const out = http.request({ host: '127.0.0.1', port: server.address().port, path: OWN_PATH, method: 'POST', headers });
    out.on('error', () => {});
    const answer = new Promise((r) => {
      out.on('response', (res) => {
        res.resume();
        r(res.statusCode);
      });
    });
    try {
      out.write(chunk);
      if (send === 'whole' || send === 'after') out.end();
      if (send !== 'whole') {
        await sleep(cutAt);
        out.destroy();
      }
      const result = await within(outcome, 2500);
      assert.notEqual(result, 'still waiting', `cut off ${send} reading: the body is still waited for`);
      return { ...result, answer: send === 'whole' ? await within(answer, 2500) : 0 };
    } finally {
      out.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }

  await check('site mode: a body cut off before or during reading ends the read (JSON, uploads, forms)', async () => {
    for (const [name, read, chunk] of readers) {
      for (const length of [5000, null]) {
        for (const [send, cutAt] of [['before', 30], ['during', 250]]) {
          const r = await exchange(read, { send, length, chunk, cutAt });
          assert.deepEqual([r.status, r.code], [400, 'bad_request'], `${name}, cut off ${send} reading, length ${length}`);
        }
      }
    }
  });

  await check('site mode: a sender that leaves after the body was read loses nothing, and one that leaves with the body unread never keeps the read waiting', async () => {
    for (const [name, read, chunk] of readers) {
      for (const length of [Buffer.byteLength(chunk), null]) {
        const kept = await exchange(read, { send: 'after', length, chunk, cutAt: 250 });
        assert.equal(kept.code, undefined, `${name}, length ${length}, left after the read`);
        const text = Buffer.isBuffer(kept.value) ? kept.value.toString() : JSON.stringify(kept.value);
        assert.equal(text, name === 'form' ? '{"a":"1"}' : chunk, name);
        const unread = await exchange(read, { send: 'after', length, chunk, cutAt: 30 });
        assert.ok(unread.code === 'bad_request' || unread.value, `${name}, length ${length}, left before the read: ${unread.code}`);
      }
    }
  });

  await check('site mode: a body over the limit still gets its 413, with the size declared or not', async () => {
    const chunk = Buffer.alloc(100 * 1024, 120);
    for (const [name, read] of readers) {
      for (const length of [chunk.length, null]) {
        const r = await exchange(read, { send: 'whole', length, chunk });
        assert.deepEqual([r.status, r.code, r.answer], [413, name === 'raw' ? 'file_too_large' : 'payload_too_large', 413], `${name}, length ${length}`);
      }
    }
  });
}

async function world(root, { lock = '', mode = 'real', prepared = true }, fn) {
  const sm = require('../../server/lib/site-mode');
  const { createSiteHost } = require('../../server/lib/site-host');
  const { createDb } = require('../../server/db');
  const { createRateLimiter } = require('../../server/lib/rate-limit');
  const { useCookieSpace } = require('../../server/lib/http');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sitemode-host-'));
  const restoreEnv = setEnv({
    SCX_PRIVATE_DIR: path.join(base, 'private'),
    SCX_UPLOAD_DIR: path.join(base, 'data', 'uploads'),
    SCX_SITE_DIR: path.join(base, 'data', 'site'),
    SCX_FORMS_DIR: path.join(base, 'data', 'files'),
    SCX_BACKUP_DIR: path.join(base, 'backups'),
    SCX_SITE_MODE_LOCK: lock,
    SCX_JOBS: '0',
    ...Object.fromEntries([...sm.DERIVED_SECRETS].map((k) => [k, crypto.randomBytes(32).toString('base64url')])),
  });
  const hosts = [];
  try {
    const config = { root, app: {}, database: { adapter: 'json', json: { file: path.join(base, 'data', 'db.json'), seed: SAMPLE_SEED } } };
    const real = sm.paths('real', config);
    const demo = sm.paths('demo', config);
    for (const dir of [real.privateDir, demo.privateDir, path.dirname(demo.json)]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(real.json, EMPTY);
    if (prepared) {
      fs.mkdirSync(path.join(demo.snapshot, 'files'), { recursive: true });
      fs.writeFileSync(demo.json, EMPTY);
      fs.writeFileSync(path.join(demo.snapshot, 'db.json'), EMPTY);
      fs.writeFileSync(path.join(demo.snapshot, 'manifest.json'), '{"adapter":"json","accounts":[]}');
    }
    sm.writeState({ mode });
    const envState = { dir: real.privateDir, file: path.join(real.privateDir, 'secrets.env'), external: new Set(), fileValues: {} };
    const settings = sm.settingsFor('real', { appConfig: {}, envState });
    const w = { sm, real, demo, fail: {}, opened: [], closed: [], lines: [], onLog: () => {} };
    const line = (text) => {
      w.lines.push(String(text));
      w.onLog(String(text));
    };
    const sessions = (which) => path.join(sm.paths(which, config).privateDir, 'sessions.json');
    w.signIn = (which) => fs.writeFileSync(sessions(which), '{"version":1,"sessions":[]}');
    w.signedIn = (which) => fs.existsSync(sessions(which));
    w.resetDone = () => {
      const file = path.join(real.privateDir, 'admin-audit.log');
      return fs.existsSync(file) && RESET_DONE.test(fs.readFileSync(file, 'utf8'));
    };
    w.up = (which) => w.host.mode() === which && Boolean(w.host.current());
    w.start = async () => {
      w.host = createSiteHost({
        config,
        envState,
        log: { log: line, warn: line, error: line },
        watchMs: 40,
        retryMs: 120,
        open: async (which) => {
          w.opened.push(which);
          const db = await createDb(sm.dbConfig(which, config.database), { root });
          if (w.fail[which]) throw new Error(`${which} does not open`);
          createRateLimiter({ max: 1, windowMinutes: 1 });
          return {
            db,
            settings,
            flush() {},
            async handle(req, res) {
              if (req.work) await req.work();
              res.writeHead(200);
              res.end();
            },
            async close() {
              w.closed.push(which);
              await db.close();
            },
          };
        },
      });
      hosts.push(w.host);
      await w.host.start();
    };
    w.serve = async () => {
      const res = new EventEmitter();
      let status = 0;
      res.writeHead = (code) => { status = code; };
      res.setHeader = () => {};
      res.end = () => res.emit('close');
      await w.host.handle({}, res);
      return status;
    };
    w.watch = async (ms) => {
      const seen = new Set();
      for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) seen.add(await w.serve());
      return [...seen];
    };
    try {
      await fn(w);
    } finally {
      for (const host of hosts) await host.close().catch(() => {});
    }
  } finally {
    useCookieSpace('');
    restoreEnv();
    fs.rmSync(base, { recursive: true, force: true });
  }
}

async function hostChecks({ check, root }) {
  const run = (options, fn) => world(root, options, fn);

  await check('site mode: locked to a demo that cannot be used, the real data is never opened, every request gets 503, nobody is signed out, and the demo is tried again later', async () => {
    await run({ lock: 'demo' }, async (w) => {
      fs.writeFileSync(w.demo.json, '{broken');
      w.signIn('real');
      await w.start();
      assert.equal(w.host.mode(), '');
      assert.deepEqual(await w.watch(3000), [503], 'every request is answered 503');
      assert.ok(!w.opened.includes('real'), 'the real data is never opened');
      assert.deepEqual(w.closed, []);
      assert.ok(w.signedIn('real'), 'nobody is signed out');
      const tries = w.lines.filter((l) => l.includes('could not open the demo')).length;
      assert.ok(tries >= 2 && tries <= 10, `tried again with a longer wait each time: ${tries} tries in three seconds`);
      fs.writeFileSync(w.demo.json, EMPTY);
      await until('the demo', () => w.up('demo'));
      assert.ok(!w.opened.includes('real'));
    });
  });

  await check('site mode: a first demo that cannot be prepared on a site locked to the demo never opens the real data', async () => {
    await run({ lock: 'demo', prepared: false }, async (w) => {
      fs.rmSync(path.dirname(w.demo.json), { recursive: true, force: true });
      fs.writeFileSync(path.dirname(w.demo.json), 'not a folder');
      w.signIn('real');
      await w.start();
      assert.deepEqual(await w.watch(3000), [503]);
      assert.ok(!w.opened.includes('real'));
      assert.deepEqual(w.closed, []);
      assert.ok(w.signedIn('real'));
    });
  });

  await check('site mode: a demo that fails while it opens leaves a site locked to the demo closed (503) without opening the real data; unlocked, a failed switch puts the real site back once', async () => {
    await run({ lock: 'demo' }, async (w) => {
      w.fail.demo = true;
      w.signIn('real');
      await w.start();
      await sleep(3000);
      assert.ok(!w.host.current());
      assert.ok(!w.opened.includes('real'), `opened: ${w.opened}`);
      assert.ok(w.signedIn('real'), 'nobody is signed out');
      assert.equal(await w.serve(), 503);
    });
    await run({}, async (w) => {
      w.fail.demo = true;
      await w.start();
      w.signIn('real');
      w.host.api.request('demo', 'owner');
      await until('the failed switch', () => w.sm.readState().mode === 'real' && w.up('real') && w.opened.length === 3);
      assert.equal(await w.serve(), 200);
      assert.ok(w.signedIn('real'), 'a switch that did not happen signs nobody out');
    });
  });

  await check('site mode: sessions are kept on a plain restart and cleared on a switch either way', async () => {
    await run({}, async (w) => {
      w.signIn('real');
      await w.start();
      assert.ok(w.signedIn('real'));
      await w.host.close();
      assert.ok(w.signedIn('real'), 'closing the server is not a switch');
      await w.start();
      w.signIn('demo');
      w.host.api.request('demo', 'owner');
      await until('the demo', () => w.up('demo'));
      assert.deepEqual([w.signedIn('real'), w.signedIn('demo')], [false, false]);
      w.signIn('demo');
      w.signIn('real');
      w.host.api.request('real', 'owner');
      await until('the real data', () => w.up('real'));
      assert.deepEqual([w.signedIn('real'), w.signedIn('demo')], [false, false]);
    });
  });

  await check('site mode: a demo that was briefly unavailable at a restart comes back with its sessions', async () => {
    await run({ lock: 'demo' }, async (w) => {
      w.signIn('demo');
      fs.writeFileSync(w.demo.json, '{broken');
      await w.start();
      fs.writeFileSync(w.demo.json, EMPTY);
      await until('the demo', () => w.up('demo'));
      assert.ok(w.signedIn('demo'));
    });
  });

  await check('site mode: real data that cannot be read leaves the demo serving until it can', async () => {
    await run({ mode: 'demo' }, async (w) => {
      await w.start();
      w.signIn('demo');
      fs.writeFileSync(w.real.json, '{broken');
      w.host.api.request('real', 'owner');
      assert.deepEqual(await w.watch(1500), [200]);
      assert.ok(w.signedIn('demo'));
      fs.writeFileSync(w.real.json, EMPTY);
      await until('the real data', () => w.up('real'));
    });
  });

  await check('site mode: when no data set opens, the site tries again until one does, without signing anyone out', async () => {
    await run({ mode: 'demo' }, async (w) => {
      await w.start();
      w.signIn('demo');
      Object.assign(w.fail, { real: true, demo: true });
      w.host.api.request('real', 'owner');
      await until('the failure', () => !w.host.current() && w.opened.length >= 2);
      assert.equal(await w.serve(), 503);
      assert.ok(w.signedIn('demo'), 'a failed switch signs nobody out');
      w.fail.demo = false;
      await until('the demo serving again', () => w.up('demo'));
      assert.ok(w.signedIn('demo'));
      w.fail.real = false;
      await until('the real data', () => w.up('real'), 12000);
      assert.equal(await w.serve(), 200);
      assert.ok(!w.signedIn('demo'));
    });
    await run({ mode: 'demo' }, async (w) => {
      await w.start();
      w.fail.demo = true;
      w.host.api.requestReset('owner');
      await until('the failed opening', () => w.opened.length >= 2 && !w.host.current());
      w.fail.demo = false;
      await until('the demo after the reset', () => w.up('demo'));
      assert.equal(await w.serve(), 200);
    });
  });

  await check('site mode: resetting a demo that is not in use leaves the real site serving', async () => {
    await run({}, async (w) => {
      await w.start();
      w.signIn('real');
      w.signIn('demo');
      let during = null;
      w.onLog = (text) => {
        if (text.includes('put back to its starting copy')) during = w.serve();
      };
      await w.host.resetNow('owner');
      assert.equal(await during, 200, 'answered during the reset');
      assert.deepEqual(w.closed, []);
      assert.deepEqual([w.signedIn('real'), w.signedIn('demo')], [true, false]);
    });
  });

  await check('site mode: a failed demo reset is tried again, also after a restart, and a missing copy does not close the demo', async () => {
    for (const restarted of [false, true]) {
      await run({ mode: 'demo' }, async (w) => {
        await w.start();
        w.signIn('demo');
        const saved = path.join(w.demo.snapshot, 'db.json');
        fs.renameSync(saved, `${saved}.away`);
        w.host.api.requestReset('owner');
        assert.deepEqual(await w.watch(700), [200]);
        assert.deepEqual(w.closed, []);
        assert.ok(w.signedIn('demo'), 'a reset that did not happen signs nobody out');
        if (restarted) await w.host.close();
        fs.renameSync(`${saved}.away`, saved);
        if (restarted) await w.start();
        await until('the reset', () => w.resetDone() && w.up('demo'));
        assert.ok(!w.signedIn('demo'), 'a reset signs the demo out');
        assert.equal(await w.serve(), 200);
      });
    }
  });

  await check('site mode: an upload cut off before it was read does not hold up a switch', async () => {
    const { readRawBody } = require('../../server/lib/http');
    await run({}, async (w) => {
      await w.start();
      let seen = false;
      const server = http.createServer((req, res) => {
        const gone = new Promise((r) => req.socket.once('close', r));
        req.work = async () => {
          await gone;
          await readRawBody(req, 1024 * 1024);
        };
        seen = true;
        w.host.handle(req, res).catch(() => {});
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const out = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', headers: { 'Content-Length': '500000' } });
      out.on('error', () => {});
      out.write('part');
      try {
        await until('the upload', () => seen);
        out.destroy();
        await sleep(100);
        w.host.api.request('demo', 'owner');
        await until('the switch', () => w.up('demo'), 4000);
      } finally {
        out.destroy();
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
    });
  });

  await check('site mode: a data set that is closed stops the timers it started', async () => {
    await run({}, async (w) => {
      await w.start();
      const { setInterval: set, clearInterval: clear } = global;
      const live = new Set();
      global.setInterval = (...args) => {
        const timer = set(...args);
        live.add(timer);
        return timer;
      };
      global.clearInterval = (timer) => {
        live.delete(timer);
        return clear(timer);
      };
      try {
        const to = async (mode) => {
          w.host.api.request(mode, 'owner');
          await until(mode, () => w.up(mode));
        };
        await to('demo');
        const once = live.size;
        for (const mode of ['real', 'demo', 'real', 'demo']) await to(mode);
        assert.equal(live.size, once, 'no timer is left from a closed data set');
      } finally {
        global.setInterval = set;
        global.clearInterval = clear;
      }
    });
  });

  await check('site mode: opening the demo never makes a records key for real data that holds sealed records or their check value; real data without them still gets one', async () => {
    const at = new Date().toISOString();
    const cases = [
      ['a check value', { users: [], vaultChecks: [{ name: 'records', check: 's1.c2FsdA.aGFzaA', at }] }, false],
      ['a sealed record', { users: [], studentRecords: [{ id: 'r1', userId: 'u1', sealed: 'SCXE1sealed', createdAt: at, updatedAt: at }] }, false],
      ['nothing sealed', { users: [] }, true],
    ];
    for (const [what, data, made] of cases) {
      await run({ mode: 'demo' }, async (w) => {
        delete process.env.SCX_RECORDS_KEY;
        fs.writeFileSync(w.real.json, JSON.stringify(data));
        await w.start();
        await until('the demo', () => w.up('demo'));
        const file = path.join(w.real.privateDir, 'secrets.env');
        const line = fs.existsSync(file) && fs.readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.startsWith('SCX_RECORDS_KEY='));
        assert.equal(Boolean(line), made, `real data with ${what}`);
        assert.equal(Boolean(process.env.SCX_RECORDS_KEY), made, `real data with ${what}`);
      });
    }
  });
}

async function siteHostChecks({ check, root }) {
  await bodyChecks({ check });
  await hostChecks({ check, root });
}

module.exports = { siteHostChecks, until };
