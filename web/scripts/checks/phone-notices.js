// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');

const APP = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 ScholaryxApp/1';
const PEOPLE = { student: ['64000001', 'scholaryx-demo'], staff: ['staff-001', 'scholaryx-staff'], teacher: ['teacher-001', 'scholaryx-teacher'], admin: ['admin', 'scholaryx-admin'] };

function phone(port) {
  const jar = new Map();
  const call = async (method, p, body, headers = {}) => {
    const r = await send(port, {
      method,
      path: p,
      body,
      timeout: 20000,
      headers: { 'User-Agent': APP, Origin: `http://127.0.0.1:${port}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers },
    });
    for (const line of [].concat(r.headers['set-cookie'] || [])) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return r;
  };
  const signIn = async (who, password = PEOPLE[who][1]) => {
    const r = await call('POST', '/api/auth/login', { identifier: PEOPLE[who][0], password });
    assert.equal(r.status, 200, r.text);
  };
  const turnOn = async () => {
    const r = await call('POST', '/api/me/device-notices', {});
    assert.equal(r.status, 201, r.text);
    return r.data;
  };
  return { jar, call, signIn, turnOn };
}

const readWith = (port, key, headers = {}) => send(port, { path: '/api/device-notices', headers: { 'User-Agent': APP, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers } });

async function serverChecks({ check, root }) {
  const port = await testPort();
  const server = await startServer({ root, port });
  const alive = async (key) => (await readWith(port, key)).status;
  try {
    const student = phone(port);
    const staff = phone(port);
    await student.signIn('student');
    await staff.signIn('staff');

    await check('phone notifications: the key of a phone reads new notices only, in words, and nothing else; the server keeps its hash only', async () => {
      const { key, known } = await staff.turnOn();
      assert.match(key, /^[A-Za-z0-9_-]{43}$/);
      assert.ok(Array.isArray(known));
      const items = (await student.call('GET', '/api/items?limit=100')).data.items.filter((i) => !i.fields && !(i.signing && (i.signing.advisor || i.signing.course))).map((i) => i.id);
      const open = new Set((await student.call('GET', '/api/requests')).data.requests.map((r) => r.item && r.item.id));
      let made = null;
      for (const itemId of items.filter((id) => !open.has(id))) {
        made = await student.call('POST', '/api/requests', { itemId, contact: { phone: '0812345678', email: 'student@example.edu' } });
        if (made.status < 300) break;
      }
      assert.ok(made && made.status < 300, made && made.text);
      const r = await readWith(port, key);
      assert.equal(r.status, 200, r.text);
      const fresh = r.data.items.filter((n) => !known.includes(n.id));
      assert.equal(fresh.length, 1, r.text);
      assert.deepEqual(Object.keys(fresh[0]).sort(), ['at', 'href', 'id', 'text']);
      assert.ok(fresh[0].text.length > 5 && !/[{}]|notice\./.test(fresh[0].text), fresh[0].text);
      assert.match(fresh[0].href, /^\/staff\?open=/);
      assert.equal((await readWith(port, key)).data.items.find((n) => n.id === fresh[0].id).id, fresh[0].id, 'the same notice keeps its id');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['set-cookie'], undefined, 'reading makes no sign-in');
      for (const p of ['/api/me', '/api/notifications', '/api/requests']) assert.equal((await send(port, { path: p, headers: { 'User-Agent': APP, Authorization: `Bearer ${key}` } })).status, 401, p);
      assert.ok(!fs.readFileSync(server.dirs.db, 'utf8').includes(key));
      assert.ok(!server.state.log.includes(key));
      await staff.call('POST', '/api/notifications/seen', {});
      assert.deepEqual((await readWith(port, key)).data.items, [], 'what was read in the system is not sent to the phone');
    });

    await check('phone notifications: reading does not count as use of the sign-in, so the sign-out after a while without use still works', async () => {
      const seen = async () => (await staff.call('GET', '/api/me/sessions', undefined, { 'X-Scholaryx-Background': '1' })).data.sessions.find((s) => s.current).lastSeen;
      const { key } = await staff.turnOn();
      const before = await seen();
      await new Promise((r) => { setTimeout(r, 30); });
      const cookie = [...staff.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      assert.equal((await readWith(port, key)).status, 200);
      assert.equal(await seen(), before);
      assert.ok(cookie.includes('scx_sid='));
    });

    await check('phone notifications: wrong, missing and foreign keys are refused, and a browser cannot make one', async () => {
      for (const bad of ['', 'x', crypto.randomBytes(32).toString('base64url')]) assert.equal(await alive(bad), 401, bad);
      const agent = { 'User-Agent': 'Mozilla/5.0 Chrome/140.0 Safari/537.36' };
      const web = phone(port);
      assert.equal((await web.call('POST', '/api/auth/login', { identifier: PEOPLE.student[0], password: PEOPLE.student[1] }, agent)).status, 200);
      const r = await web.call('POST', '/api/me/device-notices', {}, agent);
      assert.equal(r.status, 404);
      assert.equal((await student.call('POST', '/api/me/device-notices', {}, agent)).status, 401, 'nor one that took the session of the phone');
      assert.equal((await phone(port).call('POST', '/api/me/device-notices', {})).status, 401);
    });

    await check('phone notifications: signing out on the phone ends its key', async () => {
      const p = phone(port);
      await p.signIn('student');
      const { key } = await p.turnOn();
      assert.equal(await alive(key), 200);
      await p.call('POST', '/api/auth/logout', {});
      assert.equal(await alive(key), 401);
      assert.ok(!p.jar.has('scx_notices'));
    });

    await check('phone notifications: the same person signing in again keeps the key, another person on the phone ends it', async () => {
      const p = phone(port);
      await p.signIn('student');
      const { key } = await p.turnOn();
      p.jar.delete('scx_sid');
      await p.signIn('student');
      assert.equal(await alive(key), 200);
      const me = phone(port);
      await me.signIn('student');
      const current = (await p.call('GET', '/api/me/sessions')).data.sessions.find((s) => s.current);
      assert.equal((await me.call('POST', `/api/me/sessions/${current.id}/end`, {})).status, 403, 'ending one device asks who you are first');
      assert.equal(await alive(key), 200);
      assert.equal((await me.call('POST', `/api/me/sessions/${current.id}/end`, { password: PEOPLE.student[1] })).status, 200);
      assert.equal(await alive(key), 401, 'signing that phone out from another device ends the key after a new sign-in too');
      await p.signIn('student');
      const again = await p.turnOn();
      p.jar.delete('scx_sid');
      await p.signIn('teacher');
      assert.equal(await alive(again.key), 401);
    });

    await check('phone notifications: turning on twice leaves one key per phone, and the owner may stop a phone from anywhere, but not the phone of someone else', async () => {
      const p = phone(port);
      await p.signIn('student');
      const first = await p.turnOn();
      const second = await p.turnOn();
      assert.deepEqual([await alive(first.key), await alive(second.key)], [401, 200]);
      const { devices } = (await p.call('GET', '/api/me/device-notices')).data;
      const own = devices.find((d) => d.here);
      assert.match(own.device, /Android/);
      assert.deepEqual(Object.keys(own).sort(), ['createdAt', 'device', 'here', 'id', 'lastUsedAt']);
      const other = phone(port);
      await other.signIn('teacher');
      assert.equal((await other.call('POST', '/api/me/device-notices/stop', { id: own.id })).status, 404);
      assert.equal(await alive(second.key), 200);
      const web = phone(port);
      await web.signIn('student');
      assert.equal((await web.call('POST', '/api/me/device-notices/stop', { id: own.id })).status, 200);
      assert.equal(await alive(second.key), 401);
    });

    await check('phone notifications: a new password and "sign out on all other devices" end every key of the person', async () => {
      const a = phone(port);
      const b = phone(port);
      await a.signIn('teacher');
      await b.signIn('teacher');
      const one = await a.turnOn();
      const changed = await b.call('POST', '/api/me/password', { current: PEOPLE.teacher[1], next: 'a quite different phrase 71' });
      assert.equal(changed.status, 200, changed.text);
      assert.equal(await alive(one.key), 401);
      await a.signIn('teacher', 'a quite different phrase 71');
      const two = await a.turnOn();
      const ended = await b.call('POST', '/api/me/sessions/end-others', { password: 'a quite different phrase 71' });
      assert.equal(ended.status, 200, ended.text);
      assert.equal(await alive(two.key), 401);
    });

    await check('phone notifications: switching an account off ends its keys', async () => {
      const p = phone(port);
      await p.signIn('student');
      const { key } = await p.turnOn();
      const admin = phone(port);
      await admin.signIn('admin');
      const off = await admin.call('POST', '/api/admin/users/u-demo-student', { active: false, password: PEOPLE.admin[1] });
      assert.equal(off.status, 200, off.text);
      assert.equal(await alive(key), 401);
    });
  } finally {
    await server.stop();
  }
}

async function demoChecks({ check, root }) {
  await check('phone notifications: the shared accounts of a demo site cannot make a key', () => {
    const { createDemoGuard } = require(path.join(root, 'server', 'lib', 'demo-guard'));
    const guard = createDemoGuard({ access: { role: () => null, grantsAdmin: () => false, holdsAdminRights: () => false }, uploadBytes: 1, quotaBytes: 1 });
    for (const p of ['/api/me/device-notices', '/api/me/device-notices/stop']) assert.equal(guard.refuses({ id: 'u1' }, 'POST', p), true, p);
    assert.equal(guard.refuses({ id: 'u1' }, 'GET', '/api/me/device-notices'), false);
  });
}

async function wordChecks({ check, root }) {
  const { noticeWords } = require(path.join(root, 'server', 'lib', 'notice-words'));
  const { pathOf } = require(path.join(root, 'server', 'api', 'device-notices'));

  await check('phone notifications: every kind of notice that the bell words has words for the phone, in both languages', () => {
    const bell = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'notifications.js'), 'utf8');
    const kinds = [...bell.slice(bell.indexOf('function words(n)')).matchAll(/case '(\w+)':/g)].map((m) => m[1]);
    assert.ok(kinds.length > 12, String(kinds.length));
    for (const lang of ['th', 'en']) {
      for (const kind of kinds) {
        const text = noticeWords({
          kind, title: { th: 'เรื่องทดสอบ 2026-12-30', en: 'Test title 2026-12-30' }, who: 'Somebody', status: 'ready', decision: kind === 'signed' ? 'signed' : 'approved', reason: 'password', source: 'mail', until: '2026-12-30T05:00:00.000Z',
        }, { lang, timeZone: 'Asia/Bangkok' });
        assert.ok(text.length > 6 && !/[{}]|\b2026-12-30\b/.test(text), `${lang} ${kind}: ${text}`);
        if (!kind.startsWith('hold')) assert.match(text, lang === 'th' ? /30 ธันวาคม 2569/ : /30 December 2026/, `${lang} ${kind}`);
      }
      assert.equal(noticeWords({ kind: 'something_new', title: { th: 'ก', en: 'A' } }, { lang }), lang === 'th' ? 'ก' : 'A');
    }
    assert.equal(Array.from(noticeWords({ kind: 'x', title: 'ก'.repeat(900) }, { lang: 'th' })).length, 200);
  });

  await check('phone notifications: a notice can only open a page of the same system', () => {
    for (const bad of ['//other.example/x', '/\\other.example', 'https://other.example/', 'javascript:alert(1)', '', null, '/a b']) assert.equal(pathOf(bad), '/hub', String(bad));
    assert.equal(pathOf('/status?open=r1'), '/status?open=r1');
  });
}

async function adapterChecks({ check, root }) {
  const { createDb } = require(path.join(root, 'server', 'db'));
  const { loadConfig } = require(path.join(root, 'server', 'lib', 'config'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-notice-keys-'));
  const list = [['json', await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root })]];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) list.push(['postgres', await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root })]);
  try {
    for (const [name, db] of list) {
      await check(`phone notifications (${name}): keys are kept, moved, used, limited per person and removed as the contract says`, async () => {
        const tag = crypto.randomBytes(5).toString('hex');
        const user = `u-${tag}`;
        const make = (n, over = {}) => db.addNoticeKey({ id: `dn_${tag}_${n}`, userId: user, sessionId: `s${n}`, tokenHash: `${tag}${n}`, device: 'App', lang: 'th', createdAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), ...over }, { max: 3 });
        const first = await make(1);
        assert.deepEqual(first, { id: `dn_${tag}_1`, userId: user, sessionId: 's1', tokenHash: `${tag}1`, device: 'App', lang: 'th', createdAt: '2026-12-01T00:01:00.000Z', lastUsedAt: null });
        assert.deepEqual(await db.findNoticeKeyByHash(`${tag}1`), first);
        assert.deepEqual(await db.getNoticeKey(first.id), first);
        assert.equal(await db.findNoticeKeyByHash('none'), null);
        assert.equal(await db.getNoticeKey('none'), null);
        await assert.rejects(make(9, { tokenHash: `${tag}1` }), (e) => e.field === 'token');
        for (const n of [2, 3, 4]) await make(n);
        assert.deepEqual((await db.listNoticeKeys(user)).map((k) => k.sessionId), ['s4', 's3', 's2']);
        assert.equal(await db.moveNoticeKey({ id: `dn_${tag}_2`, userId: 'someone', sessionId: 'x' }), false);
        assert.equal(await db.moveNoticeKey({ id: `dn_${tag}_2`, userId: user, sessionId: 'new' }), true);
        assert.equal(await db.touchNoticeKey({ id: `dn_${tag}_2`, at: '2026-12-20T00:00:00.000Z' }), true);
        assert.equal(await db.touchNoticeKey({ id: `dn_${tag}_2`, at: '2026-12-20T00:09:00.000Z' }), false);
        assert.equal((await db.getNoticeKey(`dn_${tag}_2`)).lastUsedAt, '2026-12-20T00:00:00.000Z');
        await assert.rejects(db.deleteNoticeKeys({}), RangeError);
        await assert.rejects(db.deleteNoticeKeys({ sessionId: 's3' }), RangeError);
        assert.equal(await db.deleteNoticeKeys({ userId: user, unusedBefore: '2026-12-10T00:00:00.000Z' }), 2);
        assert.equal(await db.deleteNoticeKeys({ userId: user, sessionId: 'other' }), 0);
        assert.equal(await db.deleteNoticeKeys({ userId: user, sessionId: 'new' }), 1);
        assert.deepEqual(await db.listNoticeKeys(user), []);
      });
    }
  } finally {
    for (const [, db] of list) if (typeof db.close === 'function') await db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function switchChecks({ check, root }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-phone-switch-'));
  try {
    fs.mkdirSync(path.join(dir, 'core'));
    fs.mkdirSync(path.join(dir, 'pages'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'profile-notices.js'), path.join(dir, 'pages', 'profile-notices.js'));
    fs.writeFileSync(path.join(dir, 'core', 'api.js'), 'export const api = (...a) => globalThis.__phone.api(...a);\n');
    fs.writeFileSync(path.join(dir, 'core', 'app-shell.js'), "export const phoneNotices = () => (globalThis.__phone.plugin ? (m, o) => globalThis.__phone.ask(m, o) : null);\nexport const stopPhoneNotices = () => globalThis.__phone.ask('stop');\n");
    const { offerPhoneNotices } = await import(pathToFileURL(path.join(dir, 'pages', 'profile-notices.js')).href);
    const open = async ({ plugin = true, info = { on: false, allowed: false }, allowed = true, server = { available: true, devices: [] }, fail = '' } = {}) => {
      const log = [];
      const said = [];
      globalThis.__phone = {
        plugin,
        ask: async (m, o) => {
          log.push(o ? [m, o] : [m]);
          if (m === fail) throw new Error(m);
          return m === 'info' ? info : m === 'allow' ? { allowed } : {};
        },
        api: async (p, o) => {
          log.push([(o && o.method) || 'GET', p]);
          return p.endsWith('stop') ? { devices: [] } : o ? { key: 'K', known: ['a'] } : server;
        },
      };
      const attrs = {};
      let press = null;
      const button = { addEventListener: (_, fn) => { press = fn; }, getAttribute: (n) => attrs[n] ?? null, setAttribute: (n, v) => { attrs[n] = v; }, removeAttribute: (n) => { delete attrs[n]; } };
      const row = { hidden: true };
      const state = {};
      await offerPhoneNotices({ row, button, state, words: (k) => k, onText: (k) => said.push(k), onError: (e) => said.push(`error ${e.message}`) });
      return { log, said, row, state, attrs, press: () => press() };
    };

    await check('phone notifications: the switch shows only in an app that has them, and asks for permission only when it is pressed', async () => {
      assert.equal((await open({ plugin: false })).row.hidden, true);
      assert.equal((await open({ server: { available: false, devices: [] } })).row.hidden, true);
      const page = await open();
      assert.deepEqual([page.row.hidden, page.attrs['aria-checked'], page.state.textContent], [false, 'false', 'off']);
      assert.ok(!page.log.some(([m]) => m === 'allow'));
      await page.press();
      assert.deepEqual(page.log.slice(2), [['allow'], ['POST', '/me/device-notices'], ['start', { key: 'K', known: ['a'] }]]);
      assert.deepEqual([page.attrs['aria-checked'], page.state.textContent, page.said], ['true', 'on', ['turnedOn']]);
      await page.press();
      assert.deepEqual(page.log.slice(-2), [['stop'], ['POST', '/me/device-notices/stop']]);
      assert.equal(page.attrs['aria-checked'], 'false');
    });

    await check('phone notifications: no key is made when the phone says no, and none is left when the app cannot start', async () => {
      const no = await open({ allowed: false });
      await no.press();
      assert.ok(!no.log.some(([m]) => m === 'POST'));
      assert.deepEqual([no.said, no.attrs['aria-checked']], [['blocked'], 'false']);
      const broken = await open({ fail: 'start' });
      await broken.press();
      assert.deepEqual(broken.log.at(-1), ['POST', '/me/device-notices/stop']);
      assert.deepEqual([broken.said, broken.attrs['aria-checked']], [['error start'], 'false']);
      const ended = await open({ info: { on: true, allowed: true } });
      assert.ok(ended.log.some(([m]) => m === 'stop'), 'a phone whose key ended on the server stops asking');
      assert.equal(ended.attrs['aria-checked'], 'false');
    });

    await check('phone notifications: every sign-out button of the pages stops the phone first', () => {
      const js = path.join(root, 'public', 'js');
      const files = fs.readdirSync(js, { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
      let seen = 0;
      for (const f of files) {
        const code = fs.readFileSync(path.join(js, f), 'utf8');
        for (const m of code.matchAll(/api\('\/auth\/logout'/g)) {
          seen += 1;
          assert.match(code.slice(Math.max(0, m.index - 80), m.index), /await stopPhoneNotices\(\);\s+await $/, f);
        }
      }
      assert.ok(seen >= 3);
    });
  } finally {
    delete globalThis.__phone;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function phoneNoticeChecks({ check, root }) {
  await wordChecks({ check, root });
  await demoChecks({ check, root });
  await switchChecks({ check, root });
  await adapterChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { phoneNoticeChecks };
