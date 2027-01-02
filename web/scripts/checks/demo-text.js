// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startServer } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { PDF, makeWebp } = require('../lib/test-files');

const TYPED = new Set(['answer', 'building', 'city', 'comment', 'description', 'header', 'interests', 'label', 'message', 'name', 'note', 'organiser', 'other.interests', 'place', 'purpose', 'reason',
  'reference', 'role', 'room', 'sponsor', 'statement', 'subject', 'text', 'title', 'topic', 'body', 'contact', 'code', 'email', 'phone', 'mobile', 'link']);
const RUDE = 'ฝากเบอร์แฟนเก่า โทรไปด่ามันหน่อย 0899999999 rude-words.example/x';
const fixture = new Proxy({}, { get: (_, key) => (String(key).endsWith('Answers') ? {} : 'fx_00000000-0000-0000-0000-000000000000') });

function guardFor(options = {}) {
  const { createDemoGuard } = require('../../server/lib/demo-guard');
  const access = { role: () => true, grantsAdmin: (id) => id === 'admin', holdsAdminRights: (u) => Boolean(u) && u.role === 'admin' };
  return createDemoGuard({ access, protectedIds: [], uploadBytes: 10 ** 7, quotaBytes: 10 ** 12, ...options });
}

function leaves(value, key = '', out = []) {
  if (typeof value === 'string') out.push([key, value]);
  else if (Array.isArray(value)) value.forEach((v) => leaves(v, key, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) leaves(v, k === 'th' || k === 'en' ? key : k, out);
  return out;
}

async function unitChecks({ check }) {
  const { sampleBody, sampleUpload, sampleText, EMAIL, LINK } = require('../../server/lib/demo-text');
  const { ROUTES } = require('./fuzz-routes');

  await check('demo text: in every write route a demo leaves open, what a person types is replaced and every choice, id, date and number arrives as sent', async () => {
    const g = guardFor();
    let routes = 0;
    const wrong = [];
    for (const r of ROUTES) {
      const url = r.p.replace(/:[a-zA-Z]+/g, 'x');
      if (r.m === 'GET' || r.upload || g.isLockedRoute(r.m, url) || /^\/api\/(auth|site-mode)(\/|$)/.test(url)) continue;
      routes += 1;
      const sent = typeof r.body === 'function' ? r.body(fixture) : r.body;
      const before = leaves(sent);
      const after = leaves(sampleBody(url, sent).body);
      assert.equal(after.length, before.length, url);
      before.forEach(([key, value], i) => {
        if (after[i][1] !== value && !TYPED.has(key)) wrong.push(`${r.m} ${r.p} ${key}: "${value}" → "${after[i][1]}"`);
      });
    }
    assert.ok(routes > 200, `open write routes: ${routes}`);
    assert.deepEqual(wrong, [], 'a new field needs a place in server/lib/demo-text.js');
  });

  await check('demo text: free text in any field, known or not, in either language, in lists and nested parts, never comes through', async () => {
    const sent = {
      note: RUDE, brandNewField: RUDE, title: { th: RUDE, en: 'call me names' }, list: [RUDE, { deep: { er: RUDE } }], status: RUDE, kind: 'two words', courseCode: 'ก',
      answers: { q1: RUDE, q2: '2', q3: '2027-01-05' }, email: 'real.person@mail.example', phone: '0899999999', link: 'https://rude.example/x', code: 'RUDE WORD',
      contact: { phone: '+66 89 999 9999', email: 'someone@other.example' }, values: { mobile: '0899999999', 'father.name': { th: RUDE }, religion: 'buddhist', 'current.road': RUDE },
    };
    const { body, changed } = sampleBody('/api/anything', sent);
    const text = JSON.stringify(body);
    assert.equal(changed, true);
    for (const bad of ['แฟนเก่า', 'rude', 'RUDE', 'names', '99999', 'mail.example', 'other.example', 'real.person', 'two words']) assert.ok(!text.includes(bad), `${bad} in ${text}`);
    assert.equal(body.email, EMAIL);
    assert.equal(body.link, LINK);
    assert.match(body.phone, /^08[0]+$/);
    assert.match(body.code, /^S\d{5}$/);
    assert.match(sampleBody('/api/academics/terms', { code: 'zrude' }).body.code, /^s\d{5}$/);
    assert.equal(sampleBody('/api/academics/curricula/x', { code: 'CS-BSC-2565' }).body.code, 'CS-BSC-2565');
    assert.deepEqual([body.answers.q2, body.answers.q3, body.values.religion], ['2', '2027-01-05', 'buddhist']);
    assert.match(body.title.th, /ตัวอย่าง/);
    assert.match(body.title.en, /^Sample/);
    const choices = { committee: [{ userId: 'u-demo-teacher-eng2', role: 'chair' }], mark: 'present', photoIds: ['ip_0'], currency: 'THB', signUp: 'open' };
    assert.deepEqual(sampleBody('/api/x', choices).body, choices, 'choices the server itself names');
    for (const word of ['idiot', 'fuckyou', 'zebra42', 'Somchai']) assert.equal(sampleBody('/api/x', { brandNewField: word }).changed, true, word);
    assert.equal(sampleBody('/api/x', { note: '  ', done: true, n: 5, none: null }).changed, false, 'nothing typed, nothing to replace');
    assert.ok(sampleText('x'.repeat(200)).length <= 60 && sampleText('ab').length <= 8);
  });

  await check('demo text: passwords, sign-in and form tokens pass untouched, and a passkey keeps everything but its label', async () => {
    const login = { identifier: 'a b', password: 'my pass word' };
    assert.deepEqual(sampleBody('/api/auth/login', login).body, login);
    assert.equal(sampleBody('/api/fees/office/payments', { password: 'my pass word ก' }).body.password, 'my pass word ก');
    const key = { id: 'Ab+/=', clientDataJSON: 'eyJ0', attestationObject: 'o2Nm', transports: ['internal'], label: RUDE };
    assert.deepEqual(sampleBody('/api/passkeys/register/verify', key).body, { ...key, label: sampleText(RUDE) });
    const form = { _t: 'v1.token', category: 'เรื่อง ทั่วไป', body: RUDE };
    assert.deepEqual(sampleBody('/edu/contact', form).body, { ...form, body: sampleText(RUDE) });
  });

  await check('demo files: a file that is sent is checked as always, then a sample of the same kind is kept in its place', async () => {
    const photo = await makeWebp(64, 48);
    const kept = await sampleUpload('issuePhoto', photo);
    assert.equal(kept.name, 'sample.webp');
    assert.notDeepEqual(kept.body, photo);
    const { inspect } = require('../../server/lib/uploads');
    for (const [purpose, ext] of [['student', 'pdf'], ['student', 'webp'], ['issued', 'pdf'], ['thesisFile', 'pdf'], ['submission', 'docx'], ['submission', 'webp'], ['issuePhoto', 'webp']]) {
      const file = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'demo-upload', `sample.${ext}`));
      assert.equal(inspect(file, purpose).ext, ext, `${purpose} ${ext}`);
    }
    await assert.rejects(sampleUpload('issuePhoto', Buffer.from('<script>')), (e) => e.status === 415);
  });

  await check('demo writes: one address and the whole demo may add only so much; reading and signing in are not counted', async () => {
    const g = guardFor({ writes: { perAddress: 3, windowMinutes: 10, total: 5 } });
    const take = (address, method = 'POST', p = '/api/requests') => {
      try {
        g.takeWrite(method, p, address);
        return 'ok';
      } catch (e) {
        return `${e.status} ${e.code}`;
      }
    };
    for (let i = 0; i < 20; i++) assert.deepEqual([take('198.18.60.1', 'GET'), take('198.18.60.1', 'POST', '/api/auth/login')], ['ok', 'ok']);
    assert.deepEqual([1, 2, 3, 4].map(() => take('198.18.60.1')), ['ok', 'ok', 'ok', '429 too_many_requests']);
    assert.deepEqual([1, 2, 3].map(() => take('198.18.60.2')), ['ok', 'ok', '429 demo_writes_full']);
    const { WRITES } = require('../../server/lib/demo-guard');
    assert.deepEqual(WRITES, { perAddress: 600, windowMinutes: 10, total: 5000 });
  });
}

async function serverChecks({ check, root }) {
  const port = await testPort(process.env.SCX_DEMOTEXT_PORT, 'SCX_DEMOTEXT_PORT');
  const server = await startServer({ root, port, env: { SCX_SITE_MODE_LOCK: 'demo', SCX_TRUST_PROXY: 'true', SCX_JOBS: '0' } });
  const base = `http://127.0.0.1:${port}`;
  const visitor = async (who, address) => {
    const jar = new Map();
    const call = async (method, url, { body, raw = null, name = '' } = {}) => {
      const res = await fetch(base + url, {
        method,
        redirect: 'manual',
        headers: {
          Origin: base, 'X-Forwarded-For': address, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          ...(raw ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name) } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: raw || (body !== undefined ? JSON.stringify(body) : undefined),
      });
      for (const line of res.headers.getSetCookie()) {
        const pair = line.split(';')[0];
        const at = pair.indexOf('=');
        jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      const json = (res.headers.get('content-type') || '').includes('json');
      return { status: res.status, bytes, text: bytes.toString('utf8'), data: json ? JSON.parse(bytes.toString('utf8')) : null, sample: res.headers.get('x-demo-sample') };
    };
    const first = await call('POST', `/api/auth/demo/${who}`, { body: {} });
    assert.equal(first.status, 200, first.text);
    if (first.data.demoPass) assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {} })).status, 200);
    return call;
  };
  try {
    const student = await visitor('student', '198.18.61.1');
    const staff = await visitor('staff', '198.18.61.2');

    await check('demo text: a student sends a message and a file on the demo; it goes through, and staff see the sample text and the sample file instead', async () => {
      const mine = (await student('GET', '/api/requests')).data.requests;
      const open = mine.find((r) => r.status === 'processing' || r.status === 'submitted');
      assert.ok(open, 'an open sample request');
      const sent = await student('POST', `/api/requests/${open.id}/messages`, { body: { text: RUDE } });
      assert.ok(sent.status < 300, sent.text);
      assert.equal(sent.sample, '1');
      const file = await student('POST', `/api/requests/${open.id}/files`, { raw: PDF.ok, name: 'แฟนเก่า.pdf' });
      assert.ok(file.status < 300, file.text);
      assert.equal(file.sample, '1');
      const seen = await staff('GET', `/api/staff/requests/${open.id}`);
      assert.equal(seen.status, 200, seen.text);
      assert.ok(!seen.text.includes('แฟนเก่า') && !seen.text.includes('0899999999'), 'nothing that was typed');
      assert.ok(seen.text.includes('ข้อความตัวอย่าง') && seen.text.includes('sample.pdf'), seen.text.slice(0, 600));
      const stored = fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'demo-upload', 'sample.pdf'));
      const id = JSON.stringify(seen.data).match(/"id":"([^"]+)"[^{}]*"name":"sample\.pdf"/);
      const got = id ? await staff('GET', `/api/files/${id[1]}`) : null;
      if (got && got.status === 200) assert.equal(crypto.createHash('sha256').update(got.bytes).digest('hex'), crypto.createHash('sha256').update(stored).digest('hex'));
    });

    await check('demo menu: the sample admin is not led to an empty dashboard page, whose settings a demo keeps locked, and a two-digit count in the menu stays on one line', async () => {
      const admin = await visitor('admin', '198.18.61.3');
      const me = (await admin('GET', '/api/me')).data;
      assert.deepEqual(me.dashboard, { view: false, settings: false });
      const { menuFor } = await import(pathToFileURL(path.join(root, 'public', 'js', 'core', 'menus.js')).href);
      assert.ok(!menuFor(me).items.some((x) => x.id === 'dashboard'));
      const css = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'shell.css'), 'utf8');
      assert.match(css, /\.app-nav__link \.app-nav__count, \.menu-sheet__link \.app-nav__count \{[^}]*flex: none;[^}]*white-space: nowrap;/);
    });

    await check('demo exports: staff may download current data and empty templates, while importing a file stays locked and accounts are never exported', async () => {
      const types = await staff('GET', '/api/imports/types');
      assert.equal(types.status, 200, types.text);
      assert.ok(types.data.types.length > 0 && types.data.types.every((x) => x.exportOnly === true), 'only for downloading');
      assert.ok(!types.data.types.some((x) => x.key === 'accounts'));
      for (const type of types.data.types) {
        const template = await staff('GET', `/api/imports/${type.key}/template?format=csv`);
        assert.equal(template.status, 200, `${type.key} template ${template.text.slice(0, 200)}`);
      }
      const preview = await staff('POST', `/api/imports/${types.data.types[0].key}/preview`, { raw: Buffer.from('a,b\n1,2\n'), name: 'x.csv' });
      assert.deepEqual([preview.status, preview.data.error], [403, 'demo_locked']);
      assert.equal((await staff('GET', '/api/imports/accounts/export')).data.error, 'demo_locked');
    });
  } finally {
    await server.stop();
  }
}

async function pageChecks({ check, root }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-offer-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
  fs.writeFileSync(path.join(dir, 'api.js'), [
    'export const calls = [];',
    "export async function api(url, options) { calls.push([url, options.background === true]); return url.endsWith('options') ? { publicKey: { challenge: 'AAAA' } } : { home: '/home' }; }",
  ].join('\n'));
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'passkey.js'), path.join(dir, 'passkey.js'));
  const saved = ['window', 'navigator', 'PublicKeyCredential'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const asked = [];
  const credential = { id: 'AAAA', response: { clientDataJSON: new Uint8Array(1), authenticatorData: new Uint8Array(1), signature: new Uint8Array(1), userHandle: null } };
  let conditional = true;
  const Cred = function PublicKeyCredential() {};
  Cred.isConditionalMediationAvailable = async () => conditional;
  const get = (options) => new Promise((resolve, reject) => {
    asked.push({ options, resolve });
    if (options.signal) options.signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })));
  });
  const until = async (fn) => {
    for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(fn());
  };
  set('PublicKeyCredential', Cred);
  set('window', { PublicKeyCredential: Cred });
  set('navigator', { credentials: { get }, userAgent: 'iPhone' });
  try {
    const m = await import(pathToFileURL(path.join(dir, 'passkey.js')).href);
    const { calls } = await import(pathToFileURL(path.join(dir, 'api.js')).href);

    await check('passkey offer: the sign-in page asks the device to offer a saved passkey above the keyboard, renews the request before it runs out, and signs in with the one that is picked', async () => {
      let done = 0;
      const over = m.offerPasskey({ onDone: () => { done += 1; }, onError: (e) => { throw e; }, keepMs: 30 });
      await until(() => asked.length >= 2);
      assert.ok(asked.every((a) => a.options.mediation === 'conditional'));
      assert.ok(calls.every(([, background]) => background), 'waiting does not count as use of the session');
      asked.at(-1).resolve(credential);
      await over;
      assert.equal(done, 1);
      assert.equal(calls.at(-1)[0], '/auth/passkey/verify');
    });

    await check('passkey offer: pressing the button ends the waiting offer first, and a device that cannot offer is left alone', async () => {
      asked.length = 0;
      const over = m.offerPasskey({ onDone: () => assert.fail('not picked'), onError: (e) => { throw e; } });
      await until(() => asked.length === 1);
      const pressed = m.signInWithPasskey();
      await until(() => asked.length === 2);
      assert.equal(asked[0].options.signal.aborted, true);
      assert.equal(asked[1].options.mediation, undefined);
      asked[1].resolve(credential);
      await pressed;
      await over;
      conditional = false;
      assert.equal(await m.offerPasskey({ onDone() {}, onError() {} }), false);
      assert.equal(asked.length, 2);
      assert.match(fs.readFileSync(path.join(root, 'views', 'login.html'), 'utf8'), /id="identifier"[^>]*autocomplete="username webauthn"/);
    });
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function noticeChecks({ check, root }) {
  await check('demo notices: the privacy notice and the terms say in both languages that text and files are kept as samples and what others can still see, and no longer that others see whatever is typed', async () => {
    const legal = path.join(root, 'server', 'lib', 'legal');
    const docs = [require(path.join(legal, 'privacy.js')).privacyNotice('demo'), require(path.join(legal, 'terms.js')).termsOfUse('demo')];
    for (const doc of docs) {
      const en = JSON.stringify(doc.blocks);
      assert.match(en, /replaced with sample content before/);
      assert.match(en, /choices, dates and short numbers that you enter/);
      assert.match(en, /แทนด้วยเนื้อหาตัวอย่างก่อนบันทึก/);
      assert.match(en, /ตัวเลือก วันที่ และตัวเลขสั้นๆ ที่ท่านกรอก/);
      assert.doesNotMatch(en, /anything entered while signed in can be seen|can see what you enter while signed in/);
      assert.doesNotMatch(en, /สิ่งที่กรอกขณะเข้าสู่ระบบอาจถูกเห็นได้|จะเห็นสิ่งที่ท่านกรอกขณะเข้าสู่ระบบ/);
    }
  });

  await check('demo notices: the contact, question and feedback forms of a demo ask for made-up details and say that nobody will reply, and nothing on them promises a reply; a real site keeps its own words', async () => {
    const lib = (name) => require(path.join(root, 'server', 'lib', name));
    const pages = lib('contact-pages');
    const contact = lib('messages').normalizeContactSettings({});
    const forms = [['contact', 'renderContact', []], ['qa', 'renderQa', ['qa.intro']], ['feedback', 'renderFeedback', ['feedback.replyNote']]];
    for (const lang of ['th', 'en']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      const told = dict['contact.privacyDemo'];
      for (const [kind, render, more] of forms) {
        const show = (demo) => pages[render]({
          view: lib('landing').publicView({}), branding: { appName: 'Scholaryx' }, lang, dict, origin: '', defaultLang: 'th', year: 2026, query: new URLSearchParams(),
          site: lib('site-pages').normalizeSettings({}), contact, units: [], form: { values: {}, errors: {}, sent: false, wait: 0, token: 't', demo },
        });
        const [demo, real] = [show(true), show(false)];
        for (const key of [`${kind}.privacy`, ...more]) {
          assert.ok(real.includes(dict[key]), `${lang} ${kind}: a real site keeps ${key}`);
          assert.ok(!demo.includes(dict[key]), `${lang} ${kind}: a demo does not say ${key}: "${dict[key]}"`);
        }
        assert.ok(demo.includes(`<span>${told}</span>`), `${lang} ${kind}: the note above the button of a demo`);
        assert.ok(!real.includes(told), `${lang} ${kind}: a real site does not call itself a demo`);
      }
      assert.match(told, lang === 'th' ? /ชื่อและอีเมลสมมติ.*จะไม่มีการติดต่อกลับ/ : /made-up name and email.*nobody will reply/, lang);
    }
  });

  await check('demo notices: a demo is made again when only the wording of its notices changed, so visitors never read an old edition', async () => {
    const { sampleVersion } = require('../../server/lib/demo-reset');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-version-'));
    try {
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'server', 'lib', 'legal'), { recursive: true });
      const file = path.join(dir, 'server', 'lib', 'legal', 'privacy.js');
      fs.writeFileSync(file, 'one');
      const first = sampleVersion(dir);
      assert.equal(sampleVersion(dir), first);
      fs.writeFileSync(file, 'two');
      assert.notEqual(sampleVersion(dir), first);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('demo tabs: the settings tab, which a demo keeps locked, is left out on every office page there and stays on a real site', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-tabs-'));
    const saved = ['document', 'location'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    try {
      for (const sub of ['core', 'pages', 'components']) fs.mkdirSync(path.join(dir, sub));
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
      fs.copyFileSync(path.join(root, 'public', 'js', 'components', 'table-cards.js'), path.join(dir, 'components', 'table-cards.js'));
      fs.writeFileSync(path.join(dir, 'core', 'dom.js'), 'export const h = () => ({}); export const $ = () => ({ hidden: true, textContent: "" });');
      fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), 'export const t = (k) => k;');
      fs.writeFileSync(path.join(dir, 'core', 'errors.js'), 'export const errorText = String;');
      fs.writeFileSync(path.join(dir, 'core', 'page-message.js'), 'export const tell = () => {};');
      fs.writeFileSync(path.join(dir, 'core', 'page-load.js'), 'export const startWaiting = () => () => {}; export const problemBox = () => ({});');
      fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'office-tabs.js'), path.join(dir, 'pages', 'office-tabs.js'));
      const { setUpTabs } = await import(pathToFileURL(path.join(dir, 'pages', 'office-tabs.js')).href);
      const shown = async (siteMode) => {
        const tabs = ['list', 'settings'].map((view) => ({ dataset: { view }, hidden: false, setAttribute() {}, addEventListener() {} }));
        set('document', { documentElement: { dataset: siteMode ? { siteMode } : {} }, getElementById: () => null, querySelectorAll: (q) => (q.includes('role="tab"') ? tabs : []) });
        set('location', { hash: '#settings' });
        const opened = [];
        await setUpTabs('x', 'page', ['list', 'settings'], { list: () => opened.push('list'), settings: () => opened.push('settings') })();
        return [tabs.filter((x) => !x.hidden).map((x) => x.dataset.view), opened];
      };
      assert.deepEqual(await shown('demo'), [['list'], ['list']]);
      assert.deepEqual(await shown(''), [['list', 'settings'], ['settings']]);
      const pages = path.join(root, 'public', 'js', 'pages');
      assert.match(fs.readFileSync(path.join(pages, 'registration-office.js'), 'utf8'), /name === 'settings' && document\.documentElement\.dataset\.siteMode === 'demo'/, 'registration-office');
      assert.match(fs.readFileSync(path.join(pages, 'standing.js'), 'utf8'), /siteMode === 'demo'\) me\.standing\.settings = false;/, 'standing');
      for (const name of ['grade-office', 'advisees-office', 'calendar-links', 'academics-terms', 'dashboard']) {
        assert.match(fs.readFileSync(path.join(pages, `${name}.js`), 'utf8'), /[sS]ettings[^\n]*dataset\.siteMode !== 'demo'|dataset\.siteMode !== 'demo'[^\n]*[sS]et(tings|UpAdmin)|session\.root && document\.documentElement\.dataset\.siteMode !== 'demo'/, name);
      }
    } finally {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete globalThis[k];
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function demoTextChecks({ check, root }) {
  await unitChecks({ check, root });
  await noticeChecks({ check, root });
  await pageChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { demoTextChecks };
