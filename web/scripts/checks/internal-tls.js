// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const tls = require('node:tls');
const assert = require('node:assert/strict');
const { makeCertificate } = require('../lib/test-certificates');
const { onSite } = require('./sign-in-rules');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(test, ms = 8000) {
  const end = Date.now() + ms;
  while (!test() && Date.now() < end) await sleep(20);
  return test();
}

function framesOf(buffer) {
  const out = [];
  let rest = buffer;
  while (rest.length) {
    const space = rest.indexOf(0x20);
    const size = Number(rest.subarray(0, space).toString('latin1'));
    if (space < 0 || !size || rest.length < space + 1 + size) break;
    out.push(rest.subarray(space + 1, space + 1 + size).toString('utf8'));
    rest = rest.subarray(space + 1 + size);
  }
  return out;
}

async function tlsService(own, ca, { port = 0, answer = null } = {}) {
  let got = Buffer.alloc(0);
  const sockets = new Set();
  const server = tls.createServer({ cert: own.cert, key: own.key, ca: ca.cert, requestCert: true, rejectUnauthorized: true }, (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk]);
      if (answer) answer(socket, got);
    });
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  return {
    port: server.address().port,
    lines: () => framesOf(got),
    clients: () => [...sockets].map((s) => s.getPeerCertificate().subject.CN),
    close: () => new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(resolve);
    }),
  };
}

async function internalTlsChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-tls-'));
  const ca = makeCertificate('Scholaryx check CA');
  const service = makeCertificate('service', ca);
  const client = makeCertificate('scholaryx-server', ca);
  const files = { SCX_TLS_CA: ['ca.pem', ca.cert], SCX_TLS_CERT: ['client.pem', client.cert], SCX_TLS_KEY: ['client.key', client.key] };
  const env = {};
  for (const [name, [file, text]] of Object.entries(files)) {
    env[name] = path.join(tmp, file);
    fs.writeFileSync(env[name], text, { mode: 0o600 });
  }
  const quiet = { warn() {}, log() {}, error() {} };
  try {
    await check('copy of the logs asvs3 16.4.3: lines go out over TLS with the certificate of this server, wait while the service is away, and a service nobody vouches for gets none', async () => {
      const { createLogForward, targetOf } = require('../../server/lib/log-forward');
      const first = await tlsService(service, ca);
      const to = { ...env, SCX_LOG_TO: `tls://127.0.0.1:${first.port}` };
      const copy = createLogForward(targetOf(to), { env: to, log: quiet, host: 'unit host', waits: [50] });
      let again = null;
      try {
        copy.send('server', 'warn', 'ข้อความแรก');
        copy.send('history', 'info', '{"action":"x"}');
        assert.ok(await until(() => first.lines().length === 2), 'two lines');
        assert.match(first.lines()[0], /^<132>1 \d{4}-\d\d-\d\dT[\d:.]+Z unithost scholaryx \d+ server - \ufeffข้อความแรก$/);
        assert.match(first.lines()[1], /^<110>1 .* history - \ufeff\{"action":"x"\}$/);
        assert.deepEqual(first.clients(), ['scholaryx-server']);
        await first.close();
        await sleep(60);
        copy.send('server', 'error', 'while away');
        assert.equal(copy.waiting(), 1);
        again = await tlsService(service, ca, { port: first.port });
        assert.ok(await until(() => again.lines().some((l) => l.includes('while away'))), 'sent when it is back');
      } finally {
        await copy.close();
        if (again) await again.close();
      }
      const stranger = makeCertificate('service');
      const fake = await tlsService(stranger, ca);
      const wrong = { ...env, SCX_LOG_TO: `tls://127.0.0.1:${fake.port}` };
      const refused = createLogForward(targetOf(wrong), { env: wrong, log: quiet, waits: [20] });
      refused.send('server', 'info', 'secret line');
      await sleep(300);
      assert.deepEqual([fake.lines(), refused.waiting()], [[], 1]);
      await refused.close();
      await fake.close();
    });

    await check('copy of the logs asvs3 12.3.1: nothing leaves this computer unencrypted, and too many waiting lines are counted, not kept', async () => {
      const { createLogForward, targetOf } = require('../../server/lib/log-forward');
      assert.equal(targetOf({}), null);
      for (const bad of ['tcp://logs.example.edu:514', 'logs.example.edu:6514', 'tls://logs.example.edu', 'udp://127.0.0.1:514']) assert.throws(() => targetOf({ SCX_LOG_TO: bad }), (err) => err.code === 'log_to', bad);
      assert.throws(() => targetOf({ SCX_LOG_TO: 'tls://logs.example.edu:6514', SCX_TLS_CERT: env.SCX_TLS_CERT }), /belong together/);
      const gone = await tlsService(service, ca);
      const to = { ...env, SCX_LOG_TO: `tls://127.0.0.1:${gone.port}` };
      await gone.close();
      const copy = createLogForward(targetOf(to), { env: to, log: quiet, waits: [30], kept: 3 });
      for (let i = 1; i <= 5; i += 1) copy.send('server', 'info', `line ${i}`);
      const back = await tlsService(service, ca, { port: gone.port });
      assert.ok(await until(() => back.lines().length === 4));
      const texts = back.lines().map((l) => l.split('\ufeff')[1]);
      assert.match(texts[0], /^2 line\(s\) were not sent/);
      assert.deepEqual(texts.slice(1), ['line 3', 'line 4', 'line 5']);
      await copy.close();
      await back.close();
    });

    await check('copy of the logs asvs3 16.4.3: a running server sends its log and its change history', async () => {
      const logs = await tlsService(service, ca);
      try {
        await onSite(root, { env: { ...env, SCX_LOG_TO: `tls://127.0.0.1:${logs.port}` } }, async (site) => {
          const b = site.browser();
          await b.signIn('admin');
          const saved = await b.call('POST', '/api/admin/features', { body: { changes: { feedback: false }, password: site.passwordOf('admin') } });
          assert.equal(saved.status, 200, JSON.stringify(saved.data));
          assert.ok(await until(() => logs.lines().some((l) => / history - /.test(l) && l.includes('"features_changed"'))), 'the change history');
          assert.ok(logs.lines().some((l) => / server - /.test(l)), 'the server log');
        });
      } finally {
        await logs.close();
      }
    });

    await check('virus scan asvs3 12.3.4: a scanner on another computer is reached over TLS, and one without a certificate we trust is not', async () => {
      const { createVirusScan } = require('../../server/lib/file-checks/virus-scan');
      const clamd = (socket, got) => {
        if (got.includes('zPING')) socket.write('PONG\0');
        else if (got.subarray(-4).equals(Buffer.alloc(4))) socket.write('stream: OK\0');
      };
      const scanner = await tlsService(service, ca, { answer: clamd });
      const pinged = await tlsService(service, ca, { answer: clamd });
      const fake = await tlsService(makeCertificate('service'), ca, { answer: clamd });
      const at = (port) => createVirusScan({ env: { ...env, SCX_CLAMAV: `tls://127.0.0.1:${port}` }, log: quiet });
      const before = { ...process.env };
      Object.assign(process.env, env);
      try {
        await at(scanner.port).scan(Buffer.from('%PDF-1.4'));
        assert.equal(await at(pinged.port).state(), 'virus_scan_ok');
        await assert.rejects(at(fake.port).scan(Buffer.from('%PDF-1.4')), (err) => err.code === 'virus_scan_down');
      } finally {
        for (const name of Object.keys(env)) {
          if (before[name] === undefined) delete process.env[name];
          else process.env[name] = before[name];
        }
        for (const s of [scanner, pinged, fake]) await s.close();
      }
    });

    await check('database asvs3 12.3.5, 13.2.1: the server and the backup tools show their own certificate to PostgreSQL', () => {
      const { databaseTls } = require('../../server/lib/tls-peer');
      const { dumpSslEnv } = require('../../server/lib/backups/pg');
      const made = databaseTls({ ssl: true }, env);
      assert.deepEqual([made.rejectUnauthorized, made.cert.toString(), made.key.toString(), made.ca.at(-1)], [true, client.cert, client.key, ca.cert]);
      assert.ok(made.ca.length > 1, 'public authorities stay known');
      assert.deepEqual([databaseTls({ ssl: false }, env), databaseTls({ ssl: true }, {})], [false, { rejectUnauthorized: true }]);
      assert.deepEqual(dumpSslEnv({ ssl: true }, env), { PGSSLMODE: 'verify-full', PGSSLROOTCERT: env.SCX_TLS_CA, PGSSLCERT: env.SCX_TLS_CERT, PGSSLKEY: env.SCX_TLS_KEY });
      assert.deepEqual(dumpSslEnv({ ssl: true }, {}), { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' });
    });

    await check('https asvs3 12.3.3, 12.3.5: this server can answer over TLS only, and let in only a proxy that shows a certificate of our authority', async () => {
      const own = { SCX_TLS_CA: env.SCX_TLS_CA, SCX_TLS_CERT: path.join(tmp, 'service.pem'), SCX_TLS_KEY: path.join(tmp, 'service.key') };
      fs.writeFileSync(own.SCX_TLS_CERT, service.cert);
      fs.writeFileSync(own.SCX_TLS_KEY, service.key, { mode: 0o600 });
      const ask = (port, url, { headers = {}, ...options } = {}) => new Promise((resolve) => {
        const req = https.get({ host: '127.0.0.1', port, path: url, headers, agent: false, servername: 'localhost', ca: ca.cert, ...options }, (res) => {
          let body = '';
          res.on('data', (d) => { body += d; });
          res.on('end', () => resolve({ status: res.statusCode, to: res.headers.location || '', body }));
          res.on('error', (err) => resolve({ refused: err.code || err.message }));
        });
        req.on('error', (err) => resolve({ refused: err.code || err.message }));
      });
      await onSite(root, { env: { ...own, SCX_HTTPS: '1' } }, async (site) => {
        const page = await ask(site.port, '/login', { headers: { Accept: 'text/html' } });
        assert.equal(page.status, 200, JSON.stringify(page));
        await assert.rejects(fetch(`${site.base}/login`), 'plain http gets no answer');
        assert.match(site.log(), /running on https:\/\/localhost/);
      });
      await onSite(root, { live: true, env: { ...own, SCX_HTTPS: 'proxy', SCX_TRUST_PROXY: 'true' } }, async (site) => {
        const shown = { cert: client.cert, key: client.key };
        const from = (proto) => ({ ...shown, headers: { Accept: 'text/html', Host: 'docs.example.edu', 'X-Forwarded-For': '203.0.113.5', 'X-Forwarded-Proto': proto } });
        assert.equal((await ask(site.port, '/login', from('https'))).status, 200);
        const plain = await ask(site.port, '/login', from('http'));
        assert.deepEqual([plain.status, plain.to], [308, 'https://docs.example.edu/login'], 'a visitor who reached the proxy without https is still sent on');
        const stranger = makeCertificate('scholaryx-server');
        for (const [who, options] of [['nobody', {}], ['a stranger', { cert: stranger.cert, key: stranger.key }]]) assert.ok((await ask(site.port, '/login', options)).refused, who);
      });
    });

    await check('https asvs3 12.3.3: a wrong setting stops the start, and a renewed certificate is used without a restart while a broken one is not', async () => {
      const { listenTls, renewListener } = require('../../server/lib/tls-peer');
      assert.deepEqual([listenTls({}), listenTls({ SCX_HTTPS: '0' })], [null, null]);
      assert.throws(() => listenTls({ SCX_HTTPS: 'yes' }), /SCX_HTTPS must be/);
      assert.throws(() => listenTls({ SCX_HTTPS: '1' }), /needs SCX_TLS_CERT/);
      assert.throws(() => listenTls({ SCX_HTTPS: 'proxy', SCX_TLS_CERT: env.SCX_TLS_CERT, SCX_TLS_KEY: env.SCX_TLS_KEY }), /needs SCX_TLS_CA/);
      assert.equal(listenTls({ ...env, SCX_HTTPS: 'proxy' }).ca, ca.cert, 'a public authority does not vouch for the proxy');
      const own = { SCX_HTTPS: '1', SCX_TLS_CERT: path.join(tmp, 'renew.pem'), SCX_TLS_KEY: path.join(tmp, 'renew.key') };
      const put = (made) => {
        fs.writeFileSync(own.SCX_TLS_KEY, made.key, { mode: 0o600 });
        fs.writeFileSync(own.SCX_TLS_CERT, made.cert);
      };
      put(makeCertificate('before', ca));
      const said = [];
      const server = https.createServer(listenTls(own), (req, res) => res.end('ok'));
      await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
      const end = renewListener(server, { env: own, everyMs: 20, log: { log: (l) => said.push(l), warn: (l) => said.push(l) } });
      const nameNow = () => new Promise((resolve, reject) => {
        const socket = tls.connect({ host: '127.0.0.1', port: server.address().port, ca: ca.cert }, () => {
          resolve(socket.getPeerCertificate().subject.CN);
          socket.destroy();
        });
        socket.on('error', reject);
      });
      try {
        assert.equal(await nameNow(), 'before');
        put(makeCertificate('after, with a longer name', ca));
        assert.ok(await until(() => said.some((l) => l.includes('is in use'))), said.join('\n'));
        assert.equal(await nameNow(), 'after, with a longer name');
        fs.writeFileSync(own.SCX_TLS_CERT, 'not a certificate');
        assert.ok(await until(() => said.some((l) => l.includes('could not be used'))));
        assert.equal(await nameNow(), 'after, with a longer name');
      } finally {
        end();
        await new Promise((resolve) => { server.close(resolve); });
      }
    });

    await check('readiness asvs3 12.3.3, 13.2.5: an unencrypted scanner elsewhere is a warning, and the firewall for outgoing connections is asked about', () => {
      const { checkReadiness } = require('../../server/lib/readiness');
      const states = (more) => Object.fromEntries(checkReadiness({
        config: { root: path.join(tmp, 'project', 'web'), app: {}, database: { adapter: 'json' } }, settings: { get: () => ({}) }, paths: { privateDir: tmp, uploads: tmp }, look: () => [], env: more,
      }).map((i) => [i.id, i.code]));
      assert.deepEqual([states({})['virus-scan'], states({}).outbound, states({}).history], ['virus_off', 'outbound', 'history']);
      assert.equal(states({ SCX_LOG_TO: 'tls://logs.example.edu:6514' }).history, 'history_sent');
      for (const [address, code] of [['10.0.0.9:3310', 'virus_plain'], ['127.0.0.1:3310', 'virus_on'], ['/run/clamd.ctl', 'virus_on'], ['tls://scan.example.edu:3311', 'virus_on']]) assert.equal(states({ SCX_CLAMAV: address })['virus-scan'], code, address);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { internalTlsChecks };
