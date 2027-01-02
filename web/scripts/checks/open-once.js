// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');

const hex = () => crypto.randomBytes(16).toString('hex');

async function looksFirst(run) {
  const real = { existsSync: fs.existsSync, stat: fsp.stat, access: fsp.access, statSync: fs.statSync };
  const seen = [];
  const watch = (owner, name) => { owner[name] = (...args) => { seen.push(`${name} ${args[0]}`); return real[name].apply(owner, args); }; };
  watch(fs, 'existsSync');
  watch(fs, 'statSync');
  watch(fsp, 'stat');
  watch(fsp, 'access');
  try {
    return { out: await run(), seen };
  } finally {
    Object.assign(fs, { existsSync: real.existsSync, statSync: real.statSync });
    Object.assign(fsp, { stat: real.stat, access: real.access });
  }
}

async function get(serve, headers = {}) {
  const server = http.createServer((req, res) => { serve(req, res).then((sent) => { if (sent === false) { res.statusCode = 404; res.end(); } }, (err) => res.destroy(err)); });
  await new Promise((go) => { server.listen(0, '127.0.0.1', go); });
  try {
    return await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/js/a.js', headers, agent: false }, (res) => {
        const parts = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
        res.on('error', reject);
      }).on('error', reject);
    });
  } finally {
    server.close();
  }
}

async function openOnceChecks({ check }) {
  const vault = require('../../server/lib/vault');
  const secrets = { SCX_RECORDS_KEY: crypto.randomBytes(32).toString('base64url'), SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url') };
  vault.initVault({ secret: (n) => secrets[n] || '', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-open-once-'));
  try {
    await check('open once: the evidence, slips and files of cases are read with one open, without looking first whether they are there', async () => {
      const areas = {
        activities: [require('../../server/lib/activities/files').createFileArea(tmp), 'person-1'],
        assistance: [require('../../server/lib/assistance/files').createFileArea(tmp, 'assist-evidence'), 'person-1'],
        fees: [require('../../server/lib/fees/files').createSlipArea(tmp), 'person-1'],
        thesis: [require('../../server/lib/integrity/files').createFileStore(tmp, 'thesis'), '6400001'],
      };
      for (const [name, [area, owner]] of Object.entries(areas)) {
        const saved = await area.save(owner, files.PDF.ok);
        const { out, seen } = await looksFirst(() => area.read(owner, saved.id));
        assert.deepEqual([out.buffer.equals(files.PDF.ok), out.mime], [true, 'application/pdf'], name);
        assert.deepEqual(seen, [], name);
        assert.equal(await area.read(owner, saved.id.replace(/[a-f0-9]{32}$/, hex())), null, `${name}: not there`);
        assert.equal(await area.read(owner, '../../x'), null);
      }
    });

    await check('open once: an uploaded table that waits for the import is read from the file whose age was checked', async () => {
      const { createTokenStore } = require('../../server/lib/imports');
      const dir = path.join(tmp, 'imports');
      let now = Date.now();
      const store = createTokenStore(dir, { now: () => now });
      const token = store.save('u1', { type: 't', rows: [1] });
      const { out, seen } = await looksFirst(async () => store.load('u1', token, 't'));
      assert.deepEqual([out.rows, seen.filter((s) => s.includes('.bin'))], [[1], []]);
      now += 24 * 3600e3;
      assert.throws(() => store.load('u1', token, 't'), (e) => e.status === 410);
      assert.throws(() => store.load('u1', token, 't'), (e) => e.status === 404);
    });

    await check('open once: a form file is known by its content, so one put in its place with the same size and time is checked again before it is sent', async () => {
      const forms = path.join(tmp, 'forms');
      fs.mkdirSync(forms, { recursive: true });
      const full = path.join(forms, 'form.pdf');
      const routes = {};
      require('../../server/api/documents').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        config: { app: {}, root: tmp }, db: { getItem: async () => ({ id: 'i', kind: 'form', file: 'form.pdf', fileName: 'form.pdf' }), incrementItemUse: async () => {} },
        access: { is: { student: () => true } }, features: { on: () => true }, settings: { get: () => ({}) }, formsDir: forms,
      });
      const download = async () => {
        const res = { writeHead(status) { this.status = status; }, end(body) { this.body = body; }, setHeader() {} };
        await routes['GET /api/items/:id/download']({ req: { headers: {} }, res, params: { id: 'i' } });
        return res.body;
      };
      const dir = process.env.SCX_FORMS_DIR;
      const time = new Date('2026-01-05T03:00:00Z');
      const error = console.error;
      fs.writeFileSync(full, files.PDF.ok);
      fs.utimesSync(full, time, time);
      process.env.SCX_FORMS_DIR = forms;
      console.error = () => {};
      try {
        assert.ok((await download()).equals(files.PDF.ok));
        fs.writeFileSync(full, Buffer.alloc(files.PDF.ok.length, 0x20));
        fs.utimesSync(full, time, time);
        await assert.rejects(download(), (e) => e.status === 404 && e.code === 'file_missing');
        fs.truncateSync(full, 200 * 1024 * 1024);
        await assert.rejects(download(), (e) => e.status === 404, 'larger than a form may be');
      } finally {
        console.error = error;
        if (dir === undefined) delete process.env.SCX_FORMS_DIR;
        else process.env.SCX_FORMS_DIR = dir;
      }
    });

    await check('open once: a script that changed after its version was looked up is not kept by browsers for a year', async () => {
      const { sendFile } = require('../../server/lib/static');
      const file = path.join(tmp, 'a.js');
      fs.writeFileSync(file, 'one');
      const headers = { 'Cache-Control': 'public, max-age=31536000, immutable' };
      const before = fs.statSync(file);
      const same = await get((req, res) => sendFile(req, res, file, { headers, seen: before }));
      assert.deepEqual([same.status, same.headers['cache-control'], same.body.toString()], [200, headers['Cache-Control'], 'one']);
      fs.writeFileSync(file, 'other');
      const changed = await get((req, res) => sendFile(req, res, file, { headers, seen: before }));
      assert.deepEqual([changed.headers['cache-control'], changed.body.toString()], ['no-cache', 'other']);
    });

    await check('open once: a backup never takes the place of another file, a picture is written once, and one deleted meanwhile is written again', async () => {
      const { moveToNew, touchOrWrite } = require('../../server/lib/open-once');
      const [from, to] = [path.join(tmp, 'ready'), path.join(tmp, 'kept')];
      fs.writeFileSync(from, 'new');
      moveToNew(from, to);
      assert.deepEqual([fs.readFileSync(to, 'utf8'), fs.existsSync(from)], ['new', false]);
      fs.writeFileSync(from, 'second');
      const link = fs.linkSync;
      try {
        assert.throws(() => moveToNew(from, to), (e) => e.code === 'EEXIST');
        fs.linkSync = () => { throw Object.assign(new Error('no links here'), { code: 'EPERM' }); };
        assert.throws(() => moveToNew(from, to), (e) => e.code === 'EEXIST');
        moveToNew(from, `${to}2`);
      } finally {
        fs.linkSync = link;
      }
      assert.deepEqual([fs.readFileSync(to, 'utf8'), fs.readFileSync(`${to}2`, 'utf8'), fs.existsSync(from)], ['new', 'second', false]);
      let written = 0;
      const picture = path.join(tmp, 'p.webp');
      const write = () => { written += 1; fs.writeFileSync(picture, 'p'); };
      touchOrWrite(picture, write);
      touchOrWrite(picture, write);
      fs.rmSync(picture);
      touchOrWrite(picture, write);
      assert.equal(written, 2);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { openOnceChecks };
