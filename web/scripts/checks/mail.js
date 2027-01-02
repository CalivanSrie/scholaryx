'use strict';

/**
 * Email, on a server of its own that talks to a small fake mail server (no real email leaves the computer):
 *   - "forgot password": same answer for any account, one-time link, weak passwords refused, old sessions end
 *   - staff changing a request or writing to the student sends the student a short notice
 *   - Thai subjects are encoded for mail headers; line breaks cannot sneak in extra headers
 *   - mail staff cause counts against their own (larger) allowance; notices about an account's safety against nobody's
 *   - an account's wrong-password lock: one email to its owner, kept over a restart with the addresses it used
 */

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { headerText, createMailer } = require('../../server/lib/mailer');
const { createMailNotices } = require('../../server/lib/mail-notices');
const { testPort, waitForServer } = require('../lib/ports');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A fake SMTP server: answers like a real one and keeps each message. Plain text only (test use).
 * plainOnly: offers PLAIN and LOGIN but takes only PLAIN with user "mailer" and password "secret", as some services do.
 */
function fakeSmtp({ plainOnly = false, refuse = () => 0, refuseContent = () => 0, acceptDelayMs = 0 } = {}) {
  const mails = [];
  const server = net.createServer((socket) => {
    let data = null;
    let rcpt = '';
    let authStep = false;
    let buffer = '';
    socket.on('error', () => socket.destroy());
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (data !== null) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          const at = data.indexOf('\r\n\r\n');
          const head = data.slice(0, at);
          const body = data.slice(at + 4);
          const subject = (head.match(/^Subject: (.*)$/m) || [])[1] || '';
          const decode = (b64) => Buffer.from(b64.replace(/\r\n/g, ''), 'base64').toString('utf8');
          const boundary = (head.match(/boundary="([^"]+)"/) || [])[1];
          const parts = boundary ? Object.fromEntries(body.split(`--${boundary}`).slice(1, -1).map((p) => {
            const split = p.indexOf('\r\n\r\n');
            return [(p.slice(0, split).match(/Content-Type: (text\/\w+)/) || [])[1], decode(p.slice(split + 4).trim())];
          })) : { 'text/plain': decode(body) };
          data = null;
          const late = refuseContent(rcpt, 'message', { subject, text: parts['text/plain'] || '' });
          if (late) {
            socket.write(`${late} message refused\r\n`);
            continue;
          }
          mails.push({ to: rcpt, head, subject, text: parts['text/plain'] || '', html: parts['text/html'] || '' });
          if (acceptDelayMs > 0) setTimeout(() => { if (!socket.destroyed) socket.write('250 queued\r\n'); }, acceptDelayMs);
          else socket.write('250 queued\r\n');
          continue;
        }
        const i = buffer.indexOf('\r\n');
        if (i < 0) return;
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (/^EHLO/i.test(line)) socket.write(plainOnly ? '250-fake\r\n250 AUTH PLAIN LOGIN\r\n' : '250-fake\r\n250 AUTH LOGIN\r\n');
        else if (plainOnly && /^AUTH PLAIN /i.test(line)) socket.write(Buffer.from(line.slice(11), 'base64').toString('utf8') === '\0mailer\0secret' ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n');
        else if (plainOnly && /^AUTH LOGIN/i.test(line)) socket.write('535 5.7.8 authentication failed\r\n');
        else if (/^AUTH LOGIN/i.test(line)) socket.write('334 VXNlcm5hbWU6\r\n');
        else if (/^MAIL FROM/i.test(line)) socket.write('250 ok\r\n');
        else if (/^RCPT TO:<(.*)>/i.test(line)) { rcpt = line.match(/<(.*)>/)[1]; const code = refuse(rcpt); socket.write(code ? `${code} refused\r\n` : '250 ok\r\n'); }
        else if (/^DATA/i.test(line)) { const early = refuseContent(rcpt, 'data'); if (early) socket.write(`${early} no data\r\n`); else { data = ''; socket.write('354 go\r\n'); } }
        else if (/^QUIT/i.test(line)) { socket.end('221 bye\r\n'); return; }
        else if (/^[A-Za-z0-9+/=]+$/.test(line)) socket.write(authStep ? '235 ok\r\n' : '334 UGFzc3dvcmQ6\r\n', () => { authStep = !authStep; });
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, mails, port: server.address().port })));
}

/** The reset routes on a database that waits on I/O between reading and writing, as PostgreSQL does. */
async function resetSameMomentChecks({ check }) {
  const { register } = require('../../server/api/reset');
  const { hashPassword, verifyPassword } = require('../../server/lib/password');
  await check('forgot password: one link sent twice at the same moment sets the password once, even on a slow database', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-reset-'));
    try {
      const io = () => new Promise((r) => setTimeout(r, 5));
      const users = new Map([['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's@example.ac.th', passwordHash: await hashPassword('the old password 2569') }]]);
      const db = {
        async findUserByLogin(id) { await io(); return [...users.values()].find((u) => u.studentId === id) || null; },
        async findUserById(id) { await io(); return users.has(id) ? { ...users.get(id) } : null; },
        async updateUser(id, patch) { await io(); users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
      };
      let token = '';
      const routes = {};
      register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db, auth: { endAllSessions() {} }, settings: { privateDir: tmp, audit() {} }, config: { app: { server: {} } },
        mail: { passwordResetReady: () => true, passwordReset(u, t) { token = t; } }, rateLimits: { take() {} },
      });
      const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      await routes['POST /api/auth/forgot']({ req, body: { identifier: 's-0001' } });
      assert.ok(token, 'a link was made');
      const reset = (password) => routes['POST /api/auth/reset']({ req, body: { token, password } }).then(() => 'ok', (e) => e.code || e.message);
      assert.equal(await reset('short'), 'weak_password');
      const answers = await Promise.all([reset('first new password 2569'), reset('second new password 2569')]);
      assert.equal(answers.filter((a) => a === 'ok').length, 1, `answers ${answers}`);
      const now = users.get('u1').passwordHash;
      assert.ok(await verifyPassword(answers[0] === 'ok' ? 'first new password 2569' : 'second new password 2569', now), 'the password set is the one that was accepted');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

/** Which allowance each notice counts against, with a mailer that only records what it was given. */
async function allowanceChecks({ check }) {
  await check('mail: a mail server that never ends its answer is cut off instead of filling the memory', async () => {
    let sent = 0;
    const flood = require('node:net').createServer((socket) => {
      socket.on('error', () => {});
      const timer = setInterval(() => {
        if (sent > 8e6) socket.end();
        else {
          sent += 65536;
          socket.write('a'.repeat(65536));
        }
      }, 5);
      socket.on('close', () => clearInterval(timer));
    });
    await new Promise((resolve) => flood.listen(0, '127.0.0.1', resolve));
    try {
      const mailer = createMailer({ SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${flood.address().port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th' });
      await assert.rejects(mailer.sendNow({ to: 'a@example.org', subject: 'x', text: 'x' }), /too long/);
      assert.ok(sent < 4e6, `${sent} bytes were taken in`);
    } finally {
      flood.close();
    }
  });

  await check('mail: staff have their own, larger allowance; one staff member over it is stopped, and the history says so once', async () => {
    const own = await fakeSmtp();
    try {
      const mailer = createMailer({
        SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
        SCX_MAIL_MAX_PER_SENDER: '1', SCX_MAIL_MAX_PER_STAFF: '3',
      });
      const audits = [];
      createMailNotices({ mailer, settings: { get: () => ({ site: {} }), audit: (e) => audits.push(e) }, branding: {} });
      const to = (who) => ({ to: who, subject: 'x', text: 'x' });
      const staff = { actor: 'staff-1', actorName: 'Staff One', staff: true };
      for (let i = 0; i < 3; i++) await mailer.sendNow(to(`s${i}@example.org`), staff);
      await assert.rejects(mailer.sendNow(to('s9@example.org'), staff), /mail_limit_sender/);
      await mailer.sendNow(to('p1@example.org'), { actor: 'student-1' });
      await assert.rejects(mailer.sendNow(to('p2@example.org'), { actor: 'student-1' }), /mail_limit_sender/, 'everyone else keeps the smaller one');
      await assert.rejects(mailer.sendNow(to('p3@example.org'), { actor: 'student-1', staff: 'yes' }), /mail_limit_sender/, 'only true asks for the staff allowance');
      assert.equal(own.mails.length, 4);
      assert.deepEqual(audits.map((e) => e.name), ['one staff member: 3 an hour', 'one person: 1 an hour']);
      assert.equal(audits[0].by, 'staff-1');
    } finally {
      own.server.close();
    }
  });

  await check('mail: notices staff cause name them (staff allowance); safety notices count against nobody; at most 20 lock notices an hour', async () => {
    const sent = [];
    const mailer = { enabled: true, send: (msg, opts) => sent.push({ to: msg.to, subject: msg.subject, text: msg.text, opts: opts || {} }), onLimit() {} };
    const notices = createMailNotices({ mailer, settings: { get: () => ({ site: {} }), audit() {} }, branding: {} });
    const student = { id: 'u-student', role: 'student', name: 'Student', email: 'student@example.org', studentId: '64000001' };
    const staff = { id: 'u-staff', role: 'staff', name: 'Staff', email: 'staff@example.org' };
    const admin = { id: 'u-admin', role: 'admin', name: 'Admin', email: 'admin@example.org' };
    const r = { reference: 'R-1', item: { title: { th: 'ใบรับรอง', en: 'Certificate' } }, student };
    notices.statusChanged(r, 'processing', '', staff);
    notices.messageToStudent(r, staff);
    notices.messageAnswer({ email: 'visitor@example.org', kind: 'contact', subject: 'hi' }, 'answer', admin);
    notices.askedToSign({ email: 'teacher@example.org', name: 'T' }, r, student);
    notices.passkeyAdded(student, { label: 'Phone' });
    notices.signInLocked(student, 10);
    notices.twoStepLocked(student, 15);
    assert.deepEqual(sent.map((m) => m.opts), [
      { actor: 'u-staff', actorName: 'Staff', staff: true },
      { actor: 'u-staff', actorName: 'Staff', staff: true },
      { actor: 'u-admin', actorName: 'Admin', staff: true },
      { actor: 'u-student', actorName: 'Student' },
      {}, {}, {},
    ]);
    assert.match(sent[1].text, /New message from Staff/);
    const [signIn, twoStep] = sent.slice(5);
    assert.equal(signIn.to, 'student@example.org');
    assert.match(signIn.subject, /Many wrong passwords/);
    assert.ok(signIn.text.includes('64000001') && /10 minutes/.test(signIn.text) && /change your password/.test(signIn.text), signIn.text);
    assert.match(twoStep.subject, /Many wrong sign-in codes/);
    assert.ok(/right password/.test(twoStep.text) && /change it at once/.test(twoStep.text) && /backup codes still work/.test(twoStep.text), twoStep.text);
    const before = sent.length;
    for (let i = 0; i < 30; i++) notices.signInLocked({ ...student, email: `s${i}@example.org` }, 10);
    assert.equal(sent.length - before, 18, 'lock notices stop at 20 an hour, all accounts together');
  });
}

/**
 * The wrong-password lock of an account on a server of its own "behind a proxy" (each call can come from another
 * address), with email on: one email to the owner, nothing for a made-up name, and a restart keeps the wait and
 * the addresses the account signed in from (login-locks.json in the private folder).
 */
async function lockChecks({ check, root }) {
  const smtp = await fakeSmtp();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-lock-'));
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(path.join(privateDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(privateDir, 'config', 'app.json'), JSON.stringify({ security: { loginAccountLock: { maxFailures: 3, firstWaitMinutes: 10, maxWaitMinutes: 60 } } }));
  let server = null;
  let port = 0;
  let log = '';
  const start = async () => {
    port = await testPort();
    log = '';
    server = spawn(process.execPath, ['server/index.js'], {
      cwd: root,
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
        SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
        SCX_TWO_FACTOR_ROLES: '', SCX_TRUST_PROXY: 'true',
        SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });
    await waitForServer(server, port, () => log);
  };
  const stop = () => new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', resolve);
    server.kill();
  });
  const login = async (address, identifier, password) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address },
      body: JSON.stringify({ identifier, password }),
    });
    return { status: res.status, wait: Number(res.headers.get('retry-after')) || 0 };
  };
  // n wrong passwords, each from its own address (`address` and 1, 2, 3…), or all from `address` itself.
  const wrong = async (n, address, identifier, { same = false } = {}) => {
    const out = [];
    for (let i = 1; i <= n; i++) out.push((await login(same ? address : `${address}${i}`, identifier, `guess-${i}`)).status);
    return out;
  };
  const HOME = '198.51.100.10';
  const PHONE = '198.51.100.20';

  try {
    await start();
    await check('sign-in lock: the owner gets one email when the account starts waiting, never for a name that is not an account', async () => {
      assert.equal((await login(HOME, '64000001', 'scholaryx-demo')).status, 200, 'the student signs in from home');
      assert.equal((await login(PHONE, '64000001', 'scholaryx-demo')).status, 200, 'and from the phone');
      assert.deepEqual(await wrong(3, '192.0.2.1', '64000001'), [401, 401, 429]);
      for (let i = 0; i < 50 && !smtp.mails.length; i++) await sleep(100);
      assert.equal(smtp.mails.length, 1, log);
      const [notice] = smtp.mails;
      assert.equal(notice.to, 'jirayu.j@example.edu');
      assert.ok(notice.text.includes('64000001') && /10 minutes/.test(notice.text), notice.text);
      assert.ok(!/guess-|scholaryx-demo|192\.0\.2/.test(notice.text + notice.html), 'no password and no address in the email');
      assert.deepEqual(await wrong(6, PHONE, '64000001', { same: true }), [429, 429, 429, 429, 429, 429], 'an address used before is told the same as everybody else while the account waits (its own, larger allowance is used up all the same)');
      assert.equal((await login(HOME, '64000001', 'scholaryx-demo')).status, 200, 'the other address used before is not affected');
      assert.deepEqual(await wrong(3, '192.0.2.3', 'nobody-at-all'), [401, 401, 429], 'a made-up name waits the same way');
      await sleep(500);
      const [, after, ...more] = smtp.mails;
      assert.deepEqual([after.to, /after at least \d+ tries that failed/.test(after.text.replace(/\s+/g, ' ')), more.length], ['jirayu.j@example.edu', true, 0], 'one more, about the sign-in after the wrong tries; no email for a made-up name, nor for the same lock again');
    });

    await check('sign-in lock: a restart keeps the wait and the addresses an account signed in from; the saved file holds no passwords', async () => {
      const file = path.join(privateDir, 'login-locks.json');
      await sleep(2500); // written a moment after the last change
      const saved = fs.readFileSync(file, 'utf8');
      assert.ok(saved.includes('"known"') && saved.includes(HOME), 'the address the student signed in from is saved');
      assert.ok(!/guess-|scholaryx-demo/.test(saved), 'no passwords');
      assert.ok(!saved.includes('nobody-at-all'), 'a name that is not an account is not kept as typed');
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'readable by the server account only');
      await stop();
      await start();
      const stranger = await login('192.0.2.50', '64000001', 'scholaryx-demo');
      assert.equal(stranger.status, 429, 'a new address still waits, even with the right password');
      assert.ok(stranger.wait > 60, `retry after ${stranger.wait} s`);
      assert.equal((await login('192.0.2.51', 'nobody-at-all', 'x')).status, 429, 'so does the made-up name');
      assert.equal((await login(HOME, '64000001', 'scholaryx-demo')).status, 200, 'the student\'s own address is still known');
      const phone = await login(PHONE, '64000001', 'scholaryx-demo');
      assert.equal(phone.status, 429, 'the wait of the phone\'s address goes on too');
      assert.ok(phone.wait > 60, `retry after ${phone.wait} s`);
      await sleep(500);
      assert.equal(smtp.mails.length, 2, 'no more emails after the restart');
    });
  } finally {
    await stop();
    smtp.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function mailChecks({ check, root }) {
  await resetSameMomentChecks({ check });
  await allowanceChecks({ check });
  await lockChecks({ check, root });

  const smtp = await fakeSmtp();
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-mail-'));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
      SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base,
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) cookie = line.split(';')[0].endsWith('=') ? '' : line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }
  const login = async (identifier, password) => {
    cookie = '';
    return call('POST', '/api/auth/login', { identifier, password });
  };
  const waitForMail = async (n) => {
    for (let i = 0; i < 50 && smtp.mails.length < n; i++) await sleep(100);
    return smtp.mails[n - 1];
  };

  try {
    await waitForServer(server, port, () => log);

    await check('mail: Thai subjects are encoded; line breaks cannot add headers', async () => {
      assert.equal(headerText('Hello'), 'Hello');
      assert.match(headerText('ตั้งรหัสผ่านใหม่'), /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      assert.ok(!headerText('a\r\nBcc: x@evil').includes('\n'));
    });

    await check('mail: the designed version shows names, notes and answers as text, never as HTML', async () => {
      const { renderMail } = require('../../server/lib/mail-layout');
      const evil = '<img src=x onerror="alert(1)"><a href="https://evil.example">x</a>';
      const { text, html } = renderMail({
        branding: { appName: 'Scholaryx', institution: { name: 'Example University', nameLocal: 'มหาวิทยาลัยตัวอย่าง' }, colors: { navy: 'red;}</style><script>' } },
        siteUrl: 'https://docs.example.edu',
        heading: { th: evil, en: evil },
        greeting: { th: evil, en: evil },
        body: { th: [evil], en: [evil] },
        rows: [{ th: evil, en: evil, value: evil, tone: 'good' }],
        quote: evil,
        action: { url: 'https://docs.example.edu/status?a="><script>', th: evil, en: evil },
      });
      assert.ok(!/<img|<script|<a href="https:\/\/evil/i.test(html), 'everything is escaped');
      assert.ok(!html.includes('red;}'), 'colors must be hex');
      assert.match(html, /เรียน &lt;img/);
      assert.match(html, /มหาวิทยาลัยตัวอย่าง/);
      assert.ok(text.includes(evil), 'the plain copy keeps the words as they are');
    });

    await check('mail: signs in with PLAIN when the server offers it; a failed sign-in never shows the password', async () => {
      const own = await fakeSmtp({ plainOnly: true });
      try {
        const mailer = (pass) => createMailer({ SCX_SMTP_URL: `smtp://mailer:${pass}@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th' });
        await mailer('secret').sendNow({ to: 'a@example.org', subject: 'x', text: 'x' });
        assert.equal(own.mails.length, 1);
        const err = await mailer('wrong-pass').sendNow({ to: 'a@example.org', subject: 'x', text: 'x' }).then(() => null, (e) => e);
        assert.ok(err, 'a wrong password is refused');
        for (const secret of ['wrong-pass', Buffer.from('wrong-pass').toString('base64'), Buffer.from('\0mailer\0wrong-pass').toString('base64')]) {
          assert.ok(!err.message.includes(secret), `the error names the step, not the password: ${err.message}`);
        }
        assert.match(err.message, /after "AUTH PLAIN"/);
      } finally {
        own.server.close();
      }
    });

    await check('mail: emails over the hourly limit, in all or to one address, are not sent', async () => {
      const own = await fakeSmtp();
      try {
        const mailer = createMailer({
          SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
          SCX_MAIL_MAX_PER_HOUR: '3', SCX_MAIL_MAX_PER_ADDRESS: '2',
        });
        const to = (who) => ({ to: who, subject: 'x', text: 'x' });
        await mailer.sendNow(to('a@example.org'));
        await mailer.sendNow(to('A@example.org'));
        await assert.rejects(mailer.sendNow(to('a@example.org')), /mail_limit_address/);
        await mailer.sendNow(to('b@example.org'));
        await assert.rejects(mailer.sendNow(to('c@example.org')), /mail_limit_hour/);
        assert.equal(own.mails.length, 3);
      } finally {
        own.server.close();
      }
    });

    await check('mail: one person cannot use up the hourly emails; "forgot password" has its own; a limit reached goes into the history once', async () => {
      const own = await fakeSmtp();
      const warn = console.warn;
      const warnings = [];
      console.warn = (line) => warnings.push(line);
      try {
        const mailer = createMailer({
          SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
          SCX_MAIL_MAX_PER_HOUR: '5', SCX_MAIL_MAX_PER_ADDRESS: '2', SCX_MAIL_MAX_PER_SENDER: '2', SCX_MAIL_MAX_ACCOUNT_PER_HOUR: '2',
        });
        const audits = [];
        createMailNotices({ mailer, settings: { get: () => ({ site: {} }), audit: (e) => audits.push(e) }, branding: {} });
        const to = (who) => ({ to: who, subject: 'x', text: 'x' });
        const student = { actor: 'student-1', actorName: 'Student One' };
        await mailer.sendNow(to('t1@example.org'), student);
        await mailer.sendNow(to('t2@example.org'), student);
        await assert.rejects(mailer.sendNow(to('t3@example.org'), student), /mail_limit_sender/);
        await assert.rejects(mailer.sendNow(to('t4@example.org'), student), /mail_limit_sender/);
        await mailer.sendNow(to('t3@example.org'), { actor: 'student-2' });
        await mailer.sendNow(to('a@example.org'));
        await mailer.sendNow(to('a@example.org'));
        await assert.rejects(mailer.sendNow(to('b@example.org')), /mail_limit_hour/);
        await assert.rejects(mailer.sendNow(to('c@example.org')), /mail_limit_hour/);
        assert.equal(own.mails.length, 5, 'the person over their own allowance did not use up the total');
        await mailer.sendNow(to('a@example.org'), { pool: 'account' });
        await mailer.sendNow(to('d@example.org'), { pool: 'account' });
        assert.equal(own.mails.length, 7, '"forgot password" still goes out once all other email, and all to that address, is used up');
        await assert.rejects(mailer.sendNow(to('a@example.org'), { pool: 'account' }), /mail_limit_hour/, 'its own limit holds');
        assert.deepEqual(audits.map((e) => e.action), ['mail_limit_reached', 'mail_limit_reached', 'mail_limit_reached'], 'once per limit and person');
        assert.equal(audits[0].by, 'student-1');
        assert.equal(audits[0].byName, 'Student One');
        assert.match(audits[1].name, /all emails: 5 an hour/);
        assert.match(audits[2].name, /forgot password: 2 an hour/);
        assert.equal(warnings.filter((w) => /reached the limit/.test(w)).length, 3, 'the console says so once each too');
      } finally {
        console.warn = warn;
        own.server.close();
      }
    });

    await check('forgot password: same answer for any account; the emailed link sets a new password once', async () => {
      const branding = (await call('GET', '/api/branding')).data;
      assert.equal(branding.auth.passwordReset, true, 'offered when email and the site address are set');
      const before = smtp.mails.length;
      assert.deepEqual((await call('POST', '/api/auth/forgot', { identifier: 'no-such-person' })).data, { ok: true });
      await sleep(300);
      assert.equal(smtp.mails.length, before, 'no email for an unknown account');
      assert.deepEqual((await call('POST', '/api/auth/forgot', { identifier: '64000001' })).data, { ok: true });
      const mail = await waitForMail(before + 1);
      assert.ok(mail, `an email was sent\n${log}`);
      assert.equal(mail.to, 'jirayu.j@example.edu');
      const token = (mail.text.match(/\/reset#token=([\w-]+)/) || [])[1];
      assert.ok(token, mail.text);
      assert.ok(mail.text.includes(`${base}/reset#token=`), 'the link uses the site address, and its secret is never sent to a server with the address');
      // A session from before the reset ends.
      await login('64000001', 'scholaryx-demo');
      const oldCookie = cookie;
      cookie = '';
      assert.equal((await call('POST', '/api/auth/reset', { token, password: 'short' })).data.error, 'weak_password');
      assert.equal((await call('POST', '/api/auth/reset', { token, password: 'a brand new password 2569' })).status, 200);
      assert.equal((await call('POST', '/api/auth/reset', { token, password: 'another new password 2569' })).data.error, 'reset_link_expired', 'the link works once');
      cookie = oldCookie;
      assert.equal((await call('GET', '/api/me')).status, 401, 'old sessions are signed out');
      assert.equal((await login('64000001', 'a brand new password 2569')).status, 200);
      assert.equal((await call('POST', '/api/auth/reset', { token: 'made-up', password: 'a brand new password 2569' })).data.error, 'reset_link_expired');
    });

    await check('forgot password: using one emailed link also ends the other links sent to that person', async () => {
      const tokenOf = (mail) => (mail.text.match(/\/reset#token=([\w-]+)/) || [])[1];
      const before = smtp.mails.length;
      await call('POST', '/api/auth/forgot', { identifier: '64000001' });
      const first = tokenOf(await waitForMail(before + 1));
      await call('POST', '/api/auth/forgot', { identifier: 'jirayu.j@example.edu' });
      const second = tokenOf(await waitForMail(before + 2));
      assert.ok(first && second && first !== second, 'two different links');
      cookie = '';
      assert.equal((await call('POST', '/api/auth/reset', { token: second, password: 'a brand new password 2569' })).status, 200);
      const old = await call('POST', '/api/auth/reset', { token: first, password: 'someone else picks this 2569' });
      assert.equal(old.data.error, 'reset_link_expired', 'the older link no longer works');
    });

    await check('mail: the student gets a short notice when staff change a request or write', async () => {
      await login('64000001', 'a brand new password 2569');
      const items = (await call('GET', '/api/items?kind=issued&sort=name&limit=100')).data.items;
      let request;
      for (const item of items) {
        const r = await call('POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id });
        if (r.status === 201) {
          request = r.data.request;
          break;
        }
      }
      assert.ok(request, 'made a request');
      await login('staff-001', 'scholaryx-staff');
      const before = smtp.mails.length;
      assert.equal((await call('POST', `/api/staff/requests/${request.id}/status`, { status: 'processing' })).status, 200);
      const notice = await waitForMail(before + 1);
      assert.ok(notice && notice.to === 'jirayu.j@example.edu', log);
      assert.ok(notice.text.includes(request.reference) && notice.text.includes(`${base}/status`));
      assert.match(notice.head, /multipart\/alternative/, 'plain text and a designed HTML version');
      assert.ok(notice.html.includes(request.reference) && notice.html.includes(`href="${base}/status"`));
      assert.match(notice.html, /ขอแสดงความนับถือ|Kind regards,/);
      assert.match(notice.html, /Scholaryx · Powered by <strong>ArkadianHaus<\/strong>/);
      assert.match(notice.text, /Scholaryx · Powered by ArkadianHaus/);
      const credit = require('../../server/lib/credit');
      assert.ok(notice.text.includes(credit.creditText()) && notice.html.includes(credit.creditHtml()), 'the mail credit carries the copyright years');
      await call('POST', `/api/staff/requests/${request.id}/messages`, { text: 'ข้อความส่วนตัว 12345' });
      const second = await waitForMail(before + 2);
      assert.ok(second, 'message notice sent');
      assert.ok(!second.text.includes('12345') && !second.html.includes('12345'), 'the message itself is not copied into the email');
    });

    await check('mail: removing a teacher and asking again does not email them again and again; asking after their answer does', async () => {
      await login('64000001', 'a brand new password 2569');
      const advisor = (await call('GET', '/api/me/signer-options')).data.advisor;
      assert.ok(advisor, 'the student has an advisor');
      const items = (await call('GET', '/api/items?kind=issued&sort=name&limit=100')).data.items;
      let request;
      for (const item of items) {
        const r = await call('POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id });
        if (r.status === 201) {
          request = r.data.request;
          break;
        }
      }
      assert.ok(request, 'made a request');
      const ask = async () => {
        const r = await call('POST', `/api/requests/${request.id}/signers`, { userId: advisor.id, relation: 'advisor' });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        return r.data.request.signers.find((s) => s.userId === advisor.id && s.status === 'waiting');
      };
      const before = smtp.mails.length;
      for (let i = 0; i < 4; i++) {
        const tag = await ask();
        assert.equal((await call('POST', `/api/requests/${request.id}/signers/${tag.id}/delete`, {})).status, 200);
      }
      await ask();
      const first = await waitForMail(before + 1);
      assert.ok(first && first.text.includes(request.reference), log);
      await sleep(400);
      assert.equal(smtp.mails.length, before + 1, 'asked five times, emailed once');
      await login('teacher-001', 'scholaryx-teacher');
      assert.equal((await call('POST', `/api/teacher/requests/${request.id}/sign`, { decision: 'declined', note: 'กรุณาแก้ไข' })).status, 200);
      await login('64000001', 'a brand new password 2569');
      await ask();
      assert.ok(await waitForMail(before + 2), 'asked again after the answer: emailed again');
    });
    await check('forgot password: one address cannot have links sent to every account; over the limit the answer is the same for any account', async () => {
      const ask = (identifier) => fetch(`${base}/api/auth/forgot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier }) });
      const accounts = ['staff-001', 'staff-002', 'teacher-001', 'teacher-002', 'teacher-003', 'admin'];
      let refused = null;
      for (let i = 0; i < 40 && !refused; i++) {
        const r = await ask(i % 2 ? `nobody-${i}` : accounts[(i / 2) % accounts.length]);
        if (r.status === 429) refused = r;
        else assert.deepEqual(await r.json(), { ok: true });
      }
      assert.ok(refused, 'refused after a number of requests from one address');
      assert.ok(Number(refused.headers.get('retry-after')) > 0, 'says how long to wait');
      await sleep(300);
      const before = smtp.mails.length;
      const known = await ask('teacher-001');
      const unknown = await ask('nobody-at-all');
      assert.equal(known.status, 429);
      assert.equal(unknown.status, 429);
      assert.deepEqual(await known.json(), await unknown.json(), 'same answer whether or not the account exists');
      await sleep(300);
      assert.equal(smtp.mails.length, before, 'no email once over the limit');
    });
  } finally {
    server.kill();
    smtp.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { mailChecks, fakeSmtp };
