// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');

const codeOf = (p) => p.then(() => 'ok', (e) => `${e.status} ${e.code}`);

async function fakeClamd(answer = () => 'stream: OK') {
  const seen = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let got = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk]);
      const end = got.indexOf(0);
      if (end < 0) return;
      const command = got.toString('latin1', 0, end);
      if (command === 'zPING') {
        socket.end('PONG\0');
        return;
      }
      if (command !== 'zINSTREAM') {
        socket.end('UNKNOWN COMMAND\0');
        return;
      }
      const parts = [];
      for (let at = end + 1; at + 4 <= got.length;) {
        const size = got.readUInt32BE(at);
        if (!size) {
          const file = Buffer.concat(parts);
          seen.push(file);
          const text = answer(file);
          if (text !== null) socket.end(text ? `${text}\0` : '');
          return;
        }
        if (at + 4 + size > got.length) return;
        parts.push(got.subarray(at + 4, at + 4 + size));
        at += 4 + size;
      }
    });
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return {
    seen,
    address: `127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => {
      for (const s of sockets) s.destroy();
      server.close(done);
    }),
  };
}

async function virusScanChecks({ check, root }) {
  const { createVirusScan, targetOf } = require('../../server/lib/file-checks/virus-scan');
  const { checkUpload } = require('../../server/lib/file-checks/pool');
  const logged = [];
  const log = { error: (t) => logged.push(t), warn: (t) => logged.push(t) };
  const scanWith = (address, given = {}) => createVirusScan({ env: { SCX_CLAMAV: address }, log, ...given });

  await check('virus scan: the address is a host with a port or a socket path, and anything else is called wrong instead of being left out', async () => {
    assert.equal(targetOf(''), null);
    assert.equal(targetOf('  '), null);
    assert.deepEqual(targetOf('127.0.0.1:3310'), { host: '127.0.0.1', port: 3310 });
    assert.deepEqual(targetOf('clamav'), { host: 'clamav', port: 3310 });
    assert.deepEqual(targetOf('[::1]:4000'), { host: '::1', port: 4000 });
    assert.deepEqual(targetOf('/run/clamav/clamd.ctl'), { path: '/run/clamav/clamd.ctl' });
    for (const bad of ['127.0.0.1:0', '127.0.0.1:99999', 'tcp://127.0.0.1:3310', 'a b', 'user@host', 'host:port']) assert.deepEqual(targetOf(bad), { invalid: true }, bad);
  });

  await check('virus scan: with no address set nothing is contacted and files are taken as before', async () => {
    const off = createVirusScan({ env: {}, log });
    await off.scan(files.PDF.ok);
    assert.equal(await off.state(), null);
    assert.equal((await checkUpload(files.PDF.ok, 'student')).ext, 'pdf');
  });

  await check('virus scan: the scanner gets the whole file, a clean one passes and one with a find is refused without telling its name to the sender', async () => {
    const clamd = await fakeClamd((file) => (file.includes('bad-mark') ? 'stream: Test.Mark-1 FOUND' : 'stream: OK'));
    try {
      const big = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
      const scan = scanWith(clamd.address);
      assert.equal(await codeOf(scan.scan(big)), 'ok');
      assert.ok(clamd.seen[0].equals(big));
      logged.length = 0;
      const err = await scan.scan(Buffer.from('xx bad-mark xx')).then(() => null, (e) => e);
      assert.deepEqual([err.status, err.code, err.detail], [422, 'file_infected', undefined]);
      assert.ok(!JSON.stringify({ ...err, message: err.message }).includes('Test.Mark'));
      assert.deepEqual(logged, ['[virus-scan] an upload was refused: Test.Mark-1']);
      assert.equal(await scan.state(), 'virus_scan_ok');
    } finally {
      await clamd.close();
    }
  });

  await check('virus scan: when the scanner is gone, silent, slow, gives an error or has a wrong address, the file is refused', async () => {
    for (const answer of ['', 'INSTREAM size limit exceeded. ERROR', 'stream: OK FOUNDX', 'OK', 'stream: OK\nstream: OK']) {
      const clamd = await fakeClamd(() => answer);
      try {
        assert.equal(await codeOf(scanWith(clamd.address).scan(files.PDF.ok)), '503 virus_scan_down', JSON.stringify(answer));
      } finally {
        await clamd.close();
      }
    }
    const silent = await fakeClamd(() => null);
    assert.equal(await codeOf(scanWith(silent.address, { scanMs: 150 }).scan(files.PDF.ok)), '503 virus_scan_down');
    await silent.close();
    assert.equal(await codeOf(scanWith(silent.address).scan(files.PDF.ok)), '503 virus_scan_down');
    assert.equal(await scanWith(silent.address).state(), 'virus_scan_unreachable');
    assert.equal(await codeOf(scanWith('tcp://x').scan(files.PDF.ok)), '503 virus_scan_down');
    assert.equal(await scanWith('tcp://x').state(), 'virus_scan_bad_setting');
  });

  await check('virus scan: only a few files are scanned at once, and the places are free again afterwards', async () => {
    const clamd = await fakeClamd(() => null);
    try {
      const scan = scanWith(clamd.address, { atOnce: 2, scanMs: 200 });
      const answers = await Promise.all([1, 2, 3].map(() => codeOf(scan.scan(files.PDF.ok))));
      assert.deepEqual(answers.sort(), ['503 file_check_busy', '503 virus_scan_down', '503 virus_scan_down']);
      assert.equal(await codeOf(scan.scan(files.PDF.ok)), '503 virus_scan_down');
    } finally {
      await clamd.close();
    }
  });

  await check('virus scan: an upload with a find, or while the scanner is gone, saves nothing; a file refused by its content is not sent to the scanner', async () => {
    let answer = 'stream: Test.Mark-1 FOUND';
    const clamd = await fakeClamd(() => answer);
    const before = process.env.SCX_CLAMAV;
    const { error, warn } = console;
    const w = await require('./issues').issuesWorld(root);
    try {
      process.env.SCX_CLAMAV = clamd.address;
      console.error = () => {};
      console.warn = () => {};
      const me = await w.user('student');
      const send = () => codeOf(w.x.upload(me, files.WEBP.lossy, 'a.webp'));
      assert.equal(await send(), '422 file_infected');
      assert.deepEqual(await w.x.files.list(me.id), []);
      const count = clamd.seen.length;
      assert.match(await codeOf(checkUpload(files.PDF.javascript, 'student')), /^422 file_unsafe/);
      assert.equal(clamd.seen.length, count);
      answer = 'stream: OK';
      assert.equal(await send(), 'ok');
      await clamd.close();
      assert.equal(await send(), '503 virus_scan_down');
      assert.equal((await w.x.files.list(me.id)).length, 1);
    } finally {
      Object.assign(console, { error, warn });
      if (before === undefined) delete process.env.SCX_CLAMAV;
      else process.env.SCX_CLAMAV = before;
      await clamd.close().catch(() => {});
      w.cleanup();
    }
  });

  await check('virus scan: System health shows the scanner only when it is set, and fails while it does not answer', async () => {
    const { healthWorld } = require('./health');
    const clamd = await fakeClamd();
    const w = await healthWorld(root);
    try {
      const look = async (env) => (await w.make({ env, sso: () => ({ ready: false }) }).check()).probes.find((p) => p.key === 'connections');
      const off = await look({});
      assert.ok(!('virusScan' in off.value));
      const on = await look({ SCX_CLAMAV: clamd.address });
      assert.deepEqual([on.status, on.value.virusScan, on.detail], ['ok', 'virus_scan_ok', []]);
      await clamd.close();
      const gone = await look({ SCX_CLAMAV: clamd.address });
      assert.deepEqual([gone.status, gone.value.virusScan, gone.detail], ['fail', 'virus_scan_unreachable', ['virus_scan_unreachable']]);
    } finally {
      await clamd.close().catch(() => {});
      w.cleanup();
    }
  });

  await check('virus scan: every answer has its words in both languages, and the setting is in the example file', async () => {
    for (const lang of ['en', 'th']) {
      const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const key of ['error.code.file_infected', 'error.code.virus_scan_down', 'health.conn.virusScan', ...['ok', 'unreachable', 'bad_answer', 'bad_setting'].map((k) => `health.detail.virus_scan_${k}`)]) assert.ok(words[key], `${lang} ${key}`);
    }
    assert.match(fs.readFileSync(path.join(root, '..', '.env.example'), 'utf8'), /^SCX_CLAMAV=$/m);
  });
}

module.exports = { virusScanChecks };
