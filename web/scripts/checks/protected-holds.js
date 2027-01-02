'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { send } = require('./fuzz-server');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { startMockOidc } = require('../lib/mock-oidc');
const { fakeSmtp } = require('./mail');
const { confirmGrants, letPausesPass, serverCases, confirmOnServer } = require('../lib/grant-keeper');
const P = require('../../server/lib/permissions');

const ENG = 'คณะวิศวกรรมศาสตร์';
const MAIN = { id: 'admin', password: 'scholaryx-admin' };
const DAY = 24 * 3600e3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const subjectOf = (mail) => mail.subject.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b64) => Buffer.from(b64, 'base64').toString('utf8'));

async function unitChecks({ check }) {
  const { createAccess } = require('../../server/lib/access');
  const { createProtectedHolds, summarize } = require('../../server/lib/protected-holds');

  await check('holds: a paused account answers no for every protected right and yes for the rest; who holds a right is unchanged', async () => {
    const access = createAccess({});
    access.useOrg({ units: [], roles: [{ id: 'keeper', name: { en: 'K', th: 'K' }, permissions: ['requests.own', 'staff.requests', ...P.PROTECTED] }] });
    const root = access.tree().rootId;
    const u = { id: 'u1', active: true, orgUnitId: root, roles: [{ roleId: 'keeper', scopeUnitId: root }], confirmed: [...P.PROTECTED].map((right) => ({ roleId: 'keeper', scopeUnitId: root, right, token: '' })) };
    const before = [...P.PROTECTED].map((k) => access.can(u, k));
    access.useHolds((x) => (x.id === 'u1' ? Date.now() + DAY : 0));
    assert.deepEqual(before, [...P.PROTECTED].map(() => true));
    assert.deepEqual([...P.PROTECTED].filter((k) => access.can(u, k)), []);
    assert.ok(access.can(u, 'staff.requests') && access.can(u, 'requests.own'));
    assert.deepEqual([...P.PROTECTED].filter((k) => access.scopesHeld(u, k).length !== 1), []);
    assert.ok(access.holdsOver(u, 'records.approve', root));
    assert.ok(!access.permissions(u).some((k) => P.PROTECTED.has(k)));
    assert.ok([...P.PROTECTED].every((k) => access.heldPermissions(u).includes(k)));
    assert.deepEqual(access.scopeUnits(u, 'records.view'), []);
    assert.equal(access.whatIf().can(u, 'records.view'), false, 'a what-if copy pauses too');
  });

  await check('holds: only ever extend, a lift row ends one, and the protected set is every records right and every right marked protected', async () => {
    assert.deepEqual([...P.PROTECTED].sort(), P.PERMISSIONS.filter((p) => p.key.startsWith('records.') || p.protected === true).map((p) => p.key).sort());
    const t = Date.parse('2026-11-22T00:00:00Z');
    const rows = [
      { kind: 'hold', userId: 'a', at: new Date(t).toISOString(), until: new Date(t + DAY).toISOString() },
      { kind: 'hold', userId: 'a', at: new Date(t + 1000).toISOString(), until: new Date(t + 1000).toISOString() },
      { kind: 'hold', source: 'sso', at: new Date(t).toISOString(), until: new Date(t + DAY).toISOString() },
      { kind: 'lift', source: 'sso', at: new Date(t + 5).toISOString(), until: new Date(t + 5).toISOString() },
    ];
    const { accounts, sources } = summarize(rows);
    assert.equal(accounts.get('a'), t + DAY, 'a shorter hold never shortens');
    assert.equal(sources.has('sso'), false);
  });

  await check('holds: a sign-in source counts as changed only when it really changes: SMTP server or account, site address, SSO identity, directory', async () => {
    const { changes } = require('../../server/lib/protected-holds/sources');
    const state = (secrets, settings = {}, off = []) => ({ settings, secret: (n) => secrets[n] || '', on: (k) => !off.includes(k) });
    const smtp = { SCX_SMTP_URL: 'smtp://mailer:pw@mail.example.org:587' };
    assert.deepEqual(changes(state(smtp), state({ SCX_SMTP_URL: 'smtp://mailer:new-pw@mail.example.org:587' })), [], 'a new password for the same account');
    assert.deepEqual(changes(state(smtp), state({ SCX_SMTP_URL: 'smtp://other:pw@mail.example.org:587' })).map((c) => c.source), ['mail']);
    assert.deepEqual(changes(state(smtp), state({ SCX_SMTP_URL: 'smtp://mailer:pw@evil.example.org:587' })).map((c) => c.fields), [['smtpServer']]);
    assert.deepEqual(changes(state(smtp, { site: { publicUrl: 'https://a.example.org' } }), state(smtp, { site: { publicUrl: 'https://b.example.org' } })).map((c) => c.fields), [['publicUrl']]);
    assert.deepEqual(changes(state(smtp), state({})), [], 'turning mail off');
    const sso = (extra = {}) => ({ auth: { sso: { enabled: true, provider: 'other', issuer: 'https://idp.example.org', clientId: 'app', matchBy: 'email', allowedDomains: ['example.org'], ...extra } } });
    const ssoSecret = { SCX_SSO_CLIENT_SECRET: 's1' };
    assert.deepEqual(changes(state(ssoSecret, sso()), state({ SCX_SSO_CLIENT_SECRET: 's2' }, sso())), [], 'a new client secret for the same client');
    assert.deepEqual(changes(state(ssoSecret, sso()), state(ssoSecret, sso({ allowedDomains: ['example.org', 'evil.example.org'] }))).map((c) => c.fields), [['allowedDomains']]);
    assert.deepEqual(changes(state(ssoSecret, sso(), ['sso']), state(ssoSecret, sso())).map((c) => c.fields[0]), ['turnedOn']);
    assert.deepEqual(changes(state(ssoSecret, sso()), state(ssoSecret, sso(), ['sso'])), [], 'turning it off');
  });

  await check('holds: in the demo, protected try-out accounts are never paused, by an account or a source change', async () => {
    const rows = [];
    const access = createAccess({});
    const db = {
      addProtectedHold: async (r) => { rows.push(r); return r; },
      listProtectedHolds: async () => rows,
      findUserById: async (id) => ({ id, studentId: id, active: true, email: `${id}@example.org`, ssoSubject: 'x|y' }),
      listUsers: async () => [{ id: 'someone' }],
      listStudentRecords: async () => [],
    };
    const holds = createProtectedHolds({ db, settings: { audit() {} }, access, demoGuard: { isProtected: (u) => u.id === 'try-out' } });
    assert.equal(await holds.hold('try-out', { reason: 'password_reset', by: { id: 'visitor', name: 'V' } }), null);
    await holds.holdSource('sso', { by: { id: 'visitor', name: 'V' }, fields: ['clientId'] });
    assert.equal(holds.heldUntil({ id: 'try-out', active: true, email: 'x@example.org', ssoSubject: 'x|y' }), 0);
    assert.ok(holds.heldUntil({ id: 'other', active: true, email: 'x@example.org', ssoSubject: 'x|y' }) > Date.now());
  });
}

async function switchChecks({ check }) {
  const { createAccess } = require('../../server/lib/access');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { createFeatures } = require('../../server/lib/features');
  const { hashPassword } = require('../../server/lib/password');

  await check('holds: turning a sign-in source on pauses when students have records even if no staff holds a protected right; nobody and nothing pauses nothing', async () => {
    const access = createAccess({});
    const pausedBy = async (records) => {
      const rows = [];
      const db = {
        addProtectedHold: async (r) => { rows.push(r); return r; },
        listProtectedHolds: async () => rows,
        listUsers: async () => [],
        listStudentRecords: async () => (records ? [{ userId: 'pupil' }] : []),
      };
      const holds = createProtectedHolds({ db, settings: { audit() {} }, access });
      return (await holds.holdSource('sso', { by: { id: 'a', name: 'A' }, fields: ['turnedOn', 'issuer'] })).until;
    };
    assert.ok(Date.parse(await pausedBy(true)) > Date.now() + DAY - 60000, 'records exist: paused');
    assert.equal(await pausedBy(false), null, 'no holders and no records: nothing paused');
  });

  async function systems(fn) {
    const idp = await startMockOidc();
    try {
      const copy = (v) => JSON.parse(JSON.stringify(v));
      const state = {
        saved: {
          auth: { sso: { provider: 'other', tenantId: '', issuer: idp.issuer, clientId: idp.clientId, scopes: 'openid email profile', matchBy: 'email', studentIdClaim: '', allowedDomains: ['example.org'] } },
          dirSync: { provider: 'microsoft', tenantId: 'tenant', clientId: 'client', domains: ['example.edu'], mappings: [{ scope: 'group:x', roleId: 'student', unitId: 'u' }] },
          features: { sso: true, dirSync: true },
        },
      };
      let view = (m) => m;
      const secrets = { SCX_SSO_CLIENT_SECRET: idp.clientSecret, SCX_DIRSYNC_MS_SECRET: 'directory-secret' };
      const settings = {
        get: () => view(copy(state.saved)), getOverrides: () => copy(state.saved), saveOverrides: (n) => { state.saved = copy(n); }, useView: (f) => { view = f; },
        secret: (n) => secrets[n] || '', audit() {},
      };
      const features = createFeatures({ settings, env: {} });
      features.start();
      const calls = [];
      const protectedHolds = { holdSource: async (source, { fields }) => { calls.push(`${source}:${fields[0]}`); return null; } };
      const access = { require() {}, holdsOver: () => true, tree: () => ({ rootId: 'root' }) };
      const routes = new Map();
      require('../../server/api/features').register((m, p, h) => routes.set(`${m} ${p}`, h), { db: {}, auth: { listSessions: () => [] }, config: { app: { server: {} } }, settings, access, features, protectedHolds });
      const owner = { id: 'owner', name: 'Owner', passwordHash: await hashPassword('Switch-river-stone-2569') };
      const flip = (changes) => routes.get('POST /api/admin/features')({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, user: owner, body: { changes, password: 'Switch-river-stone-2569' } });
      await fn({ flip, calls, state });
    } finally {
      idp.close();
    }
  }

  await check('holds: Systems switching the university sign-in or the directory sync off tells the admins', async () => {
    await systems(async ({ flip, calls }) => {
      await flip({ sso: false, dirSync: false });
      assert.deepEqual(calls.sort(), ['directory:turnedOff', 'sso:turnedOff']);
    });
  });

  await check('holds: Systems switching the university sign-in or the directory sync on again, after a change while off, is a sign-in source change', async () => {
    await systems(async ({ flip, calls, state }) => {
      await flip({ sso: false, dirSync: false });
      calls.splice(0);
      state.saved.auth.sso.allowedDomains = ['example.org', 'elsewhere.example.org'];
      await flip({ sso: true });
      assert.deepEqual(calls.splice(0), ['sso:turnedOn']);
      await flip({ dirSync: true });
      assert.deepEqual(calls.splice(0), ['directory:turnedOn']);
      await flip({ sso: true, dirSync: true });
      assert.deepEqual(calls, [], 'no switch: nothing');
    });
  });
}

async function pauseNoticeWaits({ smtp = {} } = {}) {
  const { createAccess } = require('../../server/lib/access');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { createMailer } = require('../../server/lib/mailer');
  const { createMailNotices } = require('../../server/lib/mail-notices');
  const own = await fakeSmtp(smtp);
  own.server.on('connection', (socket) => socket.on('error', () => {}));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-holds-mail-'));
  const warn = console.warn;
  console.warn = () => {};
  try {
    const env = {
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
      SCX_MAIL_MAX_PER_HOUR: '3', SCX_MAIL_MAX_SECURITY_PER_HOUR: '2', SCX_MAIL_MAX_PER_ADDRESS: '10',
    };
    const queueFile = path.join(tmp, 'private', 'mail-queue.json');
    const people = new Map();
    const rows = [];
    const db = {
      addProtectedHold: async (r) => { rows.push(r); return r; },
      listProtectedHolds: async () => rows,
      findUserById: async (id) => people.get(id) || null,
      getStudentRecord: async () => ({ id: 'rec' }),
      listUsers: async () => [],
    };
    const access = createAccess({});
    const start = () => {
      const mailer = createMailer(env, { queueFile });
      const mail = createMailNotices({ mailer, settings: { get: () => ({ site: { publicUrl: 'https://scholaryx.example.ac.th' } }), audit() {} }, branding: {} });
      return { mailer, holds: createProtectedHolds({ db, settings: { audit() {} }, access, mail }) };
    };
    const first = start();
    for (const to of ['n1@example.org', 'n2@example.org', 'n3@example.org']) await first.mailer.sendNow({ to, subject: 'news', text: 'news' });
    for (const id of ['puppet1', 'puppet2', 'puppet3', 'victim']) {
      people.set(id, { id, studentId: id, name: id, email: `${id}@example.org`, active: true, role: 'student' });
      await first.holds.hold(id, { reason: 'password_reset', by: { id: 'admin', name: 'Admin' } });
    }
    const told = (to) => own.mails.filter((m) => m.to === to).length;
    for (let i = 0; i < 50 && own.mails.length < 5; i++) await sleep(100);
    if (typeof first.mailer.retry === 'function') await first.mailer.retry();
    assert.equal(told('puppet1@example.org') + told('puppet2@example.org'), 2, 'the notices have an allowance of their own');
    assert.equal(told('victim@example.org'), 0);
    const second = start();
    for (let i = 0; i < 200 && !told('victim@example.org'); i++) await sleep(100);
    assert.equal(told('victim@example.org'), 1, 'the waiting notice went out after the restart');
    assert.equal(told('puppet3@example.org'), 1);
    await second.mailer.retry();
    assert.equal(second.mailer.waiting(), 0, 'the notices that went out after the restart left the queue');
    assert.equal(told('victim@example.org') + told('puppet3@example.org'), 2, 'and none went out twice');
    for (let i = 0; i < 8; i++) second.mailer.send({ to: 'flood@example.org', subject: 's', text: 't' }, { pool: 'security' });
    for (let i = 0; i < 8; i++) await second.mailer.sendNow({ to: `x${i}@example.org`, subject: 's', text: 't' }).catch(() => {});
    assert.ok(second.mailer.waiting() <= 5, 'at most 5 wait for one address');
  } finally {
    console.warn = warn;
    own.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function noticeMailChecks({ check }) {
  const { createAccess } = require('../../server/lib/access');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { createMailer } = require('../../server/lib/mailer');
  const { createMailNotices } = require('../../server/lib/mail-notices');

  await check('holds: a pause notice is not lost when other mail and resets of other accounts use up the hourly email; it waits and goes out after a restart', async () => {
    await pauseNoticeWaits();
  });

  const queued = async (body) => {
    const codes = { 'gone@example.org': 550, 'full@example.org': 452 };
    const late = { 'body@example.org': ['message', 554], 'nodata@example.org': ['data', 550] };
    const own = await fakeSmtp({ refuse: (to) => codes[to] || 0, refuseContent: (to, step, m) => (late[to] && late[to][0] === step ? late[to][1] : step === 'message' && m && m.text.includes('poison') ? 554 : 0) });
    own.server.on('connection', (socket) => socket.on('error', () => {}));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-holds-queue-'));
    const queueFile = path.join(tmp, 'private', 'mail-queue.json');
    const warn = console.warn;
    const realNow = Date.now;
    let shift = 0;
    console.warn = () => {};
    Date.now = () => realNow() + shift;
    const env = (security) => ({
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
      SCX_MAIL_MAX_PER_HOUR: '1', SCX_MAIL_MAX_SECURITY_PER_HOUR: String(security), SCX_MAIL_MAX_PER_ADDRESS: '10',
    });
    const seed = (tos, first = new Set()) => {
      fs.mkdirSync(path.dirname(queueFile), { recursive: true });
      const t = Date.now() - 3600e3;
      const items = tos.map((to, i) => ({ id: `q${i}`, at: new Date(t + i * 1000).toISOString(), tries: 0, ...(first.has(to) ? { priority: true } : {}), msg: { to, subject: `n${i}`, text: `t${i}`, html: '' } }));
      fs.writeFileSync(queueFile, JSON.stringify({ items }));
    };
    const start = async (security, onDrop = null) => {
      const mailer = createMailer(env(security), { queueFile, onDrop });
      await mailer.sendNow({ to: 'news@example.org', subject: 'news', text: 'news' });
      return mailer;
    };
    const later = (ms) => { shift += ms; };
    const saved = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).items;
    const put = (list) => {
      fs.mkdirSync(path.dirname(queueFile), { recursive: true });
      const t = Date.now() - 3600e3;
      const items = list.map((o, i) => ({ id: `q${i}`, at: new Date(t + i * 1000).toISOString(), tries: 0, ...(o.priority ? { priority: true } : {}), ...(o.refused ? { refused: true } : {}), msg: { to: o.to, subject: o.subject || `n${i}`, text: o.text || `t${i}`, html: '' } }));
      fs.writeFileSync(queueFile, JSON.stringify({ items }));
    };
    try {
      await body({ seed, put, start, later, saved, to: (addr) => own.mails.filter((m) => m.to === addr).map((m) => m.subject), mails: own.mails, queueFile });
    } finally {
      Date.now = realNow;
      console.warn = warn;
      own.server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  await check('holds: a notice the mail server refuses does not hold up the notices behind it; that address waits longer, and one refused for good three times is dropped', async () => {
    await queued(async ({ seed, start, later, saved, to }) => {
      seed(['gone@example.org', 'full@example.org', 'a@example.org', 'gone@example.org', 'b@example.org']);
      const mailer = await start(50);
      await mailer.retry();
      assert.deepEqual([...to('a@example.org'), ...to('b@example.org')], ['n2', 'n4'], 'the notices behind a refused one still go out');
      assert.deepEqual(saved().map((i) => i.id).sort(), ['q0', 'q1', 'q3']);
      const backedOff = saved().find((i) => i.id === 'q0');
      assert.ok(backedOff.next && Date.parse(backedOff.next) > Date.now(), 'the refused address waits before it is tried again');
      await mailer.retry();
      assert.equal(saved().find((i) => i.id === 'q0').tries, 1, 'not tried again before its time');
      for (let i = 0; i < 4; i++) {
        later(7 * 3600e3);
        await mailer.retry();
      }
      const left = saved().map((i) => i.id);
      assert.ok(!left.includes('q0'), 'refused for good three times: dropped');
      assert.ok(left.includes('q1'), 'a passing refusal (4xx) keeps the notice until it expires');
    });
  });

  await check('holds: a notice dropped after the mail server refused the address for good is reported to the admins with the address hidden, and a failing report does not stop the queue', async () => {
    await queued(async ({ seed, start, later, saved, to }) => {
      const dropped = [];
      seed(['gone@example.org', 'a@example.org']);
      const mailer = await start(50, (info) => dropped.push(info));
      for (let i = 0; i < 4; i++) {
        later(7 * 3600e3);
        await mailer.retry();
      }
      assert.ok(!saved().some((i) => i.id === 'q0'), 'the notice is dropped');
      assert.equal(dropped.length, 1, 'the drop is reported once');
      assert.equal(dropped[0].to, 'g***@example.org');
      assert.ok(!JSON.stringify(dropped).includes('gone'), 'the full address is not given out');
      assert.deepEqual(to('a@example.org'), ['n1']);
    });
    await queued(async ({ seed, start, later, saved, to }) => {
      seed(['gone@example.org', 'a@example.org']);
      const mailer = await start(50, () => { throw new Error('audit down'); });
      for (let i = 0; i < 4; i++) {
        later(7 * 3600e3);
        await mailer.retry();
      }
      assert.ok(!saved().some((i) => i.id === 'q0'), 'dropped even when the report fails');
      assert.deepEqual(to('a@example.org'), ['n1']);
    });
  });

  await check('holds: queued notices go out first notice of each address first, and each address oldest first, so repeats to one address never hold up another', async () => {
    await queued(async ({ seed, start, to }) => {
      seed(['admin@example.org', 'admin@example.org', 'admin@example.org', 'admin@example.org', 'victim@example.org']);
      const mailer = await start(2);
      await mailer.retry();
      assert.deepEqual(to('admin@example.org'), ['n0'], 'the oldest of the address first');
      assert.deepEqual(to('victim@example.org'), ['n4'], 'the first notice of another address is not held up by repeats');
    });
  });

  await check('holds: a full queue of notices keeps room for an address with nothing waiting by letting go of the oldest repeat', async () => {
    await queued(async ({ seed, start, saved }) => {
      seed(Array.from({ length: 2000 }, (_, i) => `r${Math.floor(i / 5)}@example.org`));
      const mailer = await start(1);
      mailer.send({ to: 'victim@example.org', subject: 'paused', text: 't' }, { pool: 'security' });
      await mailer.retry();
      const items = saved();
      assert.ok(items.length <= 2000);
      assert.ok(items.some((i) => i.msg.to === 'victim@example.org'), 'the first notice of an address is kept');
      mailer.send({ to: 'r1@example.org', subject: 'again', text: 't' }, { pool: 'security' });
      await mailer.retry();
      assert.ok(!saved().some((i) => i.msg.subject === 'again'), 'a sixth for one address is still refused');
    });
  });

  await check('holds: a notice the mail server refuses after taking the address (at DATA or at the end of the message) is never counted as a refused address: it waits, is tried again, and is reported once', async () => {
    await queued(async ({ seed, start, later, saved, to }) => {
      const told = [];
      seed(['body@example.org', 'nodata@example.org', 'gone@example.org', 'a@example.org']);
      const mailer = await start(50, (info) => told.push(info));
      for (let i = 0; i < 5; i++) {
        later(7 * 3600e3);
        await mailer.retry();
      }
      const left = saved().map((i) => i.id);
      assert.ok(left.includes('q0'), 'refused at the end of the message: still waiting');
      assert.ok(left.includes('q1'), 'refused at DATA: still waiting');
      assert.ok(!left.includes('q2'), 'refused at RCPT for good three times: dropped');
      assert.ok(saved().every((i) => !i.bounces), 'a refusal after the address was taken never counts as a bounce');
      assert.ok(Date.parse(saved().find((i) => i.id === 'q0').next) > Date.now(), 'it waits longer before the next try');
      assert.deepEqual(told.filter((e) => e.reason === 'refused').map((e) => e.to).sort(), ['b***@example.org', 'n***@example.org'], 'reported once each, address hidden');
      assert.deepEqual(told.filter((e) => e.reason !== 'refused').map((e) => `${e.reason}:${e.to}`), ['bounced:g***@example.org']);
      assert.deepEqual(to('a@example.org'), ['n3']);
    });
  });

  await check('holds: several notices waiting for one address go out in one email, oldest first, and all of them leave the queue', async () => {
    await queued(async ({ seed, start, saved, mails }) => {
      seed(['admin@example.org', 'admin@example.org', 'admin@example.org', 'other@example.org']);
      const mailer = await start(1);
      await mailer.retry();
      const one = mails.filter((m) => m.to === 'admin@example.org');
      assert.equal(one.length, 1, 'one email');
      assert.equal(one[0].subject, 'n0');
      assert.ok(one[0].text.indexOf('t0') < one[0].text.indexOf('t1') && one[0].text.indexOf('t1') < one[0].text.indexOf('t2'), 'every notice, oldest first');
      assert.deepEqual(saved().map((i) => i.id), ['q3']);
    });
  });

  await check('holds: notices to admins and holders of protected rights go out first and still find room when 2000 notices to others fill the queue', async () => {
    await queued(async ({ seed, start, saved, to, queueFile }) => {
      const told = [];
      seed(Array.from({ length: 2000 }, (_, i) => `p${i}@example.org`));
      const mailer = await start(1, (info) => told.push(info));
      mailer.send({ to: 'admin@example.org', subject: 'source changed', text: 't' }, { pool: 'security', priority: true });
      await mailer.retry();
      assert.deepEqual(to('admin@example.org'), ['source changed'], 'the admin is told first');
      assert.equal(to('p0@example.org').length, 0);
      assert.equal(saved().length, 2000, 'nobody else was let go for it');
      assert.equal(told.length, 0);
      mailer.send({ to: 'late@example.org', subject: 'late', text: 't' }, { pool: 'security' });
      assert.ok(!saved().some((i) => i.msg.to === 'late@example.org'), 'with 2000 first notices waiting, a new one to someone else cannot take a first notice\'s place');
      assert.deepEqual(told.map((e) => `${e.reason}:${e.to}`), ['full:l***@example.org'], 'the refusal is reported');
      if (process.platform !== 'win32') assert.equal(fs.statSync(queueFile).mode & 0o777, 0o600);
    });
  });

  await check('holds: a full queue never lets go of the first notice of an address nor of a notice to an admin or holder; every notice let go is reported', async () => {
    await queued(async ({ seed, start, saved }) => {
      const told = [];
      const tos = ['victim@example.org', 'victim@example.org', 'victim@example.org', 'victim@example.org', 'victim@example.org',
        'boss@example.org', 'boss@example.org', 'boss@example.org', 'boss@example.org', 'boss@example.org'];
      for (let i = 0; tos.length < 2005; i++) tos.push(`p${i}@example.org`);
      seed(tos, new Set(['boss@example.org']));
      const mailer = await start(0, (info) => told.push(info));
      mailer.send({ to: 'new1@example.org', subject: 'new1', text: 't' }, { pool: 'security' });
      mailer.send({ to: 'new2@example.org', subject: 'new2', text: 't' }, { pool: 'security' });
      const ids = saved().map((i) => i.id);
      assert.ok(ids.includes('q0'), 'the first notice of the address with the most waiting is kept');
      assert.ok(['q5', 'q6', 'q7', 'q8', 'q9'].every((id) => ids.includes(id)), 'notices to an admin or holder are not let go for others');
      assert.ok(!ids.includes('q1') && !ids.includes('q2'), 'repeats are let go instead');
      assert.ok(saved().some((i) => i.msg.to === 'new1@example.org') && saved().some((i) => i.msg.to === 'new2@example.org'));
      assert.deepEqual(told.map((e) => `${e.reason}:${e.to}`), ['evicted:v***@example.org', 'evicted:v***@example.org']);
    });
  });

  await check('holds: a notice the mail server refuses for its content is sent on its own and waits on its own, so a later notice to the same address still goes out', async () => {
    await queued(async ({ put, start, saved, to }) => {
      const told = [];
      put([{ to: 'victim@example.org', subject: 'bad', text: 'poison' }, { to: 'victim@example.org', subject: 'good', text: 'fine' }]);
      const mailer = await start(50, (info) => told.push(info));
      await mailer.retry();
      await mailer.retry();
      assert.deepEqual(to('victim@example.org'), ['good'], 'the notice merged with a refused one goes out on its own');
      mailer.send({ to: 'victim@example.org', subject: 'later', text: 'fine again' }, { pool: 'security' });
      await mailer.retry();
      assert.deepEqual(to('victim@example.org'), ['good', 'later'], 'a later notice is neither held up nor merged with the refused one');
      const left = saved();
      assert.deepEqual(left.map((i) => i.msg.subject), ['bad'], 'only the refused notice waits');
      assert.ok(Date.parse(left[0].next) > Date.now(), 'the refused notice waits longer on its own');
      assert.equal(told.filter((e) => e.reason === 'refused').length, 1, 'only the notice that was refused on its own is reported, once');
    });
  });

  await check('holds: notices merged with a refused one are only marked to go alone: not refused, not reported, and still counted among the five places of their address', async () => {
    await queued(async ({ put, start, saved, later }) => {
      const told = [];
      put([{ to: 'victim@example.org', subject: 'bad', text: 'poison' }, { to: 'victim@example.org', subject: 'good1', text: 'fine' }, { to: 'victim@example.org', subject: 'good2', text: 'fine' }]);
      const mailer = await start(50, (info) => told.push(info));
      await mailer.retry();
      let items = saved();
      assert.equal(items.length, 3, 'nothing went out or was dropped yet');
      assert.ok(items.every((i) => i.alone === true && !i.refused), 'each is marked to go alone and none is refused');
      assert.equal(told.length, 0, 'nothing is reported for a merged refusal');
      mailer.send({ to: 'victim@example.org', subject: 'fourth', text: 'fine' }, { pool: 'security' });
      mailer.send({ to: 'victim@example.org', subject: 'fifth', text: 'fine' }, { pool: 'security' });
      mailer.send({ to: 'victim@example.org', subject: 'sixth', text: 'fine' }, { pool: 'security' });
      assert.ok(saved().some((i) => i.msg.subject === 'fifth'), 'the fifth place is still free');
      assert.ok(!saved().some((i) => i.msg.subject === 'sixth'), 'notices marked to go alone still count toward the five');
      later(7 * 3600e3);
      await mailer.retry();
      items = saved();
      assert.deepEqual(items.filter((i) => i.refused).map((i) => i.msg.subject), ['bad'], 'only the notice refused on its own is refused');
      assert.ok(!items.some((i) => i.msg.subject.startsWith('good') && i.refused), 'the others are not refused');
      assert.deepEqual(told.filter((e) => e.reason === 'refused').length, 1, 'one report, for the culprit only');
    });
  });

  await check('holds: a notice refused for its content does not take one of the five places of its address', async () => {
    await queued(async ({ put, start, saved }) => {
      const told = [];
      put([{ to: 'victim@example.org', text: 'poison', refused: true }, ...Array.from({ length: 4 }, () => ({ to: 'victim@example.org' }))]);
      const mailer = await start(0, (info) => told.push(info));
      mailer.send({ to: 'victim@example.org', subject: 'fifth', text: 't' }, { pool: 'security' });
      assert.ok(saved().some((i) => i.msg.subject === 'fifth'), 'room for a fifth deliverable notice');
      mailer.send({ to: 'victim@example.org', subject: 'sixth', text: 't' }, { pool: 'security' });
      assert.ok(!saved().some((i) => i.msg.subject === 'sixth'), 'a sixth deliverable one is still refused');
      assert.deepEqual(told.map((e) => `${e.reason}:${e.to}`), ['full:v***@example.org']);
    });
  });

  await check('holds: the five places of an address count notices to admins and holders apart from other notices, so other mail never keeps out a notice that goes first', async () => {
    await queued(async ({ put, start, saved }) => {
      put(Array.from({ length: 5 }, () => ({ to: 'boss@example.org' })));
      const mailer = await start(0);
      mailer.send({ to: 'boss@example.org', subject: 'urgent', text: 't' }, { pool: 'security', priority: true });
      assert.ok(saved().some((i) => i.msg.subject === 'urgent'), 'the notice that goes first is kept');
      for (let i = 0; i < 5; i++) mailer.send({ to: 'boss@example.org', subject: `urgent${i}`, text: 't' }, { pool: 'security', priority: true });
      assert.equal(saved().filter((i) => i.priority).length, 5, 'still five at most of its own kind');
      mailer.send({ to: 'boss@example.org', subject: 'plain', text: 't' }, { pool: 'security' });
      assert.ok(!saved().some((i) => i.msg.subject === 'plain'), 'a sixth other notice is still refused');
    });
  });

  await check('holds: a full share of notices that go first keeps the first such notice of each address, even when the address had other mail waiting before it', async () => {
    await queued(async ({ put, start, saved }) => {
      const told = [];
      const list = [{ to: 'boss@example.org' }, ...Array.from({ length: 5 }, () => ({ to: 'boss@example.org', priority: true }))];
      for (let i = 0; i < 495; i++) list.push({ to: `a${i}@example.org`, priority: true });
      put(list);
      const mailer = await start(0, (info) => told.push(info));
      mailer.send({ to: 'new@example.org', subject: 'new', text: 't' }, { pool: 'security', priority: true });
      const ids = saved().map((i) => i.id);
      assert.ok(ids.includes('q0') && ids.includes('q1'), 'the first notice that goes first of the address is kept');
      assert.ok(!ids.includes('q2'), 'a repeat is let go instead');
      assert.ok(saved().some((i) => i.msg.subject === 'new'));
      assert.deepEqual(told.map((e) => `${e.reason}:${e.to}`), ['evicted:b***@example.org']);
    });
  });

  await check('holds: a notice about an account goes first when the account is an admin or holds a protected right, and a notice to an admin always does', async () => {
    const sent = [];
    const mailer = { enabled: true, send: (msg, opts) => sent.push({ to: msg.to, opts: opts || {} }) };
    const mail = createMailNotices({ mailer, settings: { get: () => ({ site: { publicUrl: 'https://scholaryx.example.ac.th' } }), audit() {} }, branding: {} });
    const plain = { id: 's1', email: 's1@example.org', name: 'S' };
    mail.letter(plain, { th: 'x', en: 'x' }, { heading: { th: 'x', en: 'x' }, pool: 'security' });
    mail.letter(plain, { th: 'x', en: 'x' }, { heading: { th: 'x', en: 'x' }, pool: 'security', priority: true });
    mail.letter(plain, { th: 'x', en: 'x' }, { heading: { th: 'x', en: 'x' } });
    assert.deepEqual(sent.map((s) => s.opts.priority === true), [false, true, false]);
    assert.equal(sent[0].opts.pool, 'security');
    const letters = [];
    const people = new Map();
    const rows = [];
    const db = {
      addProtectedHold: async (r) => { rows.push(r); return r; },
      listProtectedHolds: async () => rows,
      findUserById: async (id) => people.get(id) || null,
      getStudentRecord: async () => ({ id: 'rec' }),
      listUsers: async () => [...people.values()].filter((u) => u.role === 'admin'),
    };
    const access = createAccess({});
    access.isWorkingAdmin = (u) => Boolean(u) && u.role === 'admin';
    const holds = createProtectedHolds({ db, settings: { audit() {} }, access, mail: { letter: (person, subject, opts) => letters.push({ to: person.email, opts }) } });
    people.set('st', { id: 'st', studentId: 'st', name: 'st', email: 'st@example.org', active: true, role: 'student' });
    people.set('ad', { id: 'ad', studentId: 'ad', name: 'ad', email: 'ad@example.org', active: true, role: 'admin' });
    await holds.hold('st', { reason: 'password_reset', by: { id: 'x', name: 'X' } });
    await holds.hold('ad', { reason: 'password_reset', by: { id: 'x', name: 'X' } });
    await holds.holdSource('mail', { fields: ['host'] });
    assert.deepEqual(letters.map((l) => `${l.to}:${l.opts.pool}:${l.opts.priority === true}`), [
      'st@example.org:security:false', 'ad@example.org:security:true', 'ad@example.org:security:true',
    ]);
  });
}

async function dirsyncCheck({ check, root }) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createSettings } = require('../../server/lib/settings');
  const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { startFakeDirectory } = require('../lib/fake-directory');
  const { hashPassword } = require('../../server/lib/password');

  await check('holds: the directory sync changing a student\'s email, and saving other directory settings, pause before the change', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => { throw new Error('no network'); };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-holds-dir-'));
    try {
      const dir = path.join(tmp, 'private');
      fs.mkdirSync(dir, { recursive: true });
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
      await applyOrgMigration(db, await planOrgMigration({ db, appConfig: {}, branding: { appName: 'Test' }, sites: [] }));
      const access = createAccess({});
      await access.reload(db);
      const audit = [];
      const base = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
      const settings = { ...base, audit: (e) => audit.push(JSON.parse(JSON.stringify(e))) };
      const fake = startFakeDirectory();
      const features = { on: () => true, ready() {} };
      const routes = new Map();
      const protectedHolds = createProtectedHolds({ db, settings, access });
      await protectedHolds.load();
      access.useHolds(protectedHolds.heldUntil);
      const ctx = {
        db, auth: { listSessions: () => [], endAllSessions() {} }, settings, access, features, protectedHolds,
        jobs: { has: () => true, every() {} }, dirSyncFetch: fake.fetchImpl, config: { app: { server: {} }, branding: {} },
      };
      const made = require('../../server/api/dirsync').register((m, p, h) => routes.set(`${m} ${p}`, h), ctx);
      const rootId = access.tree().rootId;
      const eng = access.tree().byName(ENG).id;
      const hash = await hashPassword('Directory-hold-river-2569');
      const owner = await db.createUser({ studentId: 'dh-admin', email: 'dh-admin@example.org', name: 'Owner', faculty: '', passwordHash: hash, role: 'admin', orgUnitId: rootId, roles: [{ roleId: 'admin', scopeUnitId: rootId }] });
      await db.createRole({ id: 'dh_view', name: { en: 'V', th: 'V' }, permissions: ['requests.own', 'records.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      await access.reload(db);
      await db.createUser({ studentId: 'dh-viewer', email: 'dh-viewer@example.org', name: 'Viewer', faculty: '', passwordHash: hash, role: 'staff', orgUnitId: eng, roles: [{ roleId: 'dh_view', scopeUnitId: eng }] });
      await require('../lib/grant-keeper').confirmHolders(db);
      const pupil = await db.createUser({ studentId: 'dh-pupil', email: 'dh-pupil@example.edu', name: 'Pupil', faculty: ENG, passwordHash: hash, role: 'student', orgUnitId: eng, roles: [{ roleId: 'student', scopeUnitId: eng }], directoryId: `ms:${fake.TENANT}:p1` });
      const call = (key, body) => routes.get(key)({ req: { headers: { host: 'scholaryx.test' }, socket: { remoteAddress: '127.0.0.1' } }, res: {}, user: owner, params: {}, query: new URLSearchParams(), body: { password: 'Directory-hold-river-2569', ...body } });
      const config = { provider: 'microsoft', tenantId: fake.TENANT, clientId: fake.MS_CLIENT, domains: ['example.edu'], mappings: [{ scope: 'group:0a0a0a0a-0000-4000-8000-00000000000a', label: 'S', roleId: 'student', unitId: eng }], schedule: { on: false, hours: 24 }, maxShare: 50 };
      await call('POST /api/admin/dirsync', { config, secret: fake.MS_SECRET });
      const first = audit.filter((e) => e.action === 'protected_source_hold');
      assert.equal(first.length, 1, JSON.stringify(audit.map((e) => e.action)));
      assert.ok(protectedHolds.heldUntil(await db.findUserById(pupil.id)) > Date.now(), 'an account linked to the directory is paused');
      await call('POST /api/admin/dirsync', { config });
      assert.equal(audit.filter((e) => e.action.startsWith('protected_source')).length, 1, 'the same values again: nothing new');
      const sync = made.sync;
      assert.ok(sync);
      const plan = { create: [], deactivate: [], conflicts: [], update: [{ userId: pupil.id, studentId: pupil.studentId, changes: ['email'], patch: { email: 'dh-pupil.new@example.edu' } }] };
      const order = [];
      const realUpdate = db.updateUser;
      db.updateUser = async (id, patch) => { order.push('update'); return realUpdate.call(db, id, patch); };
      const realAdd = db.addProtectedHold;
      db.addProtectedHold = async (row) => { order.push(`hold:${row.reason}`); return realAdd.call(db, row); };
      await sync.applyPlan(plan);
      assert.deepEqual(order.slice(0, 2), ['hold:email_changed', 'update']);
      assert.equal((await db.findUserById(pupil.id)).email, 'dh-pupil.new@example.edu');
      assert.ok(audit.some((e) => e.action === 'protected_hold' && e.name.startsWith('dh-pupil') && e.name.includes('email_changed')));
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.SCX_DIRSYNC_MS_SECRET;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

function startSite(root, { port, env }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-holds-'));
  const childEnv = {
    ...process.env, SCX_NO_DOTENV: '1', NODE_ENV: 'development', PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json',
    SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
    SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_JOBS: '0', SCX_BACKUP_DIR: path.join(tmp, 'backups'), ...env,
  };
  let child = null;
  let log = '';
  return {
    tmp,
    env: childEnv,
    log: () => log,
    async start() {
      child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => { log += d; });
      child.stderr.on('data', (d) => { log += d; });
      await waitForServer(child, port, () => log);
    },
    async stop() {
      if (!child || child.exitCode !== null) return;
      const done = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([done, sleep(5000)]);
    },
    letPausesPass: () => letPausesPass(childEnv.SCX_JSON_FILE),
    script(args) {
      return spawnSync(process.execPath, ['scripts/account-holds.js', ...args], { cwd: root, env: childEnv, encoding: 'utf8' });
    },
    remove: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

async function httpChecks({ check, root }) {
  const smtp = await fakeSmtp();
  smtp.server.on('connection', (socket) => socket.on('error', () => {}));
  const idp = await startMockOidc();
  const port = await testPort(process.env.SCX_HOLDS_PORT || undefined, 'protected holds');
  const base = `http://127.0.0.1:${port}`;
  const site = startSite(root, {
    port,
    env: { SCX_PUBLIC_URL: base, SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>' },
  });
  const cookies = new Map();
  const passwords = new Map([[MAIN.id, MAIN.password]]);
  const ids = {};

  async function request(who, method, url, body) {
    const res = await send(port, {
      method, path: url, body, timeout: 30000,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookies.has(who) ? { Cookie: cookies.get(who) } : {}) },
    });
    for (const line of [].concat(res.headers['set-cookie'] || [])) {
      const pair = line.split(';')[0];
      if (pair.startsWith('scx_sid=')) cookies.set(who, pair);
      if (pair.startsWith('scx_sso=')) cookies.set(`${who}:sso`, pair);
    }
    return { status: res.status, data: res.data || {}, text: res.text, headers: res.headers };
  }
  const need = (res, status = 200) => {
    assert.equal(res.status, status, JSON.stringify(res.data));
    return res.data;
  };
  const proved = (who, body = {}) => ({ ...body, password: passwords.get(who) });
  async function signIn(who, password = passwords.get(who)) {
    cookies.delete(who);
    need(await request(who, 'POST', '/api/auth/login', { identifier: who, password }));
  }
  async function newPassword(who, temporary) {
    await signIn(who, temporary);
    const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
    need(await request(who, 'POST', '/api/me/password', { current: temporary, next }));
    passwords.set(who, next);
    await signIn(who);
  }
  async function resetByAdmin(who) {
    const before = smtp.mails.length;
    const reset = need(await request(MAIN.id, 'POST', `/api/admin/users/${ids[who]}/password`, proved(MAIN.id)));
    assert.deepEqual(Object.keys(reset), ['sent'], 'no password is shown to the administrator');
    const letter = await waitMail((m) => smtp.mails.indexOf(m) >= before && m.to === reset.sent.email && /reset#token=/.test(m.text));
    assert.ok(letter, 'the link goes to the person');
    const token = letter.text.match(/reset#token=([\w-]+)/)[1];
    const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
    need(await request('anon', 'POST', '/api/auth/reset', { token, password: next }));
    passwords.set(who, next);
    await signIn(who);
    return token;
  }
  let keeper = '';
  let lastGiven = null;
  async function person(id, roles, home, { role = 'student' } = {}) {
    const body = { studentId: id, email: `${id}@example.org`, name: `Hold ${id}`, role, faculty: ENG };
    if (role === 'staff') body.staffFaculties = [ENG];
    const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, body)), 201);
    ids[id] = made.user.id;
    await newPassword(id, made.temporaryPassword);
    if (roles) {
      const given = need(await request(MAIN.id, 'POST', `/api/admin/users/${ids[id]}/roles`, proved(MAIN.id, { orgUnitId: home, roles: roles.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId })) })));
      lastGiven = given;
      if (keeper) await confirmGrants(request, keeper, passwords.get(keeper), { data: given });
      await signIn(id);
    }
    return ids[id];
  }
  const me = async (who) => need(await request(who, 'GET', '/api/me'));
  const held = async (who) => Boolean((await me(who)).hold);
  const audit = async () => need(await request(MAIN.id, 'GET', '/api/admin/audit')).entries;
  const waitMail = async (pred) => {
    for (let i = 0; i < 60; i++) {
      const hit = smtp.mails.find(pred);
      if (hit) return hit;
      await sleep(100);
    }
    return null;
  };
  const canView = async (who, pupil) => (await request(who, 'GET', `/api/records/${encodeURIComponent(ids[pupil])}`)).status === 200;

  const ssoRound = async (who, keep) => {
    if (!keep) cookies.delete(who);
    cookies.delete(`${who}:sso`);
    const startRes = keep ? await request(who, 'POST', '/api/auth/sso/link', proved(who)) : await request(who, 'GET', '/api/auth/sso');
    const back = await fetch(keep ? need(startRes).url : startRes.headers.location, { redirect: 'manual' });
    const u = new URL(back.headers.get('location'));
    const res = await send(port, { method: 'GET', path: u.pathname + u.search, headers: { Cookie: [cookies.get(who), cookies.get(`${who}:sso`)].filter(Boolean).join('; ') } });
    for (const line of [].concat(res.headers['set-cookie'] || [])) if (line.startsWith('scx_sid=')) cookies.set(who, line.split(';')[0]);
    return res.headers.location;
  };

  let ready = false;
  let eng = '';
  try {
    await check('holds http: a site with an admin, record holders, students and email', async () => {
      await site.start();
      await signIn(MAIN.id);
      const org = need(await request(MAIN.id, 'GET', '/api/admin/org-units'));
      eng = org.units.find((u) => u.kind === 'faculty' && u.name.th === ENG).id;
      need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id: 'ph_registrar', name: { en: 'R', th: 'R' }, permissions: ['requests.own', 'staff.requests', 'records.view', 'records.manage', 'records.approve'] })), 201);
      await person('ph-reg1', [['ph_registrar', eng]], eng, { role: 'staff' });
      assert.deepEqual((await me('ph-reg1')).permissions.filter((p) => p.startsWith('records.')), [], 'the first holder of a protected right waits for the server');
      await site.stop();
      confirmOnServer(root, site.env, serverCases({ data: lastGiven }).map((c) => c.reference));
      await site.start();
      await signIn('ph-reg1');
      keeper = 'ph-reg1';
      for (const id of ['ph-reg2', 'ph-reg3', 'ph-reg4', 'ph-reg5', 'ph-reg6', 'ph-reg7']) await person(id, [['ph_registrar', eng]], eng, { role: 'staff' });
      keeper = '';
      for (const id of ['ph-pupil', 'ph-pupil2', 'ph-pupil3']) await person(id, null, null);
      assert.ok(await canView('ph-reg1', 'ph-pupil'));
      assert.equal(await held('ph-reg1'), false);
      ready = true;
    });
    if (!ready) return;

    await check('holds http: an admin\'s password reset pauses the holder\'s record rights, tells the old address and the bell; other work goes on', async () => {
      const before = smtp.mails.length;
      const token = await resetByAdmin('ph-reg1');
      const view = await me('ph-reg1');
      assert.ok(view.hold && Date.parse(view.hold.until) > Date.now() + DAY - 120000, JSON.stringify(view.hold));
      assert.ok(!view.permissions.some((k) => P.PROTECTED.has(k)));
      assert.ok(view.permissions.includes('staff.requests'));
      assert.equal(await canView('ph-reg1', 'ph-pupil'), false);
      need(await request('ph-reg1', 'GET', '/api/staff/requests'));
      const mail = await waitMail((m, i) => smtp.mails.indexOf(m) >= before && m.to === 'ph-reg1@example.org' && /paused|พัก/.test(subjectOf(m)));
      assert.ok(mail, 'a notice to the address');
      assert.ok(mail.text.includes('24') && !mail.text.includes(token), 'no secret in the notice');
      const bell = need(await request('ph-reg1', 'GET', '/api/notifications'));
      assert.ok(bell.items.some((n) => n.kind === 'hold' && n.reason === 'password_reset' && n.until), JSON.stringify(bell.items.slice(0, 3)));
      assert.ok((await audit()).some((e) => e.action === 'protected_hold' && e.name.includes('ph-reg1')));
    });

    await check('holds http: a paused student cannot open or change their own record, consent or photo, but requests still work', async () => {
      await resetByAdmin('ph-pupil');
      const wrong = [];
      for (const [method, url, body] of [
        ['GET', '/api/records/me'], ['GET', `/api/records/${ids['ph-pupil']}`], ['GET', '/api/records/me/changes'], ['GET', '/api/records/me/views'],
        ['POST', '/api/records/me/consent', { given: true }], ['POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'x' } }],
        ['GET', '/api/records/me/photo'], ['GET', `/api/records/${ids['ph-pupil']}/photo`], ['POST', '/api/records/me/photo/removal', {}],
      ]) {
        const r = await request('ph-pupil', method, url, body);
        if (r.status !== 403 || r.data.error !== 'protected_hold' || !r.data.detail) wrong.push(`${method} ${url}: ${r.status} ${r.data.error}`);
      }
      assert.deepEqual(wrong, []);
      need(await request('ph-pupil', 'GET', '/api/requests'));
      assert.ok((await me('ph-pupil')).hold);
      assert.ok(await canView('ph-reg2', 'ph-pupil'), 'others with the right still open it');
    });

    await check('holds http: an admin\'s two-step reset pauses the holder', async () => {
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg2']}/2fa/reset`, proved(MAIN.id, { identityCheck: 'in_person' })));
      await signIn('ph-reg2');
      assert.equal(await held('ph-reg2'), true);
      assert.equal(await canView('ph-reg2', 'ph-pupil2'), false);
    });

    await check('holds http: an admin changing the email pauses the holder and tells the old address, not the new one', async () => {
      const before = smtp.mails.length;
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg3']}`, proved(MAIN.id, { email: 'ph-reg3.elsewhere@example.org' })));
      assert.equal((await request('ph-reg3', 'GET', '/api/me')).status, 401, 'the sessions of the account end');
      await signIn('ph-reg3');
      assert.equal(await held('ph-reg3'), true);
      const mail = await waitMail((m) => smtp.mails.indexOf(m) >= before && /paused|พัก/.test(subjectOf(m)));
      assert.ok(mail);
      assert.equal(mail.to, 'ph-reg3@example.org');
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg3']}`, proved(MAIN.id, { email: 'ph-reg3@example.org' })));
      await signIn('ph-reg3');
      assert.equal(await held('ph-reg3'), true, 'changing it back does not lift the pause');
    });

    await check('holds http: turning an account back on pauses it; turning it off alone does not', async () => {
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg4']}`, proved(MAIN.id, { active: false })));
      assert.ok(!(await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-reg4')));
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg4']}`, proved(MAIN.id, { active: true })));
      await signIn('ph-reg4');
      assert.equal(await held('ph-reg4'), true);
    });

    await check('holds http: repeated triggers only extend; the person\'s own password change is no trigger', async () => {
      const first = Date.parse((await me('ph-reg1')).hold.until);
      await sleep(1100);
      await resetByAdmin('ph-reg1');
      assert.ok(Date.parse((await me('ph-reg1')).hold.until) > first);
      const count = (await audit()).filter((e) => e.action === 'protected_hold' && e.name.startsWith('ph-reg5')).length;
      const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
      need(await request('ph-reg5', 'POST', '/api/me/password', { current: passwords.get('ph-reg5'), next }));
      passwords.set('ph-reg5', next);
      await signIn('ph-reg5');
      assert.equal(await held('ph-reg5'), false);
      assert.equal((await audit()).filter((e) => e.action === 'protected_hold' && e.name.startsWith('ph-reg5')).length, count);
    });

    await check('holds http: an admin email change then "forgot password" through the new address stays paused and extends', async () => {
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-pupil2']}`, proved(MAIN.id, { email: 'taken.over@example.org' })));
      await signIn('ph-pupil2');
      const first = Date.parse((await me('ph-pupil2')).hold.until);
      await sleep(1100);
      const before = smtp.mails.length;
      need(await request('anon', 'POST', '/api/auth/forgot', { identifier: 'taken.over@example.org' }));
      const link = await waitMail((m) => smtp.mails.indexOf(m) >= before && m.to === 'taken.over@example.org' && /reset#token=/.test(m.text));
      assert.ok(link, 'the reset link went to the new address');
      const token = link.text.match(/reset#token=([\w-]+)/)[1];
      need(await request('anon', 'POST', '/api/auth/reset', { token, password: 'Someone-else-chose-2569' }));
      passwords.set('ph-pupil2', 'Someone-else-chose-2569');
      await signIn('ph-pupil2');
      const view = await me('ph-pupil2');
      assert.ok(view.hold && Date.parse(view.hold.until) > first);
      assert.equal((await request('ph-pupil2', 'GET', '/api/records/me')).data.error, 'protected_hold');
    });

    await check('holds http: sending a set-password link again pauses the account', async () => {
      const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, { studentId: 'ph-invited', email: 'ph-invited@example.org', name: 'Invited', role: 'student', faculty: ENG, invite: true })), 201);
      assert.ok(!(await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-invited')), 'a new account is no trigger');
      need(await request(MAIN.id, 'POST', `/api/admin/users/${made.user.id}/invite`, proved(MAIN.id)));
      assert.ok((await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-invited') && e.name.includes('invited_again')));
    });

    await check('holds http: a university sign-in linked to an account from outside its own session pauses it; one in its own session does not', async () => {
      need(await request(MAIN.id, 'POST', '/api/admin/features', proved(MAIN.id, { changes: { sso: true } })));
      const settings = {
        site: { publicUrl: base },
        auth: { passkey: { enabled: false, rpId: '', origins: [] }, sso: { enabled: true, provider: 'other', tenantId: '', issuer: idp.issuer, clientId: idp.clientId, scopes: 'openid email profile', matchBy: 'email', studentIdClaim: 'student_id', allowedDomains: [] } },
        server: { allowedOrigins: [] },
      };
      need(await request(MAIN.id, 'POST', '/api/admin/settings', proved(MAIN.id, { settings, ssoClientSecret: idp.clientSecret })));
      const round = ssoRound;
      idp.state.user = { email: 'ph-pupil3@example.org', name: 'Pupil 3', student_id: 'ph-pupil3' };
      assert.equal(await round('stranger', false), '/home');
      assert.ok((await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-pupil3') && e.name.includes('sso_linked')));
      idp.state.user = { email: 'ph-reg6@example.org', name: 'Reg 6', student_id: 'ph-reg6' };
      await signIn('ph-reg6');
      await round('ph-reg6', true);
      assert.ok(!(await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-reg6')), 'own session: no account pause');
    });

    await check('holds http: a privileged account without a password is not joined to a university sign-in from outside; it is told the next step, and the supported path works', async () => {
      need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id: 'ph_flow', name: { en: 'Flow', th: 'Flow' }, permissions: ['requests.own', 'workflow.manage'] })), 201);
      const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, { studentId: 'ph-dean', email: 'ph-dean@example.org', name: 'Dean', role: 'staff', faculty: ENG, staffFaculties: [ENG], invite: true })), 201);
      ids['ph-dean'] = made.user.id;
      need(await request(MAIN.id, 'POST', `/api/admin/users/${made.user.id}/roles`, proved(MAIN.id, { orgUnitId: eng, roles: [['ph_flow', eng]].map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId })) })));
      idp.state.user = { email: 'ph-dean@example.org', name: 'Dean', student_id: 'ph-dean' };
      assert.equal(await ssoRound('dean-stranger', false), '/login?sso=privileged_account');
      const login = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'login.js'), 'utf8');
      assert.match(login, /'privileged_account'/, 'the sign-in page explains it');
      await resetByAdmin('ph-dean');
      const home = await ssoRound('ph-dean', true);
      assert.ok(home && !home.startsWith('/login'), home);
      assert.ok((await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-dean') && e.name.includes('password_reset')), 'the normal pause');
      assert.ok(!(await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-dean') && e.name.includes('sso_linked')), 'joined in its own session');
    });

    await check('holds http: changing the university sign-in tells every admin and pauses linked accounts; the same values again do nothing', async () => {
      const entries = (await audit()).filter((e) => e.action === 'protected_source_hold' && e.name.startsWith('sso'));
      assert.ok(entries.length >= 1, 'switching it on with holders around pauses');
      assert.equal(await held('ph-reg6'), true, 'linked during the 24 hours: paused too');
      const bell = need(await request(MAIN.id, 'GET', '/api/notifications'));
      assert.ok(bell.items.some((n) => n.kind === 'hold_source' && n.source === 'sso'));
      const settings = need(await request(MAIN.id, 'GET', '/api/admin/settings')).settings;
      need(await request(MAIN.id, 'POST', '/api/admin/settings', proved(MAIN.id, { settings })));
      assert.equal((await audit()).filter((e) => e.action.startsWith('protected_source') && e.name.startsWith('sso')).length, entries.length, 'same values: nothing new');
      need(await request(MAIN.id, 'POST', '/api/admin/settings', proved(MAIN.id, { settings: { ...settings, auth: { ...settings.auth, sso: { ...settings.auth.sso, allowedDomains: ['example.org'] } } } })));
      assert.equal((await audit()).filter((e) => e.action === 'protected_source_hold' && e.name.startsWith('sso')).length, entries.length + 1);
    });

    await check('holds http: switching the university sign-in off in Systems emails the admins and pauses nothing; on again pauses', async () => {
      const count = async (action) => (await audit()).filter((e) => e.action === action && e.name.startsWith('sso')).length;
      const held = await count('protected_source_hold');
      const before = smtp.mails.length;
      need(await request(MAIN.id, 'POST', '/api/admin/features', proved(MAIN.id, { changes: { sso: false } })));
      assert.ok((await audit()).some((e) => e.action === 'protected_source_changed' && e.name === 'sso: turnedOff'));
      assert.equal(await count('protected_source_hold'), held, 'switching off pauses nothing');
      const mail = await waitMail((m) => smtp.mails.indexOf(m) >= before && /turned off|ปิดแหล่ง/.test(subjectOf(m)));
      assert.ok(mail, 'the admins are emailed');
      need(await request(MAIN.id, 'POST', '/api/admin/features', proved(MAIN.id, { changes: { sso: true } })));
      assert.equal(await count('protected_source_hold'), held + 1, 'on again: paused');
    });

    await check('holds http: an admin removing the passkeys of an account pauses it', async () => {
      const state = need(await request(MAIN.id, 'GET', '/api/admin/features')).features.find((f) => f.key === 'passkey');
      if (!state || !state.on) need(await request(MAIN.id, 'POST', '/api/admin/features', proved(MAIN.id, { changes: { passkey: true } })));
      const settings = need(await request(MAIN.id, 'GET', '/api/admin/settings')).settings;
      need(await request(MAIN.id, 'POST', '/api/admin/settings', proved(MAIN.id, { settings: { ...settings, auth: { ...settings.auth, passkey: { enabled: true, rpId: 'localhost', origins: [] } } } })));
      assert.equal(await held('ph-reg7'), false);
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['ph-reg7']}`, proved(MAIN.id, { removePasskeys: true })));
      assert.equal((await request('ph-reg7', 'GET', '/api/me')).status, 401, 'signed out on every device');
      await signIn('ph-reg7');
      assert.equal(await held('ph-reg7'), true);
      assert.ok((await audit()).some((e) => e.action === 'protected_hold' && e.name.startsWith('ph-reg7') && e.name.includes('passkeys_removed')));
    });

    await check('holds http: a new site address tells the admins through the old mail settings and pauses everyone who can get a reset link', async () => {
      assert.equal(await held('ph-reg5'), false);
      const before = smtp.mails.length;
      const settings = need(await request(MAIN.id, 'GET', '/api/admin/settings')).settings;
      need(await request(MAIN.id, 'POST', '/api/admin/settings', proved(MAIN.id, { settings: { ...settings, site: { publicUrl: `http://localhost:${port}` } } })));
      assert.equal(await held('ph-reg5'), true);
      const mail = await waitMail((m) => smtp.mails.indexOf(m) >= before && /sign-in source|แหล่งเข้าสู่ระบบ/.test(subjectOf(m)));
      assert.ok(mail, 'told through the mail settings in use');
      assert.ok(!mail.text.includes('localhost:'), 'links use the old address');
      const smtpBefore = (await audit()).filter((e) => e.action.startsWith('protected_source') && e.name.startsWith('mail')).length;
      const refused = await request(MAIN.id, 'POST', '/api/admin/secrets', proved(MAIN.id, { name: 'SCX_SMTP_URL', value: `smtp://other:secret@127.0.0.1:${smtp.port}` }));
      assert.equal(refused.data.error, 'secret_from_server');
      assert.equal((await audit()).filter((e) => e.action.startsWith('protected_source') && e.name.startsWith('mail')).length, smtpBefore, 'a change that is refused pauses nothing');
    });

    await check('holds http: a pause survives a restart; no web route lifts it; the server script does, with the server stopped', async () => {
      await site.stop();
      await site.start();
      await signIn('ph-reg1');
      assert.equal(await held('ph-reg1'), true);
      const running = site.script(['lift', 'ph-reg1']);
      await site.stop();
      assert.notEqual(running.status, 0, 'refused while the server runs');
      const status = site.script(['status']);
      assert.equal(status.status, 0, status.stderr);
      assert.match(status.stdout, /ph-reg1/);
      const lifted = site.script(['lift-all']);
      assert.equal(lifted.status, 0, lifted.stderr + lifted.stdout);
      await site.start();
      await signIn('ph-reg1');
      assert.equal(await held('ph-reg1'), false);
      assert.ok(await canView('ph-reg1', 'ph-pupil3'));
    });

    await check('holds http: a case that went to others while its approver was paused goes back to them when the pause ends', async () => {
      await signIn('ph-pupil3');
      const change = need(await request('ph-pupil3', 'POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'chess' } })).change;
      assert.ok(change.caseId, JSON.stringify(change));
      const listed = async (who) => (await request(who, 'GET', `/api/workflow/cases/${change.caseId}`)).status;
      const first = await listed('ph-reg1');
      assert.equal(first, 200);
      await resetByAdmin('ph-reg1');
      for (const who of ['ph-reg2', 'ph-reg3', 'ph-reg4', 'ph-reg5', 'ph-reg6']) await signIn(who);
      assert.equal(await listed('ph-reg1'), 404, 'paused: not theirs while paused');
      await site.stop();
      const lifted = site.script(['lift', 'ph-reg1']);
      assert.equal(lifted.status, 0, lifted.stderr);
      await site.start();
      await signIn('ph-reg1');
      assert.equal(await listed('ph-reg1'), 200, 'back to them');
      const seen = need(await request('ph-reg1', 'GET', `/api/workflow/cases/${change.caseId}`)).case;
      assert.ok(seen.can && seen.can.decide !== false, JSON.stringify(seen.can));
    });
  } finally {
    await site.stop();
    site.remove();
    smtp.server.close();
    idp.close();
  }
}

async function protectedHoldChecks({ check, root }) {
  await unitChecks({ check });
  await switchChecks({ check });
  await noticeMailChecks({ check });
  await dirsyncCheck({ check, root });
  await httpChecks({ check, root });
}

module.exports = { protectedHoldChecks, pauseNoticeWaits };
