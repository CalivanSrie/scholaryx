'use strict';

/**
 * The bot check (Cloudflare Turnstile, server/lib/turnstile.js):
 *   - off without both keys: nothing of it on any page, no Cloudflare in the page policy, every form works as before
 *   - on: the forms carry its box, the pages may load its script, and a form sent without an answer is refused
 * No call reaches Cloudflare here: answers are checked with a stand-in, and the server is only sent forms with no
 * answer at all (refused before any call).
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createTurnstile, answerOf } = require('../../server/lib/turnstile');
const { testPort, waitForServer } = require('../lib/ports');

const SITE_KEY = '1x00000000000000000000AA';
const SECRET = '1x0000000000000000000000000000000AA';
const CLOUDFLARE = 'https://challenges.cloudflare.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function botCheckChecks({ check, root, call: offCall }) {
  await check('bot check: off without both keys, and then every answer passes', async () => {
    const warn = console.warn;
    const warnings = [];
    console.warn = (line) => warnings.push(line);
    try {
      for (const env of [{}, { SCX_TURNSTILE_SITE_KEY: SITE_KEY }, { SCX_TURNSTILE_SECRET_KEY: SECRET }]) {
        const ts = createTurnstile(env, { fetchImpl: () => { throw new Error('no call when off'); } });
        assert.equal(ts.enabled, false);
        assert.equal(ts.siteKey, '');
        assert.equal(await ts.verify(''), true);
      }
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.length, 2, 'one key without the other is pointed out');
  });

  await check('bot check: an answer passes only when Cloudflare says so; none, too long or no reply is refused', async () => {
    const sent = [];
    let reply = { success: true };
    const fetchImpl = async (url, { body, redirect }) => {
      sent.push({ url, body: new URLSearchParams(body) });
      assert.equal(redirect, 'error', 'the secret is never sent on to another address');
      if (reply instanceof Error) throw reply;
      return { json: async () => reply };
    };
    const ts = createTurnstile({ SCX_TURNSTILE_SITE_KEY: SITE_KEY, SCX_TURNSTILE_SECRET_KEY: SECRET }, { fetchImpl });
    assert.equal(ts.enabled, true);
    assert.equal(ts.siteKey, SITE_KEY);
    assert.equal(await ts.verify('good', '203.0.113.9'), true);
    assert.equal(sent[0].url, `${CLOUDFLARE}/turnstile/v0/siteverify`);
    assert.equal(sent[0].body.get('secret'), SECRET);
    assert.equal(sent[0].body.get('response'), 'good');
    assert.equal(sent[0].body.get('remoteip'), '203.0.113.9');
    reply = { success: false, 'error-codes': ['timeout-or-duplicate'] };
    assert.equal(await ts.verify('used'), false);
    reply = new Error('network down');
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(await ts.verify('any'), false);
    } finally {
      console.warn = warn;
    }
    const calls = sent.length;
    assert.equal(await ts.verify(''), false);
    assert.equal(await ts.verify({ not: 'text' }), false);
    assert.equal(await ts.verify('x'.repeat(2049)), false);
    assert.equal(sent.length, calls, 'no call for a missing or odd answer');
    assert.equal(answerOf({ 'cf-turnstile-response': 'a' }), 'a');
    assert.equal(answerOf({ turnstile: 'b' }), 'b');
    assert.equal(answerOf(null), '');
  });

  await check('bot check: an answer counts only when given on this site (test keys excepted)', async () => {
    let reply = {};
    let urls = ['https://docs.example.edu', 'https://www.example.edu/'];
    const fetchImpl = async () => ({ json: async () => reply });
    const live = { SCX_TURNSTILE_SITE_KEY: '0x4AAAAAAAlive-site-key', SCX_TURNSTILE_SECRET_KEY: '0x4AAAAAAAlive-secret-key' };
    const ts = createTurnstile(live, { fetchImpl, siteUrls: () => urls });
    const warn = console.warn;
    console.warn = () => {};
    try {
      reply = { success: true, hostname: 'docs.example.edu' };
      assert.equal(await ts.verify('a'), true);
      reply = { success: true, hostname: 'WWW.example.edu' };
      assert.equal(await ts.verify('a'), true, 'any of the site\'s addresses, any case');
      for (const hostname of ['evil.example', 'docs.example.edu.evil.example', '', undefined]) {
        reply = { success: true, hostname };
        assert.equal(await ts.verify('a'), false, `answer from ${hostname}`);
      }
      reply = { success: false, hostname: 'docs.example.edu' };
      assert.equal(await ts.verify('a'), false);
      urls = ['https://new.example.edu'];
      reply = { success: true, hostname: 'docs.example.edu' };
      assert.equal(await ts.verify('a'), false, 'a change of the site address applies at once');
      urls = [];
      reply = { success: true, hostname: 'anywhere.example' };
      assert.equal(await ts.verify('a'), true, 'no known address: not compared');
      assert.equal(await createTurnstile(live, { fetchImpl }).verify('a'), true, 'none given: not compared');
      const test = createTurnstile({ SCX_TURNSTILE_SITE_KEY: SITE_KEY, SCX_TURNSTILE_SECRET_KEY: SECRET }, { fetchImpl, siteUrls: () => ['https://docs.example.edu'] });
      reply = { success: true, hostname: 'example.com' };
      assert.equal(await test.verify('a'), true, 'Cloudflare\'s test keys answer for example.com');
    } finally {
      console.warn = warn;
    }
  });

  await check('bot check: when off, no page shows it or allows its script', async () => {
    for (const page of ['/contact', '/qa', '/feedback', '/forgot', '/login']) {
      const r = await offCall('GET', page);
      assert.ok(!String(r.headers.get('content-security-policy')).includes(CLOUDFLARE), page);
      if (typeof r.data === 'string') assert.ok(!r.data.includes('ct-bot'), page);
    }
    assert.equal((await offCall('GET', '/api/branding')).data.auth.turnstile, '');
  });

  await check('a feature that is off has no page: "forgot password" without email leads to sign-in', async () => {
    for (const page of ['/forgot', '/reset']) {
      const r = await offCall('GET', page);
      assert.equal(r.status, 302, page);
      assert.equal(r.headers.get('location'), '/login', page);
    }
  });

  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bot-'));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base,
      SCX_TURNSTILE_SITE_KEY: SITE_KEY, SCX_TURNSTILE_SECRET_KEY: SECRET,
      // "Forgot password" needs email set up; nothing is sent here (every form below is refused first).
      SCX_SMTP_URL: 'smtp://mailer:secret@127.0.0.1:9', SCX_MAIL_FROM: 'no-reply@example.ac.th',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };

  try {
    await waitForServer(server, port, () => log);

    await check('bot check: when on, the contact forms carry its box and only their pages may load its script', async () => {
      for (const page of ['/contact', '/qa', '/feedback']) {
        const r = await call('GET', page);
        assert.match(r.data, new RegExp(`class="ct-bot" hidden data-sitekey="${SITE_KEY}"`), page);
        assert.match(r.data, /<noscript><div class="ct-alert ct-alert--error" role="note">[\s\S]*?JavaScript[\s\S]*?<\/noscript>/, `${page}: without JavaScript the form says it is needed`);
        const csp = r.headers.get('content-security-policy');
        assert.match(csp, new RegExp(`script-src 'self' ${CLOUDFLARE}`), page);
        assert.match(csp, new RegExp(`frame-src [^;]*${CLOUDFLARE}`), page);
      }
      for (const page of ['/forgot']) assert.match((await call('GET', page)).headers.get('content-security-policy'), new RegExp(`script-src 'self' ${CLOUDFLARE}`), page);
      for (const page of ['/login', '/']) assert.ok(!String((await call('GET', page)).headers.get('content-security-policy')).includes(CLOUDFLARE), page);
      assert.equal((await call('GET', '/api/branding')).data.auth.turnstile, SITE_KEY);
    });

    await check('bot check: when on, "forgot password" and a contact message without an answer are refused', async () => {
      const forgot = await call('POST', '/api/auth/forgot', { identifier: '64000001' });
      assert.equal(forgot.status, 400);
      assert.equal(forgot.data.error, 'bot_check');
      const page = await call('GET', '/contact');
      const token = (page.data.match(/name="_t" value="([^"]+)"/) || [])[1];
      await sleep(3200); // the form's time stamp must be a few seconds old
      const sent = await call('POST', '/api/messages/contact', { _t: token, name: 'สมชาย ใจดี', email: 'somchai@example.org', subject: 'ขอข้อมูล', body: 'สวัสดีครับ' });
      assert.equal(sent.status, 400);
      assert.equal(sent.data.fields.form, 'bot_check');
    });

    await check('bot check asvs3 16.3.3: a contact form of a signed-in person that fails it is written to the change history, once', async () => {
      const agent = { 'User-Agent': 'bot check' };
      const entered = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { ...agent, 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: '64000001', password: 'scholaryx-demo' }) });
      const Cookie = entered.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      assert.equal(entered.status, 200);
      const token = (await (await fetch(`${base}/contact`, { headers: agent })).text()).match(/name="_t" value="([^"]+)"/)[1];
      await sleep(3200);
      const words = { _t: token, name: 'สมชาย ใจดี', email: 'somchai@example.org', subject: 'ขอข้อมูล', body: 'สวัสดีครับ' };
      const page = await fetch(`${base}/contact`, { method: 'POST', headers: { ...agent, Cookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(words) });
      assert.equal(page.status, 400);
      const noted = () => fs.readFileSync(path.join(tmp, 'private', 'admin-audit.log'), 'utf8').split('\n').filter((l) => l.includes('(bot_check)')).map((l) => JSON.parse(l));
      assert.deepEqual(noted().map((e) => [e.action, e.name]), [['access_denied', 'POST /contact (bot_check)']]);
      assert.ok(noted()[0].by, 'who it was');
    });
  } finally {
    server.kill();
  }
}

module.exports = { botCheckChecks };
