// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakePostgres } = require('../lib/fake-postgres');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const SECRET = /hidden-word/;

function runNode(root, args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const run = { child, out: '', code: undefined };
  child.stdout.on('data', (d) => { run.out += d; });
  child.stderr.on('data', (d) => { run.out += d; });
  run.ended = new Promise((resolve) => {
    child.on('close', (code) => {
      run.code = code;
      resolve(code);
    });
  });
  run.says = async (word, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end && run.code === undefined; await wait(20)) if (run.out.includes(word)) return;
    assert.ok(run.out.includes(word), `waiting for "${word}", ended with ${run.code}: ${run.out.slice(-1500)}`);
  };
  return run;
}

const HOLDER = `
const [file, url] = process.argv.slice(1);
const { ConflictError } = require(process.cwd() + '/server/db');
(async () => {
  const db = await require(file)({ url, ssl: false, autoUpgrade: false }, { ConflictError });
  console.log('READY');
  let step = 0;
  process.stdin.on('data', async () => {
    step += 1;
    const said = step;
    const out = await (step === 2 ? (db.deleteTerm ? db.deleteTerm('t') : db.deleteRound('r')) : (db.deleteTerm ? db.listCategories() : db.listRounds({}))).then(() => 'ANSWERED', (err) => 'FAILED ' + err.message);
    console.log(out + ' ' + said);
  });
})();
`;

const BREAKER = `
const st = require(process.cwd() + '/server/lib/static');
const { sendText } = st;
st.sendText = async (req, res, ...rest) => {
  const how = req.headers['x-break'];
  if (how === 'after') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('begun');
    throw new Error('the disk went away at postgres://scx:hidden-word@db/scx');
  }
  if (how === 'full' && !req.brokenOnce) {
    req.brokenOnce = true;
    throw new Error('timeout exceeded when trying to connect');
  }
  if (how === 'later') setTimeout(() => { throw new Error('nobody waits for this', { cause: new Error('the first reason') }); }, 50);
  if (how === 'slow') await new Promise((r) => setTimeout(r, 1500));
  return sendText(req, res, ...rest);
};
`;

async function startSite(root, { env = {}, preload = '', config = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-steady-'));
  const privateDir = path.join(dir, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  if (config) {
    const file = path.join(privateDir, 'config', 'app.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...config }));
  }
  const dbFile = path.join(dir, 'db.json');
  const db = await require(path.join(root, 'server', 'db', 'adapters', 'json'))({ file: dbFile, seed: SAMPLE_SEED }, { root });
  if (typeof db.close === 'function') await db.close();
  const args = ['server/index.js'];
  if (preload) {
    const file = path.join(dir, 'preload.js');
    fs.writeFileSync(file, preload);
    args.unshift('-r', file);
  }
  const port = await testPort();
  const run = runNode(root, args, {
    PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir,
    SCX_UPLOAD_DIR: path.join(dir, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(dir, 'site'), SCX_TWO_FACTOR_ROLES: '', ...env,
  });
  const stop = async () => {
    run.child.kill('SIGKILL');
    await run.ended;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    await waitForServer(run.child, port, () => run.out);
  } catch (err) {
    await stop();
    throw err;
  }
  return { ...run, run, port, base: `http://127.0.0.1:${port}`, privateDir, stop };
}

async function lostConnectionChecks({ check, root }) {
  for (const [name, file, first] of [['main', 'adapters/postgres.js', 'DELETE'], ['admissions', 'admissions/admissions-postgres.js', 'SELECT status']]) {
    await check(`steady server: when PostgreSQL drops a connection of the ${name} database, resting or in the middle of a change, the program goes on, the change fails and the next question is answered`, async () => {
      const fake = await startFakePostgres({
        answer: (sql, conn) => {
          if (sql.includes('SELECT 1 FROM scx_sections') || sql.startsWith(first)) conn.cut();
          return [];
        },
      });
      const run = runNode(root, ['-e', HOLDER, path.join(root, 'server', 'db', file), fake.url()]);
      try {
        await run.says('READY');
        assert.equal(fake.cutIdle(), 1);
        await wait(300);
        run.child.stdin.write('1');
        await run.says('ANSWERED 1');
        run.child.stdin.write('2');
        await run.says('FAILED Connection terminated unexpectedly 2');
        run.child.stdin.write('3');
        await run.says('ANSWERED 3');
        assert.equal(run.out.match(/a connection to the database was lost; the server carries on/g).length, 2, run.out);
        assert.doesNotMatch(run.out, SECRET);
      } finally {
        run.child.kill('SIGKILL');
        await run.ended;
        await fake.close();
      }
    });
  }

  await check('steady server: a connection that drops while the demo data set is being copied or put back does not stop the program', async () => {
    let fake = null;
    fake = await startFakePostgres({
      answer: async (sql, conn) => {
        if (sql.includes('current_database()')) return [{ name: conn.database }];
        if (!sql.includes('pg_try_advisory_xact_lock')) return [];
        if (conn.database === 'scx') {
          fake.cutIdle();
          await wait(200);
        }
        return [{ ok: true }];
      },
    });
    const code = `
      const d = require(process.cwd() + '/server/lib/demo-reset');
      const config = { database: { adapter: 'postgres', postgres: { ssl: false } } };
      (async () => {
        console.log('COPY', await d.exportPg(config).then((t) => Object.keys(t).length, (err) => err.message));
        console.log('BACK', await d.restorePg(config, {}).then(() => 'done', (err) => err.message));
      })();`;
    const run = runNode(root, ['-e', code], { SCX_DB_URL: fake.url('scx'), SCX_DEMO_DB_URL: fake.url('scx_demo') });
    try {
      assert.equal(await run.ended, 0, run.out);
      assert.match(run.out, /COPY 0/);
      assert.match(run.out, /BACK \S/);
      assert.doesNotMatch(run.out, SECRET);
    } finally {
      await fake.close();
    }
  });
}

async function fullPoolChecks({ check, root }) {
  await check('steady server: when every connection to the database is taken, a question waits a set time and fails, and the next one is answered once a connection is free', async () => {
    const { openPool, isPoolBusy, WAIT_MS } = require(path.join(root, 'server', 'db', 'pool.js'));
    assert.ok(WAIT_MS >= 5000 && WAIT_MS <= 30000);
    const fake = await startFakePostgres();
    const pool = openPool({ url: fake.url(), max: 1, ssl: false, label: 'db:test', waitMs: 300 });
    try {
      const taken = await pool.connect();
      const from = Date.now();
      const failed = await Promise.race([pool.query('SELECT 1').then(() => null, (err) => err), wait(5000).then(() => new Error('still waiting'))]);
      assert.ok(isPoolBusy(failed), String(failed));
      assert.ok(Date.now() - from >= 250);
      taken.release();
      await pool.query('SELECT 1');
      assert.equal(isPoolBusy(new Error('syntax error')), false);
    } finally {
      await pool.end();
      await fake.close();
    }
  });

  await check('steady server: a request that finds no free connection to the database is answered 503 with a time to try again, as a page and as data, and that is said once in the server log', async () => {
    const site = await startSite(root, { preload: BREAKER });
    try {
      for (let i = 0; i < 2; i += 1) {
        const page = await fetch(`${site.base}/login`, { headers: { 'x-break': 'full', Accept: 'text/html' } });
        assert.deepEqual([page.status, page.headers.get('retry-after')], [503, '5']);
        const data = await fetch(`${site.base}/login`, { headers: { 'x-break': 'full' } });
        assert.deepEqual([data.status, await data.json()], [503, { error: 'try_again' }]);
      }
      assert.equal(site.run.out.match(/\[db\] no connection to the database came free/g).length, 1, site.run.out);
      assert.doesNotMatch(site.run.out, /unexpected error/);
    } finally {
      await site.stop();
    }
  });
}

async function backupClientChecks({ check, root }) {
  await check('steady server: a backup whose connection to the database drops says so and does not stop the program', async () => {
    const fake = await startFakePostgres();
    const code = `
const { openClient } = require(process.cwd() + '/server/lib/backups/pg.js');
(async () => {
  const client = openClient(process.argv[1]);
  await client.connect();
  console.log('READY');
  setTimeout(() => console.log('STILL HERE'), 1000);
})();`;
    const run = runNode(root, ['-e', code, fake.url()]);
    try {
      await run.says('READY');
      fake.cutIdle();
      await run.says('STILL HERE');
      assert.match(run.out, /\[backups\] a connection to the database was lost/);
      assert.doesNotMatch(run.out, SECRET);
    } finally {
      run.child.kill('SIGKILL');
      await run.ended;
      await fake.close();
    }
  });
}

async function crashChecks({ check, root }) {
  await check('steady server: an error after the answer has begun is written to the server log without the password of an address, the answer is cut off and the server goes on', async () => {
    const site = await startSite(root, { preload: BREAKER });
    try {
      await assert.rejects(fetch(`${site.base}/login`, { headers: { 'x-break': 'after' } }).then((r) => r.text()));
      await site.run.says('the disk went away');
      assert.match(site.run.out, /T[\d:.]+Z error \[server\] error after the answer had begun[^\n]*the disk went away at postgres:\/\/\*\*\*@db\/scx/);
      assert.doesNotMatch(site.run.out, SECRET);
      assert.equal((await fetch(`${site.base}/login`)).status, 200);
    } finally {
      await site.stop();
    }
  });

  await check('steady server: an error nobody caught is logged in full, no new requests are taken, the ones under way are finished and the program ends with code 1 so that the service manager starts it again', async () => {
    const site = await startSite(root, { preload: BREAKER });
    try {
      const slow = fetch(`${site.base}/login`, { headers: { 'x-break': 'slow' } }).then(async (r) => [r.status, (await r.text()).includes('</html>')], (err) => [0, err.message]);
      await wait(200);
      const from = Date.now();
      await fetch(`${site.base}/login`, { headers: { 'x-break': 'later' } }).then((r) => r.text());
      await site.run.says('nobody waits for this');
      await wait(300);
      await assert.rejects(fetch(`${site.base}/login`, { signal: AbortSignal.timeout(3000), headers: { Connection: 'close' } }), 'a new request is taken');
      assert.deepEqual(await slow, [200, true]);
      assert.equal(await site.run.ended, 1, site.run.out);
      assert.ok(Date.now() - from < 20000);
      assert.match(site.run.out, /T[\d:.]+Z error \[crash\] an error nobody caught: Error: nobody waits for this[^\n]*at [^\n]*caused by: Error: the first reason/);
      assert.equal(fs.existsSync(path.join(site.privateDir, 'site-mode.server')), false, 'the note of the running server is removed');
    } finally {
      await site.stop();
    }
  });
}

async function steadyServerChecks({ check, root }) {
  await lostConnectionChecks({ check, root });
  await fullPoolChecks({ check, root });
  await backupClientChecks({ check, root });
  await crashChecks({ check, root });
}

module.exports = { steadyServerChecks, startSite, runNode };
