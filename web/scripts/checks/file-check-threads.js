// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');

const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const quiet = { error() {} };

function slowWordFile(tags = 700000) {
  const { zipFiles } = require('../../server/lib/imports/xlsx');
  let body = '';
  for (let i = 0; i < tags; i += 1) body += `<a b="${((i * 2654435761) % 4294967296).toString(36)}"/>`;
  return zipFiles([
    { name: '[Content_Types].xml', data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${WORD_TYPE}"/></Types>` },
    { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/document.xml', data: `<w:document>${body}</w:document>` },
  ]);
}

const outcome = async (fn) => {
  try {
    return { value: await fn() };
  } catch (err) {
    return { status: err.status, code: err.code, detail: err.detail, name: err.constructor.name };
  }
};

async function fileCheckThreadChecks({ check, root }) {
  const { inspect, POLICIES } = require('../../server/lib/uploads');
  const { checkUpload, readSheet, createPool } = require('../../server/lib/file-checks/pool');
  const { writeXlsx, readXlsx } = require('../../server/lib/imports/xlsx');

  await check('file checks: a file checked in its own thread gets the same answer as a direct check, for every kind of file and upload', async () => {
    const book = writeXlsx([{ name: 'a', rows: [['student_id', 'name'], ['64000001', 'สมหญิง']] }]);
    const samples = { empty: Buffer.alloc(0), text: Buffer.from('a,b\n1,2\n'), book, cutBook: book.subarray(0, book.length - 9), png: files.PNG, jpeg: files.JPEG, notBuffer: 'x' };
    for (const [kind, set] of Object.entries({ pdf: files.PDF, docx: files.DOCX, webp: files.WEBP, webm: files.WEBM || {} })) {
      for (const [name, data] of Object.entries(set)) if (Buffer.isBuffer(data)) samples[`${kind} ${name}`] = data;
    }
    let passed = 0;
    for (const purpose of Object.keys(POLICIES)) {
      for (const [name, data] of Object.entries(samples)) {
        const direct = await outcome(() => inspect(data, purpose));
        assert.deepEqual(await outcome(() => checkUpload(data, purpose)), direct, `${purpose}: ${name}`);
        if (direct.value) passed += 1;
      }
    }
    assert.ok(passed > 10, `${passed} passed`);
    assert.deepEqual(await readSheet(book, { maxRows: 10 }), readXlsx(book, { maxRows: 10 }));
    assert.equal((await outcome(() => readSheet(book, { maxRows: 1 }))).name, 'Broken');
    const kept = Buffer.from(book);
    await checkUpload(book, 'import');
    assert.ok(book.equals(kept) && book.length > 0, 'the bytes that are saved afterwards are untouched');
    assert.match(await outcome(() => checkUpload(book, 'nothing')).then((r) => r.name), /Error/);
  });

  await check('file checks: while a slow file is checked, the rest of the server goes on', async () => {
    const slow = slowWordFile();
    let done = false;
    let turns = 0;
    const wait = checkUpload(slow, 'submission').then((r) => r, (err) => err).finally(() => { done = true; });
    while (!done) {
      await new Promise((r) => setImmediate(r));
      turns += 1;
    }
    const r = await wait;
    assert.ok(r.ext === 'docx' || r.detail === 'too_complex', JSON.stringify(r));
    assert.ok(turns > 100, `${turns} turns of the event loop during the check`);
  });

  await check('file checks: a check that does not end or eats memory is stopped and the file refused, a crash or a long line refuses the file, and later files are still checked', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-checkthread-'));
    try {
      const file = path.join(tmp, 'worker.js');
      fs.writeFileSync(file, `const { serve } = require(${JSON.stringify(path.join(root, 'server', 'lib', 'file-checks', 'channel.js'))});
        serve(({ task }) => {
          if (task === 'forever') for (;;) Math.random();
          if (task === 'memory') { const all = []; for (;;) all.push(new Array(1000).fill(all.length)); }
          if (task === 'crash') throw new Error('crash');
          if (task === 'exit') process.exit(3);
          return { value: task + Object.keys(process.env).filter((k) => /^(SCX_|NODE_)/.test(k)).length };
        });`);
      process.env.SCX_FILE_CHECK_PROBE = 'secret';
      const pool = createPool({ file, log: quiet, size: 1, runMs: 1500, memoryMb: 32, maxWaiting: 1, waitMs: 10000 });
      const ask = (task) => outcome(() => pool.run(task, Buffer.from('x')));
      const refused = { status: 422, code: 'file_unsafe', detail: 'too_complex', name: 'UploadRejected' };
      const busy = { status: 503, code: 'file_check_busy', detail: undefined, name: 'HttpError' };
      const fine = { value: 'fine0' };
      assert.deepEqual(await ask('fine'), fine, 'and the thread is given no environment');
      assert.deepEqual(await ask('forever'), refused);
      assert.deepEqual(await ask('fine'), fine);
      assert.deepEqual(await ask('memory'), refused);
      assert.deepEqual(await ask('fine'), fine);
      assert.deepEqual(await ask('crash'), busy);
      assert.deepEqual(await ask('exit'), busy);
      const line = ['forever', 'fine', 'fine'].map(ask);
      assert.deepEqual(pool.state().threads + pool.state().closing, 1, 'one thread at a time');
      assert.deepEqual(await line[2], busy, 'the line is full');
      assert.deepEqual(await line[0], refused);
      assert.deepEqual(await line[1], fine, 'the next in line gets its turn');
      const short = createPool({ file, log: quiet, size: 1, runMs: 1500, waitMs: 50 });
      const both = ['forever', 'fine'].map((t) => outcome(() => short.run(t, Buffer.from('x'))));
      assert.deepEqual(await both[1], busy, 'waited too long');
      assert.deepEqual(await both[0], refused);
      const missing = createPool({ file: path.join(tmp, 'none.js'), log: quiet });
      assert.deepEqual(await outcome(() => missing.run('fine', Buffer.from('x'))), busy, 'never accepted unchecked');
      const idle = createPool({ file, log: quiet, size: 1, idleMs: 20 });
      await idle.run('fine', Buffer.from('x'));
      for (let i = 0; i < 200 && idle.state().threads + idle.state().closing; i += 1) await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(idle.state(), { threads: 0, waiting: 0, closing: 0 }, 'an unused thread is closed');
      const held = createPool({ file, log: quiet, size: 1 });
      const before = process.memoryUsage().rss;
      assert.deepEqual(await outcome(() => held.run('memory', Buffer.from('x'))), refused, 'with the limits the server uses');
      assert.ok(process.memoryUsage().rss - before < 200 * 1024 * 1024, 'the server does not grow with it');
      const from = Date.now();
      assert.deepEqual(await outcome(() => held.run('fine', Buffer.from('x'))), fine);
      assert.ok(Date.now() - from < 10000, 'the next file does not wait for the one that was stopped');
    } finally {
      delete process.env.SCX_FILE_CHECK_PROBE;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('file checks: the program that opens uploaded files may read the code of the server and nothing else: no keys, no data, no writing, no other program', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-checkrights-'));
    try {
      const secret = path.join(tmp, 'secrets.env');
      fs.writeFileSync(secret, 'SCX_RECORDS_KEY=1');
      const file = path.join(tmp, 'worker.js');
      const lib = path.join(root, 'server', 'lib');
      fs.writeFileSync(file, `const { serve } = require(${JSON.stringify(path.join(lib, 'file-checks', 'channel.js'))});
        const fs = require('node:fs');
        const tries = {
          code: () => fs.readFileSync(${JSON.stringify(path.join(lib, 'uploads.js'))}).length > 0,
          secret: () => fs.readFileSync(${JSON.stringify(secret)}, 'utf8'),
          folder: () => fs.readdirSync(${JSON.stringify(tmp)}),
          settings: () => fs.readFileSync(${JSON.stringify(path.join(root, 'config', 'app.json'))}).length,
          write: () => fs.writeFileSync(${JSON.stringify(path.join(tmp, 'left.txt'))}, 'x'),
          change: () => fs.appendFileSync(${JSON.stringify(path.join(lib, 'uploads.js'))}, ''),
          program: () => require('node:child_process').spawnSync(process.execPath, ['-v']).status,
          thread: () => new (require('node:worker_threads').Worker)('1', { eval: true }),
          network: () => process.permission.has('net'),
        };
        serve(({ task }) => {
          try { return { value: tries[task]() }; } catch (err) { return { value: err.code }; }
        });`);
      const pool = createPool({ file, log: quiet, size: 1 });
      const ask = (task) => pool.run(task, Buffer.from('x'));
      assert.equal(await ask('code'), true);
      for (const task of ['secret', 'folder', 'settings', 'write', 'change', 'program', 'thread']) assert.equal(await ask(task), 'ERR_ACCESS_DENIED', task);
      assert.equal(fs.existsSync(path.join(tmp, 'left.txt')), false);
      if (Number(process.versions.node.split('.')[0]) >= 25) assert.equal(await ask('network'), false, 'and no network');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('file checks: every upload goes through the threads: no server file checks a PDF, Word, Excel or video file directly', async () => {
    const server = path.join(root, 'server');
    const direct = [];
    for (const name of fs.readdirSync(server, { recursive: true })) {
      const rel = String(name).split(path.sep).join('/');
      if (!rel.endsWith('.js') || /^lib\/(file-checks\/|uploads\.js$|imports\/xlsx\.js$)/.test(rel)) continue;
      if (/(?<![.\w])(inspect|checkPdf|checkDocx|checkWebm|checkXlsx|readXlsx)\(/.test(fs.readFileSync(path.join(server, rel), 'utf8'))) direct.push(rel);
    }
    assert.deepEqual(direct, []);
  });

  await check('file checks: a clip with a huge number of tiny parts in its track list is refused before they are all kept in memory', async () => {
    const { checkWebm } = require('../../server/lib/file-checks/webm');
    const el = (id, data) => {
      const size = Buffer.alloc(8);
      size[0] = 1;
      size.writeUIntBE(data.length, 2, 6);
      return Buffer.concat([Buffer.from(id, 'hex'), size, data]);
    };
    const clip = (extra) => Buffer.concat([
      el('1a45dfa3', el('4282', Buffer.from('webm'))),
      el('18538067', Buffer.concat([el('1654ae6b', Buffer.concat([el('ae', el('86', Buffer.from('V_VP8'))), Buffer.from('ec80'.repeat(extra), 'hex')])), el('1f43b675', el('e7', Buffer.from([0])))])),
    ]);
    assert.equal(checkWebm(clip(50)).ok, true);
    assert.deepEqual(checkWebm(clip(20000)), { ok: false, reason: 'file_broken' });
  });

  await check('file checks: the room left for files is counted again after the check, since other uploads go on meanwhile', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-checkroom-'));
    try {
      const key = Buffer.alloc(32, 7).toString('base64url');
      require('../../server/lib/vault').useSecrets({ secret: () => key });
      const evidence = require('../../server/lib/records/evidence').createEvidenceStore(tmp);
      const work = require('../../server/lib/assignments/files').createFileArea(tmp);
      const full = () => Promise.reject(Object.assign(new Error('full'), { code: 'full' }));
      assert.equal((await outcome(() => evidence.save('64000001', files.PDF.ok, { room: full }))).code, 'full');
      assert.equal((await outcome(() => work.save('sec-1', 'user-1', files.PDF.ok, 'a.pdf', { room: full }))).code, 'full');
      assert.deepEqual(fs.readdirSync(tmp, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()), [], 'nothing is stored');
      assert.equal((await evidence.save('64000001', files.PDF.ok, { room: async () => {} })).ext, 'pdf');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { fileCheckThreadChecks, slowWordFile };
