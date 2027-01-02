// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hostWorld, setEnv, until, silent } = require('./site-host-fixes');

const DAY = 24 * 3600e3;
const NOON = Date.parse('2027-03-01T12:00:00+07:00');
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36';

async function trafficLogChecks({ check, root }) {
  const lib = path.join(root, 'server', 'lib');
  const { createTrafficLog, readTraffic, trafficDays, addressOf, worthKeeping, filesIn } = require(path.join(lib, 'traffic-log'));
  const { rememberPerson, personOf } = require(path.join(lib, 'request-person'));

  async function world(fn, { days = 90, log = silent } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-traffic-'));
    const w = { dir, folder: path.join(dir, 'traffic'), now: NOON };
    w.open = () => {
      const made = createTrafficLog({ dir, days, clock: () => w.now, log, flushMs: 60e3 });
      made.start();
      w.log = made;
      return made;
    };
    w.visit = ({ url = '/', method = 'GET', ip = '203.0.113.7', agent = CHROME, headers = {}, status = 200, who = null } = {}) => {
      const req = { url, method, headers: { 'user-agent': agent, ...headers } };
      const res = Object.assign(new EventEmitter(), { headersSent: status > 0, statusCode: status || 200 });
      if (who) rememberPerson(req, who);
      w.log.watch(req, res, ip);
      res.emit('close');
    };
    w.read = async (range) => {
      const lines = [];
      const result = await readTraffic(dir, { ...range, each: (e) => lines.push(e) });
      return { ...result, lines };
    };
    try {
      await fn(w);
    } finally {
      if (w.log) await w.log.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  await check('traffic record: nothing is kept unless the operator asks for it, and a number outside 90 to 730 days stops the start with the reason', () => {
    assert.equal(trafficDays({}), 0);
    assert.equal(trafficDays({ SCX_TRAFFIC_LOG_DAYS: ' ' }), 0);
    assert.equal(trafficDays({ SCX_TRAFFIC_LOG_DAYS: '90' }), 90);
    assert.equal(trafficDays({ SCX_TRAFFIC_LOG_DAYS: '730' }), 730);
    for (const bad of ['89', '731', '30', 'yes', '90 days', '-90', '9e1']) assert.throws(() => trafficDays({ SCX_TRAFFIC_LOG_DAYS: bad }), /SCX_TRAFFIC_LOG_DAYS must be a whole number of days from 90 to 730/, bad);
  });

  await check('traffic record: a line says who used what, when, from which address and device; one browser that tries several accounts keeps one visitor code, another address or browser gets another', async () => {
    await world(async (w) => {
      w.open();
      w.visit({ url: '/login' });
      w.visit({ url: '/api/auth/demo/student', method: 'POST', who: { id: '64000001', role: 'student', token: 'session-one' } });
      w.visit({ url: '/console', who: { id: 'admin', role: 'admin', token: 'session-two' } });
      w.visit({ url: '/home', ip: '198.51.100.9', agent: PHONE, who: { id: '64000001', role: 'student', token: 'session-three' } });
      w.log.flush();
      const { lines, files } = await w.read();
      assert.equal(files.length, 1);
      assert.equal(lines.length, 4);
      const [first, student, admin, phone] = lines;
      assert.deepEqual({ ...first, visitor: '' }, { at: new Date(NOON).toISOString(), ip: '203.0.113.7', visitor: '', device: 'Chrome · Windows', method: 'GET', address: '/login', status: 200 });
      assert.deepEqual([student.user, student.role, student.method, student.address], ['64000001', 'student', 'POST', '/api/auth/demo/student']);
      assert.deepEqual([admin.user, admin.role], ['admin', 'admin']);
      assert.ok(first.visitor.length === 10 && first.visitor === student.visitor && student.visitor === admin.visitor, 'one browser, one visitor');
      assert.notEqual(phone.visitor, first.visitor);
      assert.notEqual(student.session, phone.session, 'two sign-ins of one account can be told apart');
      const raw = fs.readFileSync(path.join(w.folder, files[0].file), 'utf8');
      for (const secret of ['session-one', 'session-two', 'Mozilla']) assert.ok(!raw.includes(secret), secret);
    });
  });

  await check('traffic record: the person is known from the sign-in itself and from the session of a later request', async () => {
    const { createAuth } = require(path.join(lib, 'auth'));
    const user = { id: 'u1', role: 'teacher', active: true };
    const sessions = { ttlSeconds: 60, create: async () => 'fresh-token', destroy: async () => {}, touch: async () => {}, get: async () => ({ userId: 'u1', lastSeen: Date.now() }) };
    const auth = createAuth({ db: { findUserById: async () => user }, sessions, secureCookies: false });
    const headers = new Map();
    const res = { getHeader: (k) => headers.get(k), setHeader: (k, v) => headers.set(k, v) };
    const signIn = { headers: {} };
    await auth.startSession(res, user, signIn);
    const later = { method: 'GET', headers: { cookie: [].concat(headers.get('Set-Cookie') || headers.get('set-cookie'))[0].split(';')[0] } };
    await auth.currentUser(later);
    assert.deepEqual([personOf(signIn).user, personOf(signIn).role], ['u1', 'teacher']);
    assert.deepEqual(personOf(later), personOf(signIn));
    assert.equal(personOf({ headers: {} }), null);
  });

  await check('traffic record: keys inside addresses and the values after "?" are never written, whatever route is added later', () => {
    assert.equal(addressOf('/reset?token=SECRET&lang=th'), '/reset?token&lang');
    assert.equal(addressOf('/api/calendar/feed/SECRET.ics'), '/api/calendar/feed/…');
    assert.equal(addressOf('/API/Calendar/feed/SECRET.ics?x=1'), '/API/Calendar/feed/…?x');
    assert.equal(addressOf('/api/verify/ABCD-SECRET'), '/api/verify/…');
    const routes = new Set();
    for (const name of fs.readdirSync(path.join(root, 'server', 'api'))) {
      for (const [, route] of fs.readFileSync(path.join(root, 'server', 'api', name), 'utf8').matchAll(/'(\/api\/[^']*:[^']*)'/g)) routes.add(route);
    }
    assert.ok(routes.size > 100, `${routes.size} routes were read`);
    const holds = (route) => /:(?:\w*token|\w*secret)\b/i.test(route) || /\/verify\/:/.test(route);
    const secret = [...routes].filter(holds);
    assert.ok(secret.length >= 2, secret.join(', '));
    for (const route of secret) {
      const asked = route.replace(/:(?:\w*token|\w*secret|code)\b/gi, 'S3CRET').replace(/:\w+/g, 'x');
      assert.ok(!addressOf(asked).includes('S3CRET'), `${route} would write its key: add it to SECRET_PARTS in server/lib/traffic-log.js`);
    }
  });

  await check('traffic record: a key stays hidden however its address is written, also in the list of refused requests, and a name cannot bring hidden characters into the record', () => {
    for (const asked of ['/api/./calendar/feed/SECRET', '//api/calendar/feed/SECRET', '/api//verify/SECRET', '/api/x/%2e%2e/verify/SECRET', '/api\\verify\\SECRET']) {
      assert.ok(!addressOf(asked).includes('SECRET'), asked);
      const written = [];
      const denials = require(path.join(lib, 'denial-log')).createDenialLog({ audit: (e) => written.push(e.name), timer: false });
      denials.record({ ip: '203.0.113.7', method: 'POST', path: asked, code: 'forbidden' });
      assert.equal(written.length, 1);
      assert.ok(!written[0].includes('SECRET'), written[0]);
    }
    assert.equal(addressOf('/a/./b'), '/a/./b', 'other addresses are written as they were asked for');
    assert.equal(addressOf('/x?%E2%80%A8a&%C2%9Bb&%E2%80%AEc'), '/x?\\u2028a&\\u009bb&\\u202ec');
  });

  await check('traffic record: calling a request a background one hides only what a page asks for by itself', () => {
    const asks = (url) => worthKeeping({ method: 'GET', url, headers: { 'x-scholaryx-background': '1' } }, 200);
    for (const url of ['/api/me', '/api/notifications', '/api/workflow/summary']) assert.equal(asks(url), false, url);
    for (const url of ['/api/access-log.csv', '/api/docgen/documents?subjectUserId=u1', '/api/me/sign-ins', '/home']) assert.equal(asks(url), true, url);
  });

  await check('traffic record: files of a page, the page refreshing itself and health calls are left out, also when the browser gave up on them; refused, failed and sent requests and pages that were left early are kept', async () => {
    await world(async (w) => {
      w.open();
      for (const url of ['/js/core/app.js', '/css/app.css?v=1', '/assets/logo.svg', '/i18n/page/home', '/api/health/live']) {
        w.visit({ url });
        w.visit({ url, status: 0 });
      }
      w.visit({ url: '/api/me/notifications', headers: { 'x-scholaryx-background': '1' } });
      const kept = [{ url: '/home' }, { url: '/home', status: 0 }, { url: '/api/documents' }, { url: '/wp-login.php', status: 404 }, { url: '/js/none.js', status: 404 }, { url: '/api/health/live', status: 503 }, { url: '/api/requests', method: 'POST', status: 201 }];
      kept.forEach((v) => w.visit(v));
      w.log.flush();
      assert.deepEqual((await w.read()).lines.map((e) => `${e.method} ${e.address} ${e.status}`), kept.map((v) => `${v.method || 'GET'} ${v.url} ${v.status ?? 200}`));
    });
  });

  await check('traffic record: a line that was changed, removed or added, and a part that is gone, are found; a server that stopped suddenly is not called a change', async () => {
    await world(async (w) => {
      w.open();
      for (let i = 0; i < 5; i += 1) w.visit({ url: `/page-${i}` });
      w.log.flush();
      const file = path.join(w.folder, filesIn(w.dir)[0].name);
      const good = fs.readFileSync(file, 'utf8');
      const lines = good.trimEnd().split('\n');
      const brokenAt = async (text) => {
        fs.writeFileSync(file, text);
        return (await w.read()).files[0].brokenAt;
      };
      assert.equal(await brokenAt(good), null);
      assert.equal(await brokenAt(good.replace('/page-2', '/page-9')), 4, 'changed');
      assert.equal(await brokenAt(`${lines.filter((l, i) => i !== 3).join('\n')}\n`), 4, 'removed');
      assert.equal(await brokenAt(`${[...lines.slice(0, 3), lines[2], ...lines.slice(3)].join('\n')}\n`), 4, 'added');
      assert.equal(await brokenAt(good), null, 'put back');
      for (let i = 0; i < 2; i += 1) {
        w.now += 60e3;
        w.open();
        w.visit({ url: '/again' });
        w.log.flush();
      }
      const [one, two, three] = filesIn(w.dir).map((f) => f.name);
      assert.ok(one && two && three, 'each start writes a part of its own');
      const all = await w.read();
      assert.ok(all.files.every((f) => f.brokenAt === null && !f.missing.length && !f.ended));
      const started = path.basename(file);
      fs.unlinkSync(file);
      assert.ok((await w.read()).files.some((f) => f.missing.includes(started)), 'the part that was removed is named');
    });
  });

  await check('traffic record: every day has its own part, packed when it is over; each is kept for the full number of days, then removed, and nothing else in the folder is touched', async () => {
    await world(async (w) => {
      w.open();
      fs.writeFileSync(path.join(w.folder, 'note-of-the-operator.txt'), 'keep');
      w.visit({ url: '/day-0' });
      for (const [after, seen] of [[1, '/day-1'], [90, '/day-90'], [91, '/day-91']]) {
        w.now = NOON + after * DAY;
        w.visit({ url: seen });
        w.log.flush();
        await w.log.settled();
        const { lines, files } = await w.read();
        assert.equal(lines.some((e) => e.address === '/day-0'), after <= 90, `day 0 after ${after} days`);
        assert.deepEqual(files.map((f) => f.file.endsWith('.gz')), files.map((f, i) => i < files.length - 1), 'only the part of today is not packed');
        assert.ok(files.every((f) => f.brokenAt === null && !f.missing.length));
      }
      assert.equal(fs.readFileSync(path.join(w.folder, 'note-of-the-operator.txt'), 'utf8'), 'keep');
      assert.deepEqual((await w.read({ from: '2027-05-30', to: '2027-05-30' })).lines.map((e) => e.address), ['/day-90']);
    });
  });

  await check('traffic record: a folder that cannot be written never stops a visit, is reported once, and nothing is lost when it works again', async () => {
    const said = [];
    await world(async (w) => {
      const blocked = path.join(w.dir, 'traffic');
      fs.writeFileSync(blocked, 'in the way');
      w.open();
      for (let i = 0; i < 3; i += 1) {
        w.visit({ url: `/page-${i}` });
        w.log.flush();
      }
      assert.equal(w.log.state().failing, true);
      assert.equal(said.length, 1, said.join('\n'));
      assert.match(said[0], /record of visits is not complete/);
      fs.unlinkSync(blocked);
      w.visit({ url: '/page-3' });
      w.log.flush();
      assert.equal(w.log.state().failing, false);
      const { lines, files } = await w.read();
      assert.deepEqual(lines.map((e) => e.address), ['/page-0', '/page-1', '/page-2', '/page-3']);
      assert.equal(files[0].brokenAt, null);
    }, { log: { ...silent, error: (t) => said.push(t) } });
  });

  await check('traffic record: the nightly reset and a restart of a demo leave it whole, and requests answered while the demo is closed are in it too', async () => {
    await hostWorld(root, { mode: 'demo', lock: 'demo' }, async (w) => {
      const restore = setEnv({ SCX_TRAFFIC_LOG_DAYS: '90', SCX_DEMO_RESET_ON_START: '1' });
      try {
        const ask = async (url) => {
          const req = { url, method: 'GET', headers: { 'user-agent': CHROME }, socket: { remoteAddress: '203.0.113.7' } };
          const res = Object.assign(new EventEmitter(), { headersSent: false, statusCode: 200, setHeader() {}, writeHead(code) { res.statusCode = code; res.headersSent = true; }, end() { res.emit('close'); } });
          await w.host.handle(req, res);
          return res.statusCode;
        };
        await w.start();
        await until('the demo', () => w.up('demo'));
        assert.equal(await ask('/before'), 200);
        assert.equal(await w.host.resetNow('nightly'), true);
        assert.equal(await ask('/after-the-reset'), 200);
        await w.host.close();
        w.fail.demo = true;
        await w.start();
        assert.equal(await ask('/while-closed'), 503);
        w.host.flush();
        const lines = [];
        const { files } = await readTraffic(w.real.privateDir, { each: (e) => lines.push([e.address, e.ip, e.status]) });
        assert.deepEqual(lines.sort(), [['/after-the-reset', '203.0.113.7', 200], ['/before', '203.0.113.7', 200], ['/while-closed', '203.0.113.7', 503]]);
        assert.ok(files.every((f) => f.brokenAt === null && !f.missing.length));
        assert.ok(!fs.existsSync(path.join(w.demo.privateDir, 'traffic')), 'not inside the part that is reset');
      } finally {
        restore();
      }
    });
  });

  await check('traffic record: the standard privacy notice tells about it, with the number of days, in both languages and both modes, only while it is on', () => {
    const legal = require(path.join(lib, 'legal'));
    const textIn = (mode, days, lang) => {
      const restore = setEnv({ SCX_TRAFFIC_LOG_DAYS: days });
      try {
        return legal.standardText('privacy', mode).blocks.map((b) => b.text[lang]).join('\n');
      } finally {
        restore();
      }
    };
    for (const mode of ['demo', 'real']) {
      for (const [lang, name, kept] of [['en', 'Record of visits (computer traffic data)', 'Record of visits: for 120 days'], ['th', 'บันทึกการเข้าใช้ (ข้อมูลจราจรทางคอมพิวเตอร์)', 'บันทึกการเข้าใช้: เก็บไว้ 120 วัน']]) {
        const on = textIn(mode, '120', lang);
        const off = textIn(mode, '', lang);
        assert.ok(on.includes(name) && on.includes(kept), `${mode} ${lang}`);
        assert.ok(!off.includes(name) && on.startsWith(off.slice(0, 400)), `${mode} ${lang} while it is off`);
        assert.equal(on.split('\n').length, off.split('\n').length + 3, `${mode} ${lang}: one item each in what is collected, why, and how long`);
      }
    }
  });

  await check('traffic record: System health warns while the record cannot be written, and only then', async () => {
    const { createHealth } = require(path.join(lib, 'health'));
    const warns = async (traffic) => {
      const health = createHealth({ db: {}, settings: { get: () => ({}) }, access: {}, env: {}, log: silent, jobs: () => ({ status: () => [] }), host: () => ({ traffic: () => traffic }) });
      return (await health.check()).probes.find((p) => p.key === 'security').detail.includes('traffic_not_written');
    };
    assert.equal(await warns({ days: 90, failing: true, lastAt: null }), true);
    assert.equal(await warns({ days: 90, failing: false, lastAt: null }), false);
    assert.equal(await warns(null), false, 'no record is kept');
    for (const lang of ['en', 'th']) assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['health.detail.traffic_not_written'], lang);
  });

  await check('traffic record: the command on the server lists visitors with every account they used, saves a file for Excel, and says when the record was changed', async () => {
    await world(async (w) => {
      w.open();
      w.visit({ url: '/home', who: { id: '64000001', role: 'student', token: 'a' } });
      w.visit({ url: '/console', who: { id: 'admin', role: 'admin', token: 'b' } });
      w.visit({ url: '/login', ip: '198.51.100.9', agent: PHONE });
      await w.log.close();
      const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'traffic-log.js'), ...args], { encoding: 'utf8', env: { ...process.env, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: w.dir, SCX_TRAFFIC_LOG_DAYS: '90' } });
      const range = ['--from', '2027-03-01', '--to', '2027-03-01'];
      const people = run('people', ...range);
      assert.equal(people.status, 0, people.stderr);
      const both = people.stdout.split('\n').find((l) => l.includes('203.0.113.7'));
      assert.ok(/64000001 student \(1\)/.test(both) && /admin admin \(1\)/.test(both), people.stdout);
      assert.match(people.stdout, /2 lines\./);
      const file = path.join(w.dir, 'for-officials.csv');
      const saved = run('list', ...range, '--account', 'admin', '--out', file);
      assert.equal(saved.status, 0, saved.stderr);
      const csv = fs.readFileSync(file, 'utf8');
      assert.equal(csv.trimEnd().split('\r\n').length, 2);
      assert.ok(csv.startsWith('﻿"Time (Thailand)"') && csv.includes('"2027-03-01 12:00:00"') && csv.includes('"/console"') && !csv.includes('64000001'), csv);
      assert.match(run('status').stdout, /Every line is as it was written\./);
      const part = path.join(w.folder, filesIn(w.dir)[0].name);
      const zlib = require('node:zlib');
      fs.writeFileSync(part, zlib.gzipSync(zlib.gunzipSync(fs.readFileSync(part)).toString('utf8').replace('/console', '/home')));
      const changed = run('status');
      assert.equal(changed.status, 1);
      assert.match(changed.stdout, /PROBLEM .*changed or damaged from line 3 on/);
      assert.equal(run('list', '--from', 'yesterday').status, 1);
    });
  });
}

module.exports = { trafficLogChecks };
