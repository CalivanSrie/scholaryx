'use strict';

/**
 * The server's own plumbing (server/index.js, server/lib/static.js, http.js, error-page.js):
 *   - an address that cannot be read is a 400, not a "server error" in the log
 *   - error pages never link to another site, also for "/.//other.site" (tidied to "//other.site")
 *   - a JSON body over the limit gets a 413 answer, not a cut connection (which looks like "no network")
 *   - an upload refused before or while it is read still gets its answer, and the kept connection stays good
 *   - a body sent to a page that does not read it is dropped only up to a limit, then the connection is closed
 *   - unchanged files answer 304 to a browser that has them
 *   - a download the visitor leaves part way closes the file (it stayed open for ever)
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const assert = require('node:assert/strict');

/** One request exactly as written (fetch would tidy the address first). */
function rawGet(base, target) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nAccept: text/html\r\nConnection: close\r\n\r\n`);
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (d) => { text += d; });
    socket.on('end', () => resolve({ status: Number(text.split(' ')[1]), text }));
    socket.on('error', reject);
  });
}

/**
 * One request on a kept connection (agent), with a body of `length` bytes of which `sent` are really sent.
 * Resolves { status, headers }, or { error } when the connection was cut instead of answered.
 */
function requestOn(agent, base, method, target, headers = {}, length = 0, sent = length) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve) => {
    const req = http.request({ host: hostname, port, method, path: target, agent, headers: length ? { ...headers, 'Content-Length': length } : headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.setTimeout(10000, () => req.destroy(new Error('no answer')));
    req.on('error', (err) => resolve({ error: err.code || err.message }));
    req.end(sent ? Buffer.alloc(sent, 0x41) : undefined);
  });
}

async function serverCoreChecks({ check, call, base, signIn, currentCookie }) {
  await check('server: an unreadable address is a bad request, not a server error', async () => {
    const r = await rawGet(base, '//');
    assert.equal(r.status, 400);
  });

  await check('server: error pages never link to another site', async () => {
    for (const target of ['/.//evil.example', '/a/..//evil.example/x', '/%2e//evil.example']) {
      const r = await rawGet(base, target);
      assert.equal(r.status, 404, target);
      assert.doesNotMatch(r.text, /href="\/\/|href="\/\\/, `${target}: a link to another site`);
    }
  });

  await check('server: a JSON body over the limit gets 413, not a cut connection', async () => {
    const big = JSON.stringify({ identifier: 'x'.repeat(200 * 1024), password: 'y' });
    const r = await call('POST', '/api/auth/passkey/options', { body: big });
    assert.equal(r.status, 413);
    assert.equal(r.data.error, 'payload_too_large');
    const after = await call('GET', '/api/branding');
    assert.equal(after.status, 200, 'the server still answers');
  });

  await check('server: an upload refused before it is read (unknown request, too large, signed out) still gets its answer', async () => {
    const { POLICIES } = require('../../server/lib/uploads');
    await signIn('64000001', 'scholaryx-demo');
    const upload = { 'User-Agent': 'node', 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'scan.pdf' };
    const signedIn = { ...upload, Cookie: currentCookie() };
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      for (const [target, headers, length, status] of [
        ['/api/requests/no-such-request/files', signedIn, 2048, 404],
        ['/api/me/avatar', signedIn, POLICIES.avatar.maxBytes + 1, 413],
        ['/api/requests/no-such-request/files', signedIn, POLICIES.student.maxBytes + 1, 413],
        ['/api/staff/items/no-such-item/file', signedIn, 512 * 1024, 403],
        ['/api/me/avatar', upload, POLICIES.avatar.maxBytes, 401],
        ['/api/no-such-upload', signedIn, 512 * 1024, 404],
      ]) {
        const r = await requestOn(agent, base, 'POST', target, headers, length);
        assert.equal(r.status, status, `${target} (${length} bytes): ${r.error || ''}`);
        // The kept connection is still good for the next request (it used to be cut a moment later).
        const next = await requestOn(agent, base, 'GET', '/api/branding');
        assert.equal(next.status, 200, `after ${target} (${length} bytes): ${next.error || ''}`);
      }
      // A body far over the limit is not read to the end: the answer comes at once and closes the connection.
      const huge = await requestOn(agent, base, 'POST', '/api/me/avatar', signedIn, 1024 * 1024 * 1024, 64 * 1024);
      assert.equal(huge.status, 413, huge.error);
      assert.equal(huge.headers.connection, 'close');
      assert.equal((await requestOn(agent, base, 'GET', '/api/branding')).status, 200);
    } finally {
      agent.destroy();
    }
  });

  await check('server: a body sent to a page (not the API) is not read without end', async () => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const contactOn = (await requestOn(agent, base, 'GET', '/contact')).status === 200;
      const text = { 'Content-Type': 'text/plain', Accept: 'text/html' };
      for (const [method, target, status] of [
        ['POST', '/login', 405],
        ['PUT', '/no-such-page', 405],
        ['DELETE', '/css/base/reset.css', 405],
        ['GET', '/no-such-page', 404],
        ['GET', '/css/base/reset.css', 200],
        ['POST', '//', 400],
        ['POST', '/contact', contactOn ? 415 : 405],
      ]) {
        // A small body is dropped and answered, and the kept connection stays good.
        const small = await requestOn(agent, base, method, target, text, 2048);
        assert.equal(small.status, status, `${method} ${target}: ${small.error || ''}`);
        assert.equal(small.headers.connection, 'keep-alive', `${method} ${target}`);
        assert.equal((await requestOn(agent, base, 'GET', '/api/branding')).status, 200, `after ${method} ${target}`);
        // A body far over the limit is not read to the end: the answer closes the connection.
        const huge = await requestOn(agent, base, method, target, text, 1024 * 1024 * 1024, 64 * 1024);
        assert.equal(huge.status, status, `${method} ${target} (huge): ${huge.error || ''}`);
        assert.equal(huge.headers.connection, 'close', `${method} ${target} (huge)`);
        assert.equal((await requestOn(agent, base, 'GET', '/api/branding')).status, 200, `after ${method} ${target} (huge)`);
      }
    } finally {
      agent.destroy();
    }
  });

  await check('server: unchanged files answer 304', async () => {
    const first = await call('GET', '/css/base/reset.css');
    const etag = first.headers.get('etag');
    assert.ok(etag, 'no ETag');
    assert.equal((await call('GET', '/css/base/reset.css', { headers: { 'If-None-Match': etag } })).status, 304);
    assert.equal((await call('GET', '/css/base/reset.css', { headers: { 'If-None-Match': 'W/"other"' } })).status, 200);
  });

  await check('server: a download left part way closes the file', async () => {
    const { sendFile, sendMedia } = require('../../server/lib/static');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-stream-'));
    const file = path.join(dir, 'clip.webm');
    fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024));
    const opened = [];
    const createReadStream = fs.createReadStream;
    fs.createReadStream = (...args) => {
      const s = createReadStream(...args);
      opened.push(s);
      return s;
    };
    let settled = 0;
    const server = http.createServer((req, res) => {
      (req.url === '/media' ? sendMedia : sendFile)(req, res, file).catch(() => {}).finally(() => { settled += 1; });
    });
    try {
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      for (const p of ['/file', '/media']) {
        await new Promise((resolve) => {
          const req = http.get(`http://127.0.0.1:${server.address().port}${p}`, (res) => res.once('data', () => { req.destroy(); resolve(); }));
          req.on('error', resolve);
        });
      }
      for (let i = 0; i < 40 && settled < 2; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(opened.length, 2);
      assert.ok(opened.every((s) => s.destroyed), 'a file is still open');
      assert.equal(settled, 2, 'a request is still waiting');
    } finally {
      fs.createReadStream = createReadStream;
      opened.forEach((s) => s.destroy());
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { serverCoreChecks };
