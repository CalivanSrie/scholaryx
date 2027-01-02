// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const totp = require('../../server/lib/totp');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { testPort, startError, waitForServer } = require('../lib/ports');
const { verifyPassword } = require('../../server/lib/password');
const { withLinkWorld } = require('./pub1-links');

const ADMIN_PASSWORD = 'Guarded-links-river-2569';

const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PEOPLE = {
  admin: ['admin', 'scholaryx-admin'],
  staff: ['staff-001', 'scholaryx-staff'],
  teacher: ['teacher-003', 'scholaryx-teacher3'],
  student: ['64000001', 'scholaryx-demo'],
};

const LIVE = 'https://docs.example.edu';
const livePassword = (password) => `${password} river 2569`;

async function startSite(root, { env = {}, settings = null, live = false } = {}) {
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-rules-'));
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  if (settings) fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify(settings));
  let seed = SAMPLE_SEED;
  const passwordOf = (who) => (live ? livePassword(PEOPLE[who][1]) : PEOPLE[who][1]);
  if (live) {
    const data = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8'));
    data.users.forEach((u) => { u.password = livePassword(u.password); });
    seed = path.join(tmp, 'seed.json');
    fs.writeFileSync(seed, JSON.stringify(data));
  }
  const all = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: seed,
    SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real', SCX_SMTP_URL: '', ...(live ? { SCX_PUBLIC_URL: LIVE, SCX_TWO_FACTOR_ROLES: 'admin,staff' } : { SCX_TWO_FACTOR_ROLES: '' }), ...env,
  };
  for (const [key, value] of Object.entries(all)) if (value === null) delete all[key];
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env: all, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  function browser({ agent = CHROME_WINDOWS, headers: always = {} } = {}) {
    const jar = new Map();
    const lines = [];
    async function call(method, url, { body, headers = {} } = {}) {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(url.startsWith('http') ? url : base + url, {
        method,
        redirect: 'manual',
        headers: { 'User-Agent': agent, ...always, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
        body: body !== undefined && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
      });
      lines.length = 0;
      for (const line of res.headers.getSetCookie()) {
        lines.push(line);
        const pair = line.split(';')[0];
        const i = pair.indexOf('=');
        if (pair.slice(i + 1)) jar.set(pair.slice(0, i), pair.slice(i + 1));
        else jar.delete(pair.slice(0, i));
      }
      const type = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
    }
    const signIn = (who, password = passwordOf(who)) => call('POST', '/api/auth/login', { body: { identifier: PEOPLE[who][0], password } });
    return { jar, lines, call, signIn };
  }

  async function stop() {
    const ended = new Promise((resolve) => { server.once('exit', resolve); });
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await ended;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  try {
    if (env.SCX_HTTPS) {
      const end = Date.now() + 60000;
      while (!log.includes('running on https') && server.exitCode === null && Date.now() < end) await new Promise((r) => { setTimeout(r, 50); });
      if (!log.includes('running on https')) throw startError(port, log);
    } else await waitForServer(server, port, () => log);
  } catch (err) {
    await stop();
    throw err;
  }
  return { base, port, tmp, privateDir, browser, passwordOf, stop, log: () => log };
}

async function onSite(root, options, run) {
  const site = await startSite(root, options);
  try {
    await run(site);
  } finally {
    await site.stop();
  }
}

async function turnOnTwoStep(b, password) {
  const setup = await b.call('POST', '/api/me/2fa/setup', { body: { password } });
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  const on = await b.call('POST', '/api/me/2fa/enable', { body: { code: totp.codeAt(setup.data.secret) } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  return { secret: setup.data.secret, backup: [...on.data.backupCodes] };
}

async function signInRuleChecks({ check, root }) {
  await check('two-step rules: as installed, admins, staff and teachers are led to turn it on and can then work, and a student chooses', () => onSite(root, { env: { SCX_TWO_FACTOR_ROLES: null } }, async (site) => {
    for (const who of ['admin', 'staff', 'teacher']) {
      const b = site.browser();
      assert.equal((await b.signIn(who)).status, 200, `${who} still gets in`);
      assert.equal((await b.call('GET', '/api/me')).data.needsTwoFactorSetup, true, who);
      assert.equal((await b.call('GET', '/api/home')).data.error, 'two_factor_setup_required', who);
    }
    const teacher = site.browser();
    await teacher.signIn('teacher');
    assert.equal((await teacher.call('GET', '/teacher')).headers.get('location'), '/profile', 'a page leads to where it is set up');
    assert.equal((await teacher.call('GET', '/profile')).status, 200);
    await turnOnTwoStep(teacher, PEOPLE.teacher[1]);
    assert.equal((await teacher.call('GET', '/api/home')).status, 200, 'and everything works after it');
    assert.equal((await teacher.call('GET', '/teacher')).status, 200);
    const student = site.browser();
    await student.signIn('student');
    const me = (await student.call('GET', '/api/me')).data;
    assert.deepEqual([me.twoFactorRequired, me.needsTwoFactorSetup], [false, false]);
    assert.equal((await student.call('GET', '/api/home')).status, 200);
  }));

  await check('two-step rules: one switch in the back office asks it of every account at once, and settings sent without the switch leave it as it is', () => onSite(root, { env: { SCX_TWO_FACTOR_ROLES: '' } }, async (site) => {
    const student = site.browser();
    await student.signIn('student');
    assert.equal((await student.call('GET', '/api/home')).status, 200);
    const admin = site.browser();
    await admin.signIn('admin');
    const { settings } = (await admin.call('GET', '/api/admin/settings')).data;
    assert.deepEqual(settings.auth.twoFactor, { everyone: false }, 'off as installed');
    const save = (auth) => admin.call('POST', '/api/admin/settings', { body: { settings: { ...settings, auth }, password: PEOPLE.admin[1] } });
    assert.equal((await save({ ...settings.auth, twoFactor: { everyone: true } })).status, 200);
    assert.equal((await student.call('GET', '/api/home')).data.error, 'two_factor_setup_required');
    assert.equal((await student.call('GET', '/api/me')).data.needsTwoFactorSetup, true);
    await turnOnTwoStep(student, PEOPLE.student[1]);
    assert.equal((await student.call('GET', '/api/home')).status, 200);
    await turnOnTwoStep(admin, PEOPLE.admin[1]);
    const { twoFactor, ...older } = settings.auth;
    assert.equal(twoFactor.everyone, false);
    const sent = await admin.call('POST', '/api/admin/settings', { body: { settings: { ...settings, auth: older }, password: PEOPLE.admin[1] } });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.settings.auth.twoFactor.everyone, true, 'a page from before the update does not turn it off');
  }));

  await check('two-step rules: the list of an installation wins over the new default, and the shared accounts of a demo are asked for nothing', () => {
    const { createAccess } = require('../../server/lib/access');
    const person = (role) => ({ id: role, role, active: true });
    const shipped = JSON.parse(fs.readFileSync(path.join(root, 'config', 'app.json'), 'utf8'));
    assert.deepEqual(shipped.security.twoFactor.requiredRoles, ['admin', 'staff', 'teacher']);
    assert.equal(createAccess(shipped).twoFactorRequired(person('teacher')), true);
    const own = createAccess({ ...shipped, security: { twoFactor: { requiredRoles: ['admin', 'staff'] } } }, { twoFactorEveryone: () => false });
    assert.deepEqual(['admin', 'staff', 'teacher', 'student'].map((r) => own.twoFactorRequired(person(r))), [true, true, false, false]);
    const demo = createAccess(shipped, { twoFactorExempt: () => true, twoFactorEveryone: () => true });
    assert.equal(demo.twoFactorRequired(person('admin')), false);
    const everyone = createAccess(shipped, { twoFactorEveryone: () => true });
    assert.equal(everyone.twoFactorRequired(person('student')), true);
    assert.equal(everyone.whatIf({}).twoFactorRequired(person('student')), true, 'also when a change is tried out first');
  });

  await check('two-step rules: a configuration without the list asks teachers too, in the rules and in the roles a new database starts with, and a list written there wins', () => {
    const { createAccess } = require('../../server/lib/access');
    const { defaultRoles } = require('../../server/lib/permissions');
    const asked = (config) => {
      const access = createAccess(config);
      return ['admin', 'staff', 'teacher', 'student'].map((role) => [access.twoFactorRequired({ id: role, role, active: true }), defaultRoles(config).find((r) => r.id === role).requireTwoFactor]);
    };
    for (const config of [{}, { security: {} }, { security: { twoFactor: { trustSso: true } } }]) assert.deepEqual(asked(config), [[true, true], [true, true], [true, true], [false, false]], JSON.stringify(config));
    assert.deepEqual(asked({ security: { twoFactor: { requiredRoles: ['admin'] } } }), [[true, true], [false, false], [false, false], [false, false]]);
    assert.deepEqual(asked({ security: { twoFactor: { requiredRoles: [] } } }), [[false, false], [false, false], [false, false], [false, false]]);
  });

  await check('password resets asvs3 6.4.6: with email the person gets a link and the administrator learns no password; the old one ends, the link works once, and "forgot password" still helps', () => withLinkWorld(root, async (w) => {
    require('../../server/api/users').register(w.route, w.ctx);
    w.ctx.mail.resetByAdmin = (to, token, hours) => w.sent.push({ kind: 'admin_reset', to: to.id, email: to.email, token, hours });
    const admin = await w.person(['admin']);
    const student = await w.person(['student']);
    const reset = () => w.call('POST /api/admin/users/:id/password', { user: admin, params: { id: student.id }, body: { password: ADMIN_PASSWORD } });
    const answer = await reset();
    assert.deepEqual(answer, { sent: { email: student.email, hours: 24 } }, 'no password in the answer');
    const [letter] = w.sent.splice(0);
    assert.deepEqual([letter.kind, letter.to, letter.hours], ['admin_reset', student.id, 24]);
    assert.ok(!JSON.stringify([answer, w.audit]).includes(letter.token), 'the link is not shown to the administrator either');
    const after = await w.db.findUserById(student.id);
    assert.notEqual(after.passwordHash, student.passwordHash);
    assert.equal(await verifyPassword(ADMIN_PASSWORD, after.passwordHash), false, 'the old password ended');
    assert.equal(after.mustChangePassword, false);
    assert.equal(await w.setPassword(letter.token), 'ok');
    assert.equal(await w.setPassword(letter.token, 'Another-river-password-2571'), 'reset_link_expired', 'it works once');
    await reset();
    const [first] = w.sent.splice(0);
    await reset();
    const [second] = w.sent.splice(0);
    assert.equal(await w.setPassword(first.token), 'reset_link_expired', 'a newer reset ends the earlier link');
    const own = await w.forgot(student);
    assert.equal(await w.setPassword(own, 'My-own-river-password-2572'), 'ok', 'somebody whose link ran out asks for another alone');
    assert.equal(await w.setPassword(second.token), 'reset_link_expired');
    await assert.rejects(reset, (err) => err.status === 429, 'three an hour for one account');
  }));

  await check('password resets asvs3 6.4.6: an account without an address that mail can go to gets a temporary password although email is set up, and the list says which way each account goes', () => withLinkWorld(root, async (w) => {
    require('../../server/api/users').register(w.route, w.ctx);
    w.ctx.mail.resetByAdmin = (to) => w.sent.push(to.id);
    const admin = await w.person(['admin']);
    const shown = async (who) => (await w.call('GET /api/admin/users', { user: admin, query: new URLSearchParams({ q: who.studentId }) })).users[0].resetByLink === true;
    for (const email of ['', 'no address']) {
      const student = await w.person(['student']);
      await w.db.updateUser(student.id, { email });
      const answer = await w.call('POST /api/admin/users/:id/password', { user: admin, params: { id: student.id }, body: { password: ADMIN_PASSWORD } });
      assert.ok(answer.temporaryPassword && !answer.sent, JSON.stringify(Object.keys(answer)));
      assert.ok(await verifyPassword(answer.temporaryPassword, (await w.db.findUserById(student.id)).passwordHash));
      assert.equal(await shown(student), false, JSON.stringify(email));
      await w.db.updateUser(student.id, { email: `later-${student.id}@example.org` });
      assert.equal(await shown(student), true);
    }
    assert.deepEqual(w.sent, []);
  }));

  await check('password resets asvs3 6.4.6: without email a temporary password is shown as before, and an account that is off gets no link', () => withLinkWorld(root, async (w) => {
    require('../../server/api/users').register(w.route, w.ctx);
    const admin = await w.person(['admin']);
    const student = await w.person(['student']);
    const reset = () => w.call('POST /api/admin/users/:id/password', { user: admin, params: { id: student.id }, body: { password: ADMIN_PASSWORD } });
    w.ctx.mail.resetByAdmin = () => w.sent.push('link');
    w.ctx.mail.passwordResetReady = () => false;
    const shown = (await reset()).temporaryPassword;
    const after = await w.db.findUserById(student.id);
    assert.ok(await verifyPassword(shown, after.passwordHash));
    assert.equal(after.mustChangePassword, true);
    w.ctx.mail.passwordResetReady = () => true;
    await w.db.updateUser(student.id, { active: false });
    await assert.rejects(reset, (err) => err.code === 'account_off');
    assert.equal((await w.db.findUserById(student.id)).passwordHash, after.passwordHash, 'nothing changed');
    assert.deepEqual(w.sent, []);
  }));

  await check('university accounts asvs3 6.5.6: the owner unlinks it with the password, it then opens nothing, and only their own session links it again', () => withLinkWorld(root, async (w) => {
    const told = [];
    const ended = [];
    w.ctx.mail.signInChanged = (person, what, { byAdmin = false } = {}) => told.push([what, person.id, byAdmin]);
    w.ctx.auth.endAllSessions = (id) => { ended.push(id); };
    const now = (person) => w.db.findUserById(person.id);
    const student = await w.person(['student']);
    const unlink = async (body) => w.call('POST /api/auth/sso/unlink', { user: await now(student), body }).then(() => 'ok', (err) => err.code);
    assert.equal(await unlink({ password: ADMIN_PASSWORD }), 'no_university_account');
    w.comesAs(student);
    await w.finishSso(await w.startSso());
    assert.ok((await now(student)).ssoSubject);
    told.length = 0;
    assert.equal(await unlink({}), 'proof_needed');
    assert.equal(await unlink({ password: ADMIN_PASSWORD }), 'ok');
    assert.equal((await now(student)).ssoSubject || null, null);
    assert.deepEqual([told, ended], [[['university_unlinked', student.id, false]], [student.id]]);
    assert.ok(w.audit.some((e) => e.action === 'sso_unlinked' && e.by === student.id));
    const back = await w.finishSso(await w.startSso());
    assert.deepEqual([back.to, back.sessions], ['/login?sso=account_conflict', []], 'the lost university account does not open or join it again');
    assert.equal((await now(student)).ssoSubject || null, null);
    const linked = await w.finishSso(await w.startSso({ link: await now(student) }), { user: await now(student) });
    assert.deepEqual(linked.sessions, [student.id]);
    assert.ok((await now(student)).ssoSubject);
    assert.deepEqual((await w.finishSso(await w.startSso())).sessions, [student.id], 'and signs in as before');
  }));

  await check('university accounts asvs3 6.5.6: the only way into an account is not taken off by its owner; an administrator may, with a pause, and the person gets in with a new password', () => withLinkWorld(root, async (w) => {
    require('../../server/api/users').register(w.route, w.ctx);
    const admin = await w.person(['admin']);
    const student = await w.person(['student'], { passwordHash: '', ssoSubject: 'https://idp.example|only' });
    const now = () => w.db.findUserById(student.id);
    const own = async () => w.call('POST /api/auth/sso/unlink', { user: await now(), body: {} }).then(() => 'ok', (err) => err.code);
    assert.equal(await own(), 'only_way_in');
    assert.equal((await now()).ssoSubject, 'https://idp.example|only');
    const list = async () => (await w.call('GET /api/admin/users', { user: admin, query: new URLSearchParams({ q: student.studentId }) })).users[0];
    assert.equal((await list()).universityAccount, true);
    assert.ok(!JSON.stringify(await list()).includes('idp.example'), 'the identity itself is not shown');
    const unlink = (by, body) => w.call('POST /api/admin/users/:id/sso/unlink', { user: by, params: { id: student.id }, body }).then(() => 'ok', (err) => err.code);
    assert.equal(await unlink(admin, {}), 'proof_needed');
    assert.equal(await unlink(await w.person(['staff']), { password: ADMIN_PASSWORD }), 'admin_only');
    assert.equal(await unlink(admin, { password: ADMIN_PASSWORD }), 'ok');
    assert.equal(await unlink(admin, { password: ADMIN_PASSWORD }), 'no_university_account');
    assert.deepEqual([(await now()).ssoSubject || null, (await list()).universityAccount], [null, undefined]);
    assert.ok(w.protectedHolds.heldUntil(await now()) > Date.now(), 'somebody else changed how the account signs in');
    const { temporaryPassword } = await w.call('POST /api/admin/users/:id/password', { user: admin, params: { id: student.id }, body: { password: ADMIN_PASSWORD } });
    assert.ok(await verifyPassword(temporaryPassword, (await now()).passwordHash));
  }));

  await check('university accounts asvs3 6.5.6: taking the university account off does not end a pause that came from it', () => withLinkWorld(root, async (w) => {
    const student = await w.person(['student'], { ssoSubject: 'https://idp.example|paused' });
    await w.protectedHolds.holdSource('sso', { by: null, fields: ['issuer'] });
    assert.ok(w.protectedHolds.heldUntil(student) > Date.now());
    await w.call('POST /api/auth/sso/unlink', { user: student, body: { password: ADMIN_PASSWORD } });
    assert.ok(w.protectedHolds.heldUntil(await w.db.findUserById(student.id)) > Date.now());
  }));

  await check('password resets asvs3 6.4.6: the letter leads to the reset page, says how long the link works and that nobody asks for it', () => {
    const { createMailNotices } = require('../../server/lib/mail-notices');
    const letters = [];
    const notices = createMailNotices({
      mailer: { enabled: true, send: (letter, opts) => letters.push({ ...letter, pool: opts.pool }) },
      settings: { get: () => ({ site: { publicUrl: LIVE } }), audit() {} }, branding: { appName: 'Test' },
    });
    notices.resetByAdmin({ id: 'u', studentId: 's-1', name: 'S', email: 's@example.edu', role: 'student' }, 'the+token', 24);
    assert.equal(letters.length, 1);
    assert.deepEqual([letters[0].to, letters[0].pool], ['s@example.edu', 'security']);
    for (const part of [letters[0].text, letters[0].html]) {
      assert.ok(part.includes(`${LIVE}/reset#token=the%2Btoken`), 'the link');
      assert.match(part, /24 (hours|ชั่วโมง)/);
    }
  });

  await check('sessions asvs3 7.2.4: a password or code given again replaces the session token at once, keeps the sign-in and its end, and a proof given just before still counts', () => onSite(root, {}, async (site) => {
    const b = site.browser();
    await b.signIn('admin');
    const password = site.passwordOf('admin');
    const change = (given) => b.call('POST', '/api/admin/features', { body: { changes: { feedback: true }, password: given } });
    const sid = () => b.jar.get('scx_sid');
    const first = sid();
    const before = (await b.call('GET', '/api/me')).data.sessionEndsIn;
    const opened = (await b.call('GET', '/api/me/sessions')).data.sessions[0].createdAt;
    const stale = (token) => site.browser().call('GET', '/api/me', { headers: { Cookie: `scx_sid=${token}` } });
    assert.equal((await change('not the password')).data.error, 'wrong_password');
    assert.equal(sid(), first, 'a wrong password changes nothing');
    assert.equal((await change(password)).status, 200);
    const second = sid();
    assert.notEqual(second, first);
    assert.equal(b.lines.filter((line) => line.startsWith('scx_sid=')).length, 1);
    assert.equal((await stale(first)).status, 401, 'the older token ended');
    const me = await b.call('GET', '/api/me');
    assert.ok(me.status === 200 && me.data.sessionEndsIn <= before, 'it does not make the sign-in last longer');
    const { sessions } = (await b.call('GET', '/api/me/sessions')).data;
    assert.deepEqual([sessions.length, sessions[0].current, sessions[0].createdAt], [1, true, opened]);
    const refused = await b.call('POST', '/api/me/sessions/none/end', { body: { password } });
    assert.equal(refused.status, 404);
    const failed = await b.call('POST', '/api/admin/users/no-such-person/password', { body: { password } });
    assert.equal(failed.status, 404);
    assert.equal((await b.call('GET', '/api/me')).status, 200);
    const token = async () => (await b.call('POST', '/api/proof/token', { body: { purpose: 'timetable_import', password } })).data.token;
    const kept = [await token(), await token()];
    assert.ok(kept.every(Boolean), 'two proofs, each with a new session token');
    const file = Buffer.from('student_id,advisor_id\n64000001,teacher-003\n');
    const load = (t) => b.call('POST', '/api/admin/timetable/import/advisors', { body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'advisors.csv', 'X-Scholaryx-Proof-Token': t } });
    for (const t of kept) {
      const loaded = await load(t);
      assert.equal(loaded.status, 200, JSON.stringify(loaded.data));
    }
    assert.equal((await load(kept[0])).data.error, 'proof_needed', 'used once');
  }));

  await check('sessions asvs3 8.2.4: a session is refused in another kind of browser or system than the one it began in, that is written down once, and the person goes on', () => onSite(root, {}, async (site) => {
    const b = site.browser();
    await b.signIn('student');
    const cookie = `scx_sid=${b.jar.get('scx_sid')}`;
    const from = (agent) => site.browser({ agent }).call('GET', '/api/me', { headers: { Cookie: cookie } });
    assert.equal((await from(CHROME_WINDOWS.replace('140.0.0.0', '141.0.0.0'))).status, 200, 'an update of the browser is the same device');
    const phone = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
    for (const agent of [phone, phone, 'curl/8.9.1', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0']) assert.equal((await from(agent)).status, 401, agent);
    assert.equal((await b.call('GET', '/api/me')).status, 200, 'where it began it still works');
    const admin = site.browser();
    await admin.signIn('admin');
    const entries = (await admin.call('GET', '/api/admin/audit')).data.entries.filter((e) => e.action === 'session_other_device');
    assert.deepEqual(entries.map((e) => e.name), ['64000001: Chrome · Windows → Chrome · Android']);
  }));

  await check('sessions asvs3 8.2.4: an installation may turn that off in its own settings', async () => {
    const { createAuth } = require('../../server/lib/auth');
    const { createSessionStore } = require('../../server/lib/session');
    const sessions = createSessionStore({ ttlHours: 1 });
    try {
      const token = sessions.create('u1', 'Chrome · Windows');
      const user = { id: 'u1', active: true, role: 'student' };
      const seen = (options) => createAuth({ db: { findUserById: async () => user }, sessions, secureCookies: false, ...options }).currentUser({ method: 'GET', headers: { cookie: `scx_sid=${token}`, 'user-agent': 'curl/8' } });
      assert.equal(await seen({}), null);
      assert.equal((await seen({ sameDevice: false })).id, 'u1');
    } finally {
      sessions.close();
    }
  });

  await check('cookies: with https the language is kept in a __Host- cookie, and a choice saved under the older name is still read and moves to it', () => onSite(root, { live: true }, async (site) => {
    const NEW = (code) => `__Host-scx_lang=${code}; Path=/; SameSite=Lax; Max-Age=31536000; Secure`;
    const GONE = 'scx_lang=; Path=/; SameSite=Lax; Max-Age=0; Secure';
    const open = async (url, cookie = '') => {
      const res = await site.browser().call('GET', url, { headers: { Accept: 'text/html', ...(cookie ? { Cookie: cookie } : {}) } });
      return { lang: (/<html[^>]* lang="(\w+)"/.exec(res.data) || [])[1], set: res.headers.getSetCookie() };
    };
    assert.deepEqual((await open('/?lang=th')).set, [NEW('th'), GONE], 'chosen on a public page');
    const moved = await open('/login', 'scx_lang=th');
    assert.deepEqual([moved.lang, moved.set], ['th', [NEW('th'), GONE]], 'an older choice');
    const own = await open('/login', '__Host-scx_lang=en; scx_lang=th');
    assert.deepEqual([own.lang, own.set], ['en', []], 'the new name wins and nothing is set again');
    assert.deepEqual((await open('/login', 'scx_lang=xx')).set, [], 'no language, nothing to move');
    const b = site.browser();
    assert.equal((await b.signIn('student')).status, 200);
    assert.equal((await b.call('POST', '/api/me/language', { body: { lang: 'th' } })).status, 200);
    assert.deepEqual(b.lines, [NEW('th'), GONE], 'chosen in the account');
  }));

  await check('cookies: the older name of a cookie is read until the end of 2027 on https, and without https the plain name stays', () => {
    const { readHostCookie, hostCookieName, PLAIN_NAMES_UNTIL } = require('../../server/lib/http');
    const jar = { scx_lang: 'th' };
    assert.deepEqual(readHostCookie(jar, 'scx_lang', { secure: true, now: PLAIN_NAMES_UNTIL - 1 }), { value: 'th', plain: true });
    assert.deepEqual(readHostCookie(jar, 'scx_lang', { secure: true, now: PLAIN_NAMES_UNTIL }), { value: '', plain: false });
    assert.deepEqual(readHostCookie(jar, 'scx_lang', { secure: false, now: PLAIN_NAMES_UNTIL }), { value: 'th', plain: false });
    assert.equal(PLAIN_NAMES_UNTIL, Date.UTC(2028, 0, 1));
    assert.deepEqual([hostCookieName('scx_lang', true), hostCookieName('scx_lang', false)], ['__Host-scx_lang', 'scx_lang']);
  });

  await check('cookies: the pages themselves save the language under the __Host- name on https and take an older choice along', async () => {
    const saved = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch, CSSStyleSheet: globalThis.CSSStyleSheet };
    const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'i18n.js'), 'utf8').replace(/^import [^;]+;\r?\n/gm, '');
    const web = await import(`data:text/javascript;base64,${Buffer.from(`const appHeaders = () => ({});\n${source}`).toString('base64')}`);
    const visit = async (protocol, cookies, search = '') => {
      const jar = new Map(cookies);
      globalThis.location = { search, protocol };
      globalThis.fetch = async () => ({ json: async () => ({}) });
      globalThis.CSSStyleSheet = class { replaceSync() {} };
      globalThis.document = {
        get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
        set cookie(line) {
          const [pair, ...rest] = line.split('; ');
          const [name, value] = pair.split('=');
          if (rest.includes('Max-Age=0')) jar.delete(name);
          else if (!name.startsWith('__Host-') || (rest.includes('Secure') && rest.includes('Path=/'))) jar.set(name, value);
        },
        adoptedStyleSheets: [], querySelectorAll: () => [], documentElement: { lang: 'en', hasAttribute: () => false, getAttribute: () => null, dataset: {} },
      };
      await web.initI18n('en', { enabled: ['en', 'th'], default: 'en' });
      return [web.getLang(), [...jar]];
    };
    try {
      assert.deepEqual(await visit('https:', [['scx_lang', 'th']]), ['th', [['__Host-scx_lang', 'th']]]);
      assert.deepEqual(await visit('https:', [['scx_lang', 'en']], '?lang=th'), ['th', [['__Host-scx_lang', 'th']]]);
      assert.deepEqual(await visit('https:', [['scx_lang', 'th'], ['__Host-scx_lang', 'en']]), ['en', [['scx_lang', 'th'], ['__Host-scx_lang', 'en']]]);
      assert.deepEqual(await visit('https:', []), ['en', []], 'nothing is saved before somebody chooses');
      assert.deepEqual(await visit('http:', [['scx_lang', 'th']]), ['th', [['scx_lang', 'th']]]);
    } finally {
      Object.assign(globalThis, saved);
    }
  });
}

module.exports = { signInRuleChecks, onSite };
