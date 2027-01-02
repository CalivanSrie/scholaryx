'use strict';

const http = require('node:http');
const assert = require('node:assert/strict');
const msg = require('../../server/lib/messages');

async function dosLimitChecks({ check, call, upload, base, signIn, currentCookie }) {
  await check('contact message: a 64 KB body of repeated "<a" is answered in under 200 ms', () => {
    for (const body of ['<a'.repeat(32768), ' \n'.repeat(32768), `${'<a '.repeat(21000)}`]) {
      const started = process.hrtime.bigint();
      msg.validateSubmission('contact', { name: 'x', email: 'a@b.co', subject: 'hi', body, category: '' });
      msg.validateSubmission('qa', { body });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      assert.ok(ms < 200, `took ${ms} ms`);
    }
    assert.equal(msg.validateSubmission('contact', { name: 'x', email: 'a@b.co', subject: 'hi', body: 'a <b> c' }).errors.body, 'no_html');
    assert.equal(msg.validateSubmission('contact', { name: 'x', email: 'a@b.co', subject: 'hi', body: 'a < b and 1<a' }).errors.body, undefined);
  });

  await check('uploads: past two at once per account the next is refused before its body is read; a size over the limit is refused by its header', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const cookie = currentCookie();
    const target = new URL(base);
    const open = () => new Promise((resolve) => {
      const req = http.request({
        host: target.hostname, port: target.port, method: 'POST', path: '/api/requests/none/files',
        headers: { Cookie: cookie, 'User-Agent': 'node', 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'a.pdf', 'Content-Length': 5000 },
      });
      req.on('error', () => {});
      req.write('%PDF-');
      setTimeout(() => resolve(req), 150);
    });
    const held = [await open(), await open()];
    try {
      const third = await upload('/api/requests/none/files', Buffer.from('%PDF-1.4'), 'a.pdf');
      assert.equal(third.status, 429);
      assert.equal(third.data.error, 'too_many_uploads');
    } finally {
      for (const r of held) r.destroy();
    }
    await new Promise((r) => setTimeout(r, 200));
    const huge = await upload('/api/requests/none/files', Buffer.from('x'), 'a.pdf', { headers: { 'Content-Length': String(11 * 1024 * 1024) } }).catch(() => ({ status: 0 }));
    assert.ok([0, 413].includes(huge.status));
    const after = await upload('/api/requests/none/files', Buffer.from('%PDF-1.4'), 'a.pdf');
    assert.notEqual(after.status, 429, 'the slots are free again');
  });
}

module.exports = { dosLimitChecks };
