// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);

async function harden2SmallChecks({ check }) {
  await check('harden2 H9-3: a reset link asked for while another one is setting the password does not work afterwards', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-harden2-'));
    try {
      const { register } = require('../../server/api/reset');
      const { hashPassword, verifyPassword } = require('../../server/lib/password');
      const user = { id: 'u1', studentId: 's-0001', name: 'S', email: 's@example.ac.th', passwordHash: await hashPassword('the old password 2569') };
      const sent = [];
      const routes = {};
      let during = null;
      register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db: {
          findUserByLogin: async () => ({ ...user }),
          findUserById: async () => ({ ...user }),
          updateUser: async (id, patch) => {
            if (during) await during();
            return { ...Object.assign(user, patch) };
          },
        },
        auth: { endAllSessions() {} }, settings: { privateDir: tmp, audit() {} }, config: { app: { server: {} } },
        mail: { passwordResetReady: () => true, passwordReset(u, token) { sent.push(token); } }, rateLimits: { take() {} },
      });
      const req = { headers: {}, socket: { remoteAddress: '10.20.0.1' } };
      const ask = () => routes['POST /api/auth/forgot']({ req, body: { identifier: 's-0001' } });
      const use = (token, password) => codeOf(routes['POST /api/auth/reset']({ req, body: { token, password } }));
      await ask();
      during = async () => {
        during = null;
        await ask();
      };
      assert.equal(await use(sent[0], 'the first new password 2569'), 'ok');
      assert.equal(sent.length, 2);
      assert.equal(await use(sent[1], 'the second new password 2569'), 'reset_link_expired');
      assert.ok(await verifyPassword('the first new password 2569', user.passwordHash));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('harden2 H9-6: many people signing up for activities does not give everyone a fresh daily limit', async () => {
    const fail = (status, code) => Object.assign(new Error(code), { status, code });
    const svc = {
      access: null, config: () => ({ dailySignUps: 2 }), clock: () => Date.now(), rights: { mayJoin: () => true },
      plain: (b) => b, idemOf() {}, today: () => '2026-12-23', nowIso: () => new Date().toISOString(), pubSignUp: (x) => x,
      forgetJoin() {}, conflict: () => false, fail, activityOf: async (id) => ({ id, firstStartsAt: '2099-01-01T00:00:00Z' }),
      db: { getSignUp: async () => null, signUpActivity: async () => ({}) },
    };
    require('../../server/lib/activities/manage')(svc);
    const go = (user, id) => codeOf(svc.signUp({ id: user }, id, {}));
    for (let i = 0; i < 20001; i += 1) await go(`u${i}`, 'a');
    for (const id of ['a', 'b']) assert.equal(await go('late', id), 'ok');
    assert.equal(await go('late', 'c'), 'too_many_changes');
    assert.equal(await go('u20000', 'b'), 'ok');
    assert.equal(await go('u20000', 'c'), 'too_many_changes', 'a recent count is kept');
  });

  await check('harden2 H9-7: work left for after the answer is still done when the person has already gone', async () => {
    const { afterAnswer } = require('../../server/lib/after-answer');
    let done = 0;
    let served = null;
    const finished = new Promise((resolve) => { served = resolve; });
    const server = http.createServer(async (req, res) => {
      await new Promise((resolve) => res.once('close', resolve));
      afterAnswer(res, async () => { done += 1; }, 'failed');
      served();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const req = http.get({ host: '127.0.0.1', port: server.address().port });
      req.on('error', () => {});
      setTimeout(() => req.destroy(), 100);
      await finished;
      for (let i = 0; i < 100 && !done; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(done, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await check('harden2 H9-9: an Excel cell whose formula is hidden behind control characters is marked as text like any other', () => {
    const { writeXlsx } = require('../../server/lib/imports/xlsx');
    const { readZip } = require('../../server/lib/file-checks/docx');
    const buf = writeXlsx([{ name: 'a', rows: [['h'], ['=1+1'], ['\u0001=1+1'], ['plain']] }]);
    const e = readZip(buf).entries.find((x) => /sheet1\.xml$/.test(x.name));
    const xml = zlib.inflateRawSync(buf.subarray(e.dataStart, e.dataStart + e.packed)).toString();
    const style = (cell) => new RegExp(`<c r="${cell}"[^>]* s="(\\d)"`).exec(xml)[1];
    assert.equal(style('A2'), '1');
    assert.equal(style('A3'), '1');
    assert.equal(style('A4'), '0');
  });

  await check('spreadsheets: a cell that starts with a NUL is kept as text in CSV, and a heading that looks like a formula is marked as text in Excel', () => {
    const { cell, toCsv } = require('../../server/lib/csv');
    assert.equal(cell('\0abc'), '"\'\0abc"');
    assert.equal(cell('\0=1+1'), '"\'\0=1+1"');
    assert.equal(cell('a\0bc'), '"a\0bc"');
    assert.equal(toCsv(['n'], [[-5]], { typed: true }).split('\r\n')[1], '"-5"', 'a number stays a number');
    const { writeXlsx, readXlsx } = require('../../server/lib/imports/xlsx');
    const { readZip } = require('../../server/lib/file-checks/docx');
    for (const typed of [false, true]) {
      const buf = writeXlsx([{ name: 'a', rows: [['=HYPERLINK("x")', 'b'], ['=1', 'c']] }], { typed });
      const part = (name) => {
        const e = readZip(buf).entries.find((x) => x.name === name);
        return zlib.inflateRawSync(buf.subarray(e.dataStart, e.dataStart + e.packed)).toString();
      };
      const styles = /<cellXfs[^>]*>(.*?)<\/cellXfs>/.exec(part('xl/styles.xml'))[1].match(/<xf [^>]*>/g);
      const at = (ref) => styles[Number(new RegExp(`<c r="${ref}"[^>]* s="(\\d)"`).exec(part('xl/worksheets/sheet1.xml'))[1])];
      for (const ref of ['A1', 'A2']) assert.match(at(ref), /quotePrefix="1"/, `${ref}, typed: ${typed}`);
      assert.match(at('A1'), /fontId="1"/, 'a heading is still bold');
      assert.deepEqual(readXlsx(buf).map((r) => r.cells), [['=HYPERLINK("x")', 'b'], ['=1', 'c']], 'read back the same');
    }
  });

  await check('long text: thousands of combining marks in a row cannot hold up the server, in a request, a form or an imported file', async () => {
    const { Readable } = require('node:stream');
    const { readJsonBody, readFormBody } = require('../../server/lib/http');
    const { parseCsv } = require('../../server/lib/csv');
    const { writeXlsx, readXlsx } = require('../../server/lib/imports/xlsx');
    const body = (text) => Object.assign(Readable.from([Buffer.from(text)]), { headers: {} });
    const marks = (n) => `a${'\u0301'.repeat(n / 2)}${'\u0316'.repeat(n / 2)}`;
    for (const given of [{ q: marks(200) }, { list: [{ deep: marks(200) }] }]) {
      await assert.rejects(readJsonBody(body(JSON.stringify(given))), (err) => err.status === 400);
      await assert.rejects(readJsonBody(body(JSON.stringify(given).replace(/\u0301/g, '\\u0301'))), (err) => err.status === 400, 'written as an escape');
    }
    await assert.rejects(readFormBody(body(`name=${encodeURIComponent(marks(200))}`)), (err) => err.status === 400);
    const usual = 'น้ำผึ้ง ที่นี่ ปั้นจั่น Ệ é नमस्ते الْعَرَبِيَّة';
    assert.deepEqual(await readJsonBody(body(JSON.stringify({ usual }))), { usual });
    assert.deepEqual({ ...(await readFormBody(body(`usual=${encodeURIComponent(usual)}`))) }, { usual });
    const cells = [usual, marks(60000)];
    const from = performance.now();
    const read = [parseCsv(`${cells.join(',')}\r\n`).rows[0].cells, readXlsx(writeXlsx([{ name: 'a', rows: [cells] }]))[0].cells];
    assert.ok(performance.now() - from < 1000, `reading took ${Math.round(performance.now() - from)} ms`);
    for (const [text, long] of read) {
      assert.equal(text, usual.normalize('NFC'));
      assert.ok(long.length < 70, `${long.length} characters are kept`);
    }
  });

  await check('bot check: something else on the page that is called turnstile is not used as the bot check', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'core', 'bot-check.js'), 'utf8');
    const { mountBotCheck } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
    const before = { window: globalThis.window, document: globalThis.document };
    const real = { render: () => 7, getResponse: (id) => `answer ${id}`, reset() {} };
    const scripts = [];
    globalThis.window = { turnstile: { id: 'turnstile', tagName: 'A' } };
    globalThis.document = {
      createElement: () => ({ remove() {} }),
      head: { append: (s) => { scripts.push(s.src); globalThis.window.turnstile = real; s.onload(); } },
    };
    try {
      const shown = await mountBotCheck({ hidden: true, clientWidth: 400 }, 'key', 'en');
      assert.equal(scripts.length, 1, 'the real script is loaded');
      assert.equal(shown.token(), 'answer 7');
    } finally {
      Object.assign(globalThis, before);
    }
  });

  await check('harden2 H9-10: text after an embedded object or frame is kept, and the object is not', () => {
    const { sanitizeHtml } = require('../../server/lib/html-sanitize');
    assert.equal(sanitizeHtml('<p>before</p><embed src="x.swf"><p>after</p>'), '<p>before</p><p>after</p>');
    assert.equal(sanitizeHtml('<frame src="x"><p>after</p>'), '<p>after</p>');
    assert.equal(sanitizeHtml('<iframe src="x">inside</iframe><p>after</p>'), '<p>after</p>');
    assert.equal(sanitizeHtml('<script>alert(1)<embed></script><p>after</p>'), '<p>after</p>');
  });

  await check('pages: every search box says how much can be typed, so an address never grows longer than the server reads', () => {
    const dir = path.join(__dirname, '..', '..', 'public', 'js');
    const boxes = [];
    for (const name of fs.readdirSync(dir, { recursive: true }).filter((n) => String(n).endsWith('.js'))) {
      for (const [box] of fs.readFileSync(path.join(dir, name), 'utf8').matchAll(/\{[^{}]*type: 'search'[^{}]*/g)) boxes.push([name, box]);
    }
    assert.ok(boxes.length > 30, `only ${boxes.length} search boxes found`);
    assert.deepEqual(boxes.filter(([, box]) => !(Number((/maxlength: '?(\d+)/.exec(box) || [])[1]) <= 100)), []);
  });

  await check('harden2 H7a-5: the tenant number of personal Microsoft accounts counts as a shared one', () => {
    const { isSharedTenant } = require('../../server/lib/oidc');
    for (const tenantId of ['common', '9188040d-6c67-4c5b-b112-36a304b66dad', '9188040D-6C67-4C5B-B112-36A304B66DAD']) assert.equal(isSharedTenant({ provider: 'microsoft', tenantId }), true, tenantId);
    assert.equal(isSharedTenant({ provider: 'microsoft', tenantId: '11111111-2222-3333-4444-555555555555' }), false);
  });
}

module.exports = { harden2SmallChecks };
