// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { startServer, send } = require('./fuzz-server');
const { spawn } = require('node:child_process');
const { testPort, dropClosedConnections } = require('../lib/ports');

const SLOW_MS = 14000;
const SLOW_SERVER = `
const http = require('node:http');
setTimeout(() => {
  http.createServer((req, res) => res.end('{}')).listen(Number(process.env.PORT), '127.0.0.1');
}, ${SLOW_MS});
`;
const CLOSING_SERVER = `
const http = require('node:http');
const server = http.createServer((req, res) => setTimeout(() => res.end('ok'), 20));
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
`;
const IDLE_MS = 7000;

function fakeRoot(serverSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-slow-'));
  fs.mkdirSync(path.join(dir, 'server'));
  fs.mkdirSync(path.join(dir, 'scripts', 'fixtures', 'files'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'index.js'), serverSource);
  return dir;
}

async function testServerChecks({ check }) {
  await check('test servers: a server that needs longer than ten seconds to start is waited for, not reported as ready', async () => {
    const dir = fakeRoot(SLOW_SERVER);
    let server;
    try {
      const port = await testPort();
      server = await startServer({ root: dir, port });
      const answer = await send(port, { path: '/api/branding' });
      assert.equal(answer.status, 200, `the server was called ready but the first request got ${answer.error || answer.status}`);
    } finally {
      if (server) await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('test servers: a server that stops while starting is reported with its output', async () => {
    const dir = fakeRoot("console.error('no such setting'); process.exit(3);");
    try {
      await assert.rejects(startServer({ root: dir, port: await testPort() }), /did not start:[\s\S]*no such setting/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('test servers: whatever a check leaves in the temporary folder goes when the run ends, also after a failed run', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-run-temp-'));
    try {
      const source = fs.readFileSync(path.join(__dirname, '..', 'smoke-test.js'), 'utf8');
      assert.ok(source.includes('\nuseRunTemp();\n') && source.indexOf('\nuseRunTemp();\n') < source.indexOf('mkdtempSync('), 'the run takes its own folder before it makes any other');
      const code = `require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'run-temp.js'))}).useRunTemp();
        const make = "require('node:fs').writeFileSync(require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'left-')), 'a'), 'x')";
        eval(make);
        require('node:child_process').execFileSync(process.execPath, ['-e', make]);
        console.log(require('node:fs').readdirSync(require('node:os').tmpdir()).length);
        process.exit(1);`;
      const env = { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir };
      const child = spawn(process.execPath, ['-e', code], { env, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      const status = await new Promise((resolve) => child.once('close', resolve));
      assert.deepEqual([out.trim(), status], ['2', 1]);
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('test servers: a request after the checks were busy does not go out on a connection the server closed meanwhile', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'smoke-test.js'), 'utf8');
    const helper = source.slice(source.indexOf('async function call('), source.indexOf('async function addAccount('));
    const child = spawn(process.execPath, ['-e', CLOSING_SERVER], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const base = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.stdout.once('data', (data) => resolve(`http://127.0.0.1:${Number(data)}`));
      });
      const call = new Function('base', 'dropClosedConnections', `let cookie = ''; let ssoCookie = ''; ${helper} return call;`)(base, dropClosedConnections);
      await Promise.all([call('GET', '/'), call('GET', '/')]);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, IDLE_MS);
      assert.equal((await call('GET', '/')).data, 'ok');
    } finally {
      child.kill();
    }
  });
}

module.exports = { testServerChecks };
