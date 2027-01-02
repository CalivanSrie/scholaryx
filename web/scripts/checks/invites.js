'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { startMockOidc } = require('../lib/mock-oidc');
const { fakeSmtp } = require('./mail');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 60 * 60 * 1000;
const LEGACY_PASSWORD = 'claimed-before-you-9';
const subjectOf = (mail) => mail.subject.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b64) => Buffer.from(b64, 'base64').toString('utf8'));

function filesIn(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(p, ext));
    else if (ext.test(entry.name)) out.push(p);
  }
  return out;
}

async function signUpGoneChecks({ check, root, call, signIn }) {
  await check('sign-up is gone: /signup and its API answer 404, nothing links to it, no setting is left', async () => {
    await signIn('', '');
    assert.equal((await call('GET', '/signup')).status, 404);
    const api = await call('POST', '/api/auth/signup', { body: { studentId: '65009990', name: 'X', email: 'x0@example.org', password: 'long-enough-pw' } });
    assert.equal(api.status, 404);
    assert.ok(!('allowSignup' in (await call('GET', '/api/branding')).data.auth));
    assert.ok(!fs.existsSync(path.join(root, 'views', 'signup.html')));
    assert.ok(!fs.existsSync(path.join(root, 'public', 'js', 'pages', 'signup.js')));
    const pages = [...filesIn(path.join(root, 'views'), /\.html$/), ...filesIn(path.join(root, 'public', 'js'), /\.js$/)];
    assert.deepEqual(pages.filter((f) => /["'`]\/signup\b/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f)), []);
    const login = await call('GET', '/login');
    assert.doesNotMatch(login.data, /signup/i);
    await signIn('admin', 'scholaryx-admin');
    const auth = (await call('GET', '/api/admin/settings')).data.settings.auth;
    assert.ok(!('allowSignup' in auth), 'no allowSignup');
    assert.ok(!('createUsers' in auth.sso), 'no sso.createUsers');
    const net = (await call('GET', '/api/admin/network')).data;
    assert.ok(!('signupPerHour' in net.limits) && !('signupPerHour' in net.listedLimits), 'no sign-up limits');
  });

  await check('email off: no invitation anywhere; accounts are added with a temporary password as before', async () => {
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', '/api/admin/users')).data.canInvite, false);
    const refused = await call('POST', '/api/admin/users', { body: { studentId: '65008801', email: 'no.mail@example.org', name: 'No Mail', role: 'student', invite: true } });
    assert.equal(refused.status, 404);
    assert.deepEqual((await call('GET', '/api/admin/users?q=65008801')).data.users, [], 'nothing was made');
    const made = await call('POST', '/api/admin/users', { body: { studentId: '65008801', email: 'no.mail@example.org', name: 'No Mail', role: 'student' } });
    assert.equal(made.status, 201);
    assert.ok(made.data.temporaryPassword);
    assert.equal((await call('POST', `/api/admin/users/${made.data.user.id}/invite`, { body: {} })).status, 404);
    await signIn('', '');
    const page = await call('GET', '/invite?token=abc');
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
  });
}

async function expiryChecks({ check }) {
  const { createInvites } = require('../../server/lib/invites');
  const { register } = require('../../server/api/reset');
  const { hashPassword } = require('../../server/lib/password');
  await check('invitation: the link works for 7 days and not after', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-invite-'));
    try {
      const users = new Map();
      for (const id of ['old', 'fresh']) users.set(id, { id, studentId: `s-${id}`, name: id, email: `${id}@example.org`, passwordHash: '', active: true });
      const db = {
        async findUserByLogin(x) { return [...users.values()].find((u) => u.studentId === x) || null; },
        async findUserById(id) { return users.has(id) ? { ...users.get(id) } : null; },
        async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
      };
      const tokens = {};
      const settings = { privateDir: tmp, audit() {} };
      const mail = { passwordResetReady: () => true, invitation(u, token) { tokens[u.id] = token; } };
      const admin = { id: 'admin', name: 'Admin' };
      await createInvites({ db, settings, mail }, { now: () => Date.now() - 7 * DAY - 60000 }).send(users.get('old'), admin);
      await createInvites({ db, settings, mail }, { now: () => Date.now() - 6 * DAY }).send(users.get('fresh'), admin);
      const routes = {};
      register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db, auth: { endAllSessions() {} }, settings, config: { app: { server: {} } }, mail, rateLimits: { take() {} },
      });
      const reset = (token) => routes['POST /api/auth/reset']({ body: { token, password: 'a long new password 2569' } }).then(() => 'ok', (e) => e.code);
      assert.equal(await reset(tokens.old), 'reset_link_expired', 'after 7 days');
      assert.equal(await reset(tokens.fresh), 'ok', 'within 7 days');
      assert.ok(users.get('fresh').passwordHash);
      users.set('old', { ...users.get('old'), passwordHash: await hashPassword('already set 2569') });
      await assert.rejects(createInvites({ db, settings, mail }).send(users.get('old'), admin), (e) => e.code === 'already_has_password');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function inviteChecks({ check, root, call: mainCall, signIn: mainSignIn }) {
  await signUpGoneChecks({ check, root, call: mainCall, signIn: mainSignIn });
  await expiryChecks({ check });

  const smtp = await fakeSmtp();
  const idp = await startMockOidc();
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-invites-'));
  const seed = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8'));
  seed.users.push(
    { id: 'u-legacy-victim', studentId: '65007777', email: 'victim.v@example.edu', name: 'Pre Claim', faculty: '', role: 'student', password: LEGACY_PASSWORD, signedUp: true },
    { id: 'u-legacy-attacker', studentId: '65007778', email: 'attacker.a@example.org', name: 'Pre Claim', faculty: '', role: 'student', password: LEGACY_PASSWORD, signedUp: true },
  );
  const seedFile = path.join(tmp, 'seed.json');
  fs.writeFileSync(seedFile, JSON.stringify(seed));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: seedFile,
      SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base,
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jar = new Map();
  async function call(method, url, body) {
    const cookies = [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(url.startsWith('http') ? url : base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookies && !url.startsWith('http') ? { Cookie: cookies } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      const at = pair.indexOf('=');
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  }
  const signOut = () => jar.clear();
  const signIn = async (identifier, password) => {
    signOut();
    return call('POST', '/api/auth/login', { identifier, password });
  };
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const waitForMail = async (n) => {
    for (let i = 0; i < 50 && smtp.mails.length < n; i++) await sleep(100);
    return smtp.mails[n - 1];
  };
  const tokenOf = (mail) => ((mail && mail.text.match(/\/invite#token=([\w-]+)/)) || [])[1];
  const nextInvitation = async (from) => {
    for (let i = 0; i < 50 && !smtp.mails.slice(from).some(tokenOf); i++) await sleep(100);
    return smtp.mails.slice(from).find(tokenOf);
  };
  const setPassword = (token, password) => call('POST', '/api/auth/reset', { token, password });
  let counter = 0;
  async function invite(extra = {}) {
    counter += 1;
    const person = { studentId: `66000${String(counter).padStart(3, '0')}`, email: `invited.${counter}@example.edu`, name: `Invited Person ${counter}`, role: 'student', invite: true, ...extra };
    await asAdmin();
    const before = smtp.mails.length;
    const r = await call('POST', '/api/admin/users', person);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const mail = await waitForMail(before + 1);
    assert.ok(mail, `an invitation was sent\n${log}`);
    return { person, user: r.data.user, data: r.data, mail, token: tokenOf(mail) };
  }
  const resend = async (id) => {
    await asAdmin();
    return call('POST', `/api/admin/users/${id}/invite`, { password: 'scholaryx-admin' });
  };
  const audit = async () => {
    await asAdmin();
    return (await call('GET', '/api/admin/audit')).data.entries;
  };

  try {
    await waitForServer(server, port, () => log);

    await check('sign-up is gone: an account made on the old sign-up page still signs in', async () => {
      const r = await signIn('65007777', LEGACY_PASSWORD);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal((await call('GET', '/api/me')).data.user.studentId, '65007777');
    });

    await check('invitation: an admin adds an account and the person gets an email in their language with a one-time link', async () => {
      await asAdmin();
      assert.equal((await call('GET', '/api/admin/users')).data.canInvite, true);
      const { person, user, data, mail, token } = await invite();
      assert.equal(data.invited, true);
      assert.equal(data.temporaryPassword, undefined, 'no temporary password');
      assert.equal(user.hasPassword, false);
      assert.equal(user.mustChangePassword, false);
      assert.ok(user.invitedAt && !Number.isNaN(Date.parse(user.invitedAt)));
      assert.equal(mail.to, person.email);
      assert.match(subjectOf(mail), /^\[.+\] (เชิญเข้าใช้งาน .+|Your .+ account is ready)$/);
      assert.ok(token, mail.text);
      assert.ok(mail.text.includes(`${base}/invite#token=`), 'the link uses the site address');
      assert.ok(mail.text.includes('เรียน Invited Person') || mail.text.includes('Dear Invited Person'), 'a greeting in the language of the person');
      assert.ok(mail.text.includes(person.studentId) && /7 days|7 วัน/.test(mail.text));
      assert.ok(mail.html.includes(`href="${base}/invite#token=${token}"`));
      assert.match(mail.html, /Scholaryx · Powered by <strong>ArkadianHaus<\/strong>/);
      const entries = await audit();
      assert.ok(entries.some((e) => e.action === 'user_invited' && e.name.includes(person.studentId)));
    });

    await check('invitation: until the password is set, no password opens the account (not even the stand-in timing password)', async () => {
      const { person } = await invite();
      for (const pw of ['scholaryx-timing-guard', 'anything-at-all', '']) {
        const r = await signIn(person.studentId, pw || 'x');
        assert.equal(r.status, 401);
        assert.equal(r.data.error, 'invalid_credentials');
        assert.ok(!jar.get('scx_sid'), 'no session');
      }
    });

    await check('invitation: the link opens the set-password page, sets the password once, and the person signs in', async () => {
      const { person, token, user } = await invite();
      signOut();
      const page = await call('GET', `/invite?token=${token}`);
      assert.equal(page.status, 200);
      assert.match(page.data, /id="invite-lead"/);
      assert.equal((await setPassword(token, 'short')).data.error, 'weak_password');
      assert.equal((await setPassword(token, 'my own new password 2569')).status, 200);
      assert.equal((await setPassword(token, 'another new password 2569')).data.error, 'reset_link_expired', 'used once');
      assert.equal((await signIn(person.studentId, 'my own new password 2569')).status, 200);
      assert.equal((await call('GET', '/api/me')).data.user.studentId, person.studentId);
      const entries = await audit();
      assert.ok(entries.some((e) => e.action === 'invite_accepted' && e.name === person.studentId));
      const again = await resend(user.id);
      assert.equal(again.status, 409);
      assert.equal(again.data.error, 'already_has_password');
      const row = (await call('GET', `/api/admin/users?q=${person.studentId}`)).data.users[0];
      assert.equal(row.hasPassword, true);
    });

    await check('invitation: "resend" sends a new link and the old one stops working at once', async () => {
      const { user, token: first } = await invite();
      const before = smtp.mails.length;
      const r = await resend(user.id);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const second = tokenOf(await nextInvitation(before));
      assert.ok(second && second !== first);
      signOut();
      assert.equal((await setPassword(first, 'my own new password 2569')).data.error, 'reset_link_expired');
      assert.equal((await setPassword(second, 'my own new password 2569')).status, 200);
      assert.ok((await audit()).some((e) => e.action === 'user_reinvited'));
    });

    await check('invitation: changing the email or turning the account off ends the link; a turned-off account gets none', async () => {
      const moved = await invite();
      await asAdmin();
      assert.equal((await call('POST', `/api/admin/users/${moved.user.id}`, { email: `moved.${counter}@example.edu`, password: 'scholaryx-admin' })).status, 200);
      signOut();
      assert.equal((await setPassword(moved.token, 'my own new password 2569')).data.error, 'reset_link_expired', 'after an email change');
      const off = await invite();
      await asAdmin();
      assert.equal((await call('POST', `/api/admin/users/${off.user.id}`, { active: false, password: 'scholaryx-admin' })).status, 200);
      const refused = await resend(off.user.id);
      assert.equal(refused.status, 409);
      assert.equal(refused.data.error, 'account_off');
      await asAdmin();
      assert.equal((await call('POST', `/api/admin/users/${off.user.id}`, { active: true })).data.error, 'proof_needed', 'turning an account on asks who you are, like turning it off');
      assert.equal((await call('POST', `/api/admin/users/${off.user.id}`, { active: true, password: 'scholaryx-admin' })).status, 200);
      signOut();
      assert.equal((await setPassword(off.token, 'my own new password 2569')).data.error, 'reset_link_expired', 'after turning off and on again');
    });

    await check('invitation: at most 3 an hour to one account; only admins may send them', async () => {
      const { user } = await invite();
      assert.equal((await resend(user.id)).status, 200);
      assert.equal((await resend(user.id)).status, 200);
      const over = await resend(user.id);
      assert.equal(over.status, 429);
      assert.equal(over.data.error, 'too_many_invites');
      assert.ok(Number(over.headers.get('retry-after')) > 0);
      await signIn('staff-001', 'scholaryx-staff');
      assert.equal((await call('POST', `/api/admin/users/${user.id}/invite`, {})).status, 403);
      signOut();
      assert.equal((await call('POST', `/api/admin/users/${user.id}/invite`, {})).status, 401);
    });

    await check('invitation: an account manager without the right to manage roles cannot resend an admin\'s invitation (nothing sent, the link still works)', async () => {
      await asAdmin();
      const rootId = (await call('GET', '/api/admin/org-units')).data.rootId;
      const role = await call('POST', '/api/admin/roles', { id: 'invite_acct_manager', name: { en: 'Account manager' }, permissions: ['requests.own', 'admin.users'], password: 'scholaryx-admin' });
      assert.equal(role.status, 201, JSON.stringify(role.data));
      const manager = await invite();
      signOut();
      assert.equal((await setPassword(manager.token, 'account manager password 2569')).status, 200);
      await asAdmin();
      const given = await call('POST', `/api/admin/users/${manager.user.id}/roles`, { orgUnitId: rootId, roles: [{ roleId: 'invite_acct_manager', scopeUnitId: rootId }], password: 'scholaryx-admin' });
      assert.equal(given.status, 200, JSON.stringify(given.data));
      const target = await invite({ role: 'admin', password: 'scholaryx-admin' });
      const plain = await invite();

      assert.equal((await signIn(manager.person.studentId, 'account manager password 2569')).status, 200);
      const me = (await call('GET', '/api/me')).data;
      assert.ok(me.permissions.includes('admin.users') && !me.permissions.includes('admin.roles'));
      const before = smtp.mails.length;
      const refused = await call('POST', `/api/admin/users/${target.user.id}/invite`, {});
      assert.equal(refused.status, 403);
      assert.equal(refused.data.error, 'admin_roles_only');
      await sleep(300);
      assert.equal(smtp.mails.length, before, 'no invitation was sent');
      assert.equal((await call('POST', `/api/admin/users/${plain.user.id}/invite`, { password: 'account manager password 2569' })).status, 200, 'other accounts are fine');
      assert.ok(await waitForMail(before + 1));
      signOut();
      assert.equal((await setPassword(target.token, 'the admin own password 2569')).status, 200, 'the pending link was left as it was');
      assert.ok(!(await audit()).some((e) => e.action === 'user_reinvited' && e.name.includes(target.person.studentId)));
    });

    await check('invitation: unchecked, the admin gets a temporary password as before', async () => {
      await asAdmin();
      const r = await call('POST', '/api/admin/users', { studentId: '66009999', email: 'temp.pw@example.edu', name: 'Temp Password', role: 'student' });
      assert.equal(r.status, 201);
      assert.ok(r.data.temporaryPassword);
      assert.equal(r.data.user.invitedAt, null);
      assert.equal(r.data.user.mustChangePassword, true);
    });

    const ssoSettings = (sso = {}) => ({
      site: { publicUrl: '' },
      auth: {
        passkey: { enabled: false, rpId: '', origins: [] },
        sso: { enabled: true, provider: 'other', tenantId: '', issuer: idp.issuer, clientId: idp.clientId, scopes: 'openid email profile', matchBy: 'email', studentIdClaim: 'student_id', allowedDomains: [], ...sso },
      },
      server: { allowedOrigins: [] },
    });
    const saveSso = async (sso, secret = '') => {
      await asAdmin();
      const on = await call('POST', '/api/admin/features', { changes: { sso: true }, password: 'scholaryx-admin' });
      assert.equal(on.status, 200, JSON.stringify(on.data));
      const r = await call('POST', '/api/admin/settings', { settings: ssoSettings(sso), ssoClientSecret: secret, password: 'scholaryx-admin' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    };
    const ssoRound = async ({ keep = false, password = '' } = {}) => {
      if (!keep) signOut();
      jar.delete('scx_sso');
      const start = keep ? await call('POST', '/api/auth/sso/link', { password }) : await call('GET', '/api/auth/sso');
      const back = await fetch(keep ? start.data.url : start.headers.get('location'), { redirect: 'manual' });
      const u = new URL(back.headers.get('location'));
      return (await call('GET', u.pathname + u.search)).headers.get('location');
    };

    await check('sso: an account made on the old sign-up page in a student\'s name is not taken over by that student\'s university sign-in', async () => {
      await saveSso({}, idp.clientSecret);
      idp.state.user = { email: 'victim.v@example.edu', name: 'Victim', student_id: '65007777' };
      assert.equal(await ssoRound(), '/login?sso=account_conflict');
      assert.ok(!jar.get('scx_sid'), 'no session');
      await saveSso({ matchBy: 'studentId' });
      idp.state.user = { email: 'real.student@example.edu', name: 'Real Student', student_id: '65007778' };
      assert.equal(await ssoRound(), '/login?sso=account_conflict');
      assert.ok(!jar.get('scx_sid'));
      await saveSso({});
      assert.ok((await audit()).some((e) => e.action === 'sso_account_conflict'), 'recorded for the admin');
      assert.equal((await signIn('65007777', LEGACY_PASSWORD)).status, 200);
      idp.state.user = { email: 'victim.v@example.edu', name: 'Victim', student_id: '65007777' };
      assert.equal(await ssoRound({ keep: true, password: LEGACY_PASSWORD }), '/home');
      assert.equal(await ssoRound(), '/home', 'joined: later sign-ins need no password');
      assert.equal((await call('GET', '/api/me')).data.user.studentId, '65007777');
    });

    await check('sso: an invited account that has not set a password yet is opened by its own university account; nobody new gets in', async () => {
      const { person } = await invite();
      idp.state.user = { email: person.email, name: person.name, student_id: person.studentId };
      assert.equal(await ssoRound(), '/home');
      assert.equal((await call('GET', '/api/me')).data.user.studentId, person.studentId);
      idp.state.user = { email: 'never.added@example.edu', name: 'Never Added', student_id: '66123456' };
      assert.equal(await ssoRound(), '/login?sso=no_account');
      await asAdmin();
      assert.deepEqual((await call('GET', '/api/admin/users?q=never.added')).data.users, []);
    });
  } finally {
    server.kill();
    idp.close();
    smtp.server.close();
    if (/\[server\] unexpected error|\[unhandled\]/.test(log)) console.log(`[invites server]\n${log}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { inviteChecks };
