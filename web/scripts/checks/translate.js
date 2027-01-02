'use strict';

const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { assertLinear } = require('../lib/growth');

const ADMIN_PW = 'scholaryx-admin';
const KEY = 'sk-ant-check-0123456789-NEVER-SHOWN';
const HOURLY = 5;
const TH_BODY = 'เรียน {{subject.name}} โปรดอ่านรายละเอียดที่ https://www.example.ac.th/exam และติดต่อ registrar@example.ac.th';
const TH_TITLE = 'ประกาศวันสอบกลางภาค';
const DROP = 'ข้อความทดสอบ DROP {{field.code}}';

function fakeAnswer(text) {
  if (text.includes('DROP')) return text.replace(/\{\{[^}]*\}\}/g, '').replace(/[฀-๿]+/g, 'test').trim();
  const words = { 'ประกาศวันสอบกลางภาค': 'Midterm exam dates', 'เรียน': 'Dear', 'โปรดอ่านรายละเอียดที่': 'please read the details at', 'และติดต่อ': 'and contact' };
  let out = text;
  for (const [th, en] of Object.entries(words)) out = out.split(th).join(en);
  return out.replace(/[฀-๿]+/g, 'EN');
}

function fakeClaude({ mode = () => 'ok' } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const content = (((body.messages || [])[0] || {}).content || [])[0] || {};
      const text = String(content.text || '').replace(/^<text>\n/, '').replace(/\n<\/text>$/, '');
      seen.push({ headers: req.headers, body, text });
      const how = mode(text);
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (how === 'unauthorized') return send(401, { type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${req.headers['x-api-key']}` } });
      if (how === 'refusal') return send(200, { type: 'message', content: [], stop_reason: 'refusal' });
      return send(200, { type: 'message', role: 'assistant', model: body.model, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: fakeAnswer(text) }], stop_reason: 'end_turn' });
    });
  });
  return {
    seen,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/v1/messages`))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function unitChecks({ check, root }) {
  const claude = require(path.join(root, 'server', 'lib', 'translate', 'claude.js'));
  const translate = require(path.join(root, 'server', 'lib', 'translate', 'index.js'));
  const { HttpError } = require(path.join(root, 'server', 'lib', 'http.js'));

  await check('translate: placeholders, links, addresses and tags in the original must all come back in the draft', async () => {
    const src = 'Hi {{subject.name}}, see https://u.example.ac.th/a?b=1. <b>Now</b> [form](/edu/12) mail a.b@example.ac.th {{issue.code}}';
    assert.deepEqual(claude.lostParts(src, 'สวัสดี {{subject.name}} ดู https://u.example.ac.th/a?b=1 <b>ตอนนี้</b> [แบบฟอร์ม](/edu/12) อีเมล a.b@example.ac.th {{issue.code}}'), []);
    assert.deepEqual(claude.lostParts(src, 'สวัสดี {{subject.nam}} https://u.example.ac.th/a?b=1 <b>x</b> [x](/edu/12) a.b@example.ac.th {{issue.code}}'), ['{{subject.name}}']);
    assert.deepEqual(claude.lostParts('{{a}} {{a}}', '{{a}}'), ['{{a}}'], 'each copy counts');
    assert.deepEqual(claude.lostParts('Go to https://x.example.org/p', 'ไปที่ https://x.example.org/other'), ['https://x.example.org/p']);
    assert.deepEqual(claude.lostParts('plain text', 'ข้อความ'), []);
  });

  await check('translate: the translator calls the current Claude model with the key only in its header, keeps text blocks only, and turns every failure into a plain code', async () => {
    const calls = [];
    const logs = [];
    const log = { warn: (m) => logs.push(String(m)) };
    let answer = () => ({ status: 200, data: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '<text>\nHello {{subject.name}}\n</text>' }], stop_reason: 'end_turn' } });
    const fetchImpl = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const a = answer();
      if (a.hang) {
        return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      }
      if (a.throw) throw new Error(`connect ECONNREFUSED ${init.headers['x-api-key']}`);
      return { ok: a.status < 400, status: a.status, json: async () => a.data };
    };
    let key = '';
    const t = claude.createTranslator({ secret: (name) => (name === 'SCX_ANTHROPIC_API_KEY' ? key : ''), url: 'http://fake.invalid/v1/messages', fetchImpl, timeoutMs: 80, log });
    assert.equal(t.configured(), false);
    await assert.rejects(t.translate({ text: 'สวัสดี', from: 'th', to: 'en' }), (e) => e.code === 'translator_not_configured' && e.status === 409);
    assert.equal(calls.length, 0, 'no key, no call');
    key = KEY;
    assert.equal(t.configured(), true);
    assert.equal(await t.translate({ text: 'สวัสดี {{subject.name}}', from: 'th', to: 'en' }), 'Hello {{subject.name}}');
    const c = calls[0];
    assert.equal(c.url, 'http://fake.invalid/v1/messages');
    assert.equal(c.init.headers['x-api-key'], KEY);
    assert.equal(c.init.redirect, 'error', 'the key and the text are never sent on to another address');
    assert.equal(c.init.headers['anthropic-version'], '2026-10-21');
    assert.equal(c.body.model, 'claude-opus-5-5');
    assert.equal(c.body.temperature, undefined);
    assert.equal(c.body.thinking, undefined);
    assert.ok(c.body.max_tokens >= 1024);
    assert.ok(!c.init.body.includes(KEY), 'the key is never in the request body');
    assert.match(c.body.system, /English/);
    assert.match(c.body.messages[0].content[0].text, /สวัสดี \{\{subject\.name\}\}/);
    const cases = [
      [{ status: 200, data: { content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn' } }, 'translate_lost_markup', 422],
      [{ status: 200, data: { content: [], stop_reason: 'refusal' } }, 'translate_refused', 422],
      [{ status: 200, data: { content: [{ type: 'text', text: 'Hel' }], stop_reason: 'max_tokens' } }, 'translate_failed', 502],
      [{ status: 200, data: { content: [{ type: 'text', text: '   ' }], stop_reason: 'end_turn' } }, 'translate_failed', 502],
      [{ status: 401, data: { type: 'error', error: { type: 'authentication_error', message: `bad key ${KEY}` } } }, 'translate_key_rejected', 502],
      [{ status: 429, data: { type: 'error', error: { type: 'rate_limit_error' } } }, 'translate_busy', 503],
      [{ status: 529, data: { type: 'error', error: { type: 'overloaded_error' } } }, 'translate_busy', 503],
      [{ status: 400, data: { type: 'error', error: { type: 'invalid_request_error' } } }, 'translate_failed', 502],
      [{ throw: true }, 'translate_unreachable', 502],
      [{ hang: true }, 'translate_timeout', 504],
    ];
    for (const [a, code, status] of cases) {
      answer = () => a;
      await assert.rejects(t.translate({ text: 'สวัสดี {{subject.name}}', from: 'th', to: 'en' }), (e) => e instanceof claude.TranslateError && e.code === code && e.status === status, code);
    }
    assert.ok(logs.length > 0);
    assert.ok(logs.every((l) => !l.includes(KEY)), 'the key never reaches the log');
  });

  await check('translate: the time to check a draft grows only with its length, also for long runs of dots or spaces', async () => {
    let text = '';
    const answer = async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }) });
    const t = claude.createTranslator({ secret: () => KEY, url: 'http://fake.invalid/v1/messages', fetchImpl: answer });
    const draft = (given) => {
      text = given;
      return t.translate({ text: 'สวัสดี', from: 'th', to: 'en' });
    };
    await assertLinear('dots in a link', (n) => `https://a.example/${'.'.repeat(n)}x`, (v) => claude.keptParts(v));
    await assertLinear('spaces', (n) => `x${' '.repeat(n)}x`, draft);
    assert.equal(await draft('<text> Hello  there \n </text> \n'), 'Hello  there');
    assert.deepEqual(claude.keptParts('see https://a.example/x..y?!, or https://b.example/.'), ['https://a.example/x..y', 'https://b.example/']);
  });

  await check('translate: only sources declared public are sent out; a private source is refused before anything leaves, and drafts are rate limited per admin', async () => {
    translate.registerSource('checkPrivateNotes', {
      public: false,
      name: { en: 'Private notes', th: 'บันทึกส่วนตัว' },
      list: () => [{ id: 'n1', label: 'Somchai Jaidee', fields: [{ path: 'note', value: { th: 'นายสมชาย ใจดี เกรด A' } }] }],
      save: () => true,
    });
    translate.registerSource('checkPublicNews', {
      public: true,
      name: { en: 'News', th: 'ข่าว' },
      list: () => [{ id: 'p1', label: 'News', fields: [{ path: 'title', value: { th: 'ข่าว {{x}}' }, max: 50 }, { path: 'big', value: { th: 'ก'.repeat(5000) } }] }],
      save: () => true,
    });
    assert.throws(() => translate.registerSource('Bad Key', { list() {}, save() {} }));
    assert.throws(() => translate.registerSource('noSave', { list() {} }));
    assert.throws(() => translate.registerSource('badFeature', { feature: 'nope', list() {}, save() {} }));
    const sent = [];
    const audits = [];
    const routes = {};
    const ctx = {
      db: {},
      auth: {},
      config: { app: { server: {} } },
      settings: { audit: (e) => audits.push(e), secret: () => '' },
      access: { require: (user, p) => { if (!(user.perms || []).includes(p)) throw new HttpError(403, 'forbidden'); } },
      features: { on: () => false },
      translator: { configured: () => true, translate: async ({ text }) => { sent.push(text); return text.replace('ข่าว', 'News'); } },
    };
    const before = process.env.SCX_TRANSLATE_HOURLY;
    process.env.SCX_TRANSLATE_HOURLY = '3';
    try {
      require(path.join(root, 'server', 'api', 'translate.js')).register((m, p, fn) => { routes[`${m} ${p}`] = fn; }, ctx);
    } finally {
      if (before === undefined) delete process.env.SCX_TRANSLATE_HOURLY;
      else process.env.SCX_TRANSLATE_HOURLY = before;
    }
    const admin = { id: 'u1', name: 'Admin', perms: ['translate.use'] };
    const draft = (user, body) => routes['POST /api/admin/translate/draft']({ req: { headers: {}, socket: {} }, user, body });
    await assert.rejects(draft({ id: 'u2', perms: [] }, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'th', to: 'en' }), (e) => e.status === 403);
    await assert.rejects(draft(admin, { source: 'checkPrivateNotes', id: 'n1', path: 'note', from: 'th', to: 'en' }), (e) => e.status === 403 && e.code === 'translate_not_public');
    await assert.rejects(draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'big', from: 'th', to: 'en' }), (e) => e.code === 'translate_too_long');
    await assert.rejects(draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'th', to: 'th' }), (e) => e.status === 400);
    await assert.rejects(draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'nope', from: 'th', to: 'en' }), (e) => e.status === 404);
    await assert.rejects(draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'en', to: 'th' }), (e) => e.code === 'translate_nothing');
    assert.equal(sent.length, 0, 'nothing private, too long or empty was sent');
    for (let i = 0; i < 3; i++) assert.equal((await draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'th', to: 'en' })).text, 'News {{x}}');
    await assert.rejects(draft(admin, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'th', to: 'en' }), (e) => e.status === 429 && e.code === 'translate_limit' && e.retryAfter > 0);
    assert.equal((await draft({ id: 'u3', name: 'Other', perms: ['translate.use'] }, { source: 'checkPublicNews', id: 'p1', path: 'title', from: 'th', to: 'en' })).text, 'News {{x}}', 'the limit is per admin');
    assert.equal(sent.length, 4);
    assert.ok(sent.every((s) => !s.includes('สมชาย')));
    const req = audits.filter((a) => a.action === 'translation_requested');
    assert.equal(req.length, 4);
    for (const a of req) {
      assert.equal(a.source, 'checkPublicNews');
      assert.equal(a.chars, 'ข่าว {{x}}'.length);
      assert.ok(!JSON.stringify(a).includes('ข่าว'), 'no content in the history');
    }
    const missing = await routes['GET /api/admin/translate/missing']({ user: admin, query: new URLSearchParams('lang=en&source=checkPrivateNotes') });
    assert.equal(missing.items[0].canDraft, false, 'a private source is listed to translate by hand, without the AI button');
    translate.SOURCES.delete('checkPrivateNotes');
    translate.SOURCES.delete('checkPublicNews');
  });

  await check('translate asvs1: unpublished posts and pages and the fields about a person are listed to translate by hand but never sent for a draft', async () => {
    require(path.join(root, 'server', 'lib', 'translate', 'sources.js'));
    const person = { type: 'people', people: [{ name: { th: 'สมชาย ใจดี' }, role: { th: 'คณบดี' }, note: { th: 'ห้อง 101' }, alt: { th: 'ภาพสมชาย' } }] };
    const quote = { type: 'quote', quote: { th: 'เรียนให้สนุก' }, name: { th: 'สมหญิง ใจงาม' }, role: { th: 'ศิษย์เก่า' } };
    const post = (slug, published) => ({ slug, published, title: { th: `ข่าว ${slug}` }, summary: { th: `สรุป ${slug}` }, blocks: [person, quote] });
    const site = (code, published) => ({
      code, published, faculty: { th: `คณะ ${code}` }, intro: { th: `แนะนำ ${code}` }, blocks: [],
      pages: [{ id: '1', published: true, title: { th: `หน้าเปิด ${code}` }, blocks: [person] }, { id: '2', published: false, title: { th: `หน้าปิด ${code}` }, blocks: [quote] }],
    });
    const sent = [];
    const routes = {};
    const home = post('index', false);
    require(path.join(root, 'server', 'api', 'translate.js')).register((m, p, fn) => { routes[`${m} ${p}`] = fn; }, {
      db: { listAnnouncements: async () => [], listItems: async () => [], listOrgUnits: async () => [], listCategories: async () => [] },
      auth: {}, config: { app: { server: {} } }, settings: { get: () => ({}), audit: () => {}, secret: () => '' }, access: { require: () => {} },
      features: { on: (k) => ['website', 'facultySites'].includes(k) },
      sitePages: { get: (slug) => (slug === 'index' ? home : null), list: () => [post('open', true), post('hidden', false)] },
      facultySites: { list: () => [site('sci', true), site('art', false)] },
      translator: { configured: () => true, translate: async ({ text }) => { sent.push(text); return text; } },
    });
    const listed = [];
    for (const source of ['sitePosts', 'facultySites']) {
      const page = await routes['GET /api/admin/translate/missing']({ user: { id: 'u' }, query: new URLSearchParams(`lang=en&limit=200&source=${source}`) });
      listed.push(...page.items);
    }
    for (const x of listed) {
      const ask = routes['POST /api/admin/translate/draft']({ req: { headers: {}, socket: {} }, user: { id: `u-${listed.indexOf(x)}` }, body: { source: x.source, id: x.id, path: x.path, from: 'th', to: 'en' } });
      if (x.canDraft) await ask;
      else await assert.rejects(ask, (e) => e.status === 403 && e.code === 'translate_not_public', `${x.id} ${x.path}`);
      assert.equal(x.public, x.canDraft);
    }
    assert.deepEqual([...sent].sort(), ['ข่าว open', 'สรุป open', 'เรียนให้สนุก', 'คณะ sci', 'แนะนำ sci', 'หน้าเปิด sci'].sort());
    const texts = listed.map((x) => x.value.th);
    for (const t of ['ข่าว hidden', 'ข่าว index', 'หน้าปิด sci', 'แนะนำ art', 'สมชาย ใจดี', 'สมหญิง ใจงาม', 'ภาพสมชาย']) assert.ok(texts.includes(t), `${t} is still listed`);
  });

  await check('translate: a translation goes into the block it was made for even after blocks were dropped or merged; a block that no longer matches is left untranslated', async () => {
    require(path.join(root, 'server', 'lib', 'translate', 'sources.js'));
    const posts = new Map();
    const ctx = { sitePages: { get: (slug) => posts.get(slug) || null, list: () => [...posts.values()].filter((p) => p.slug !== 'index'), save: (p) => posts.set(p.slug, p) } };
    const block = (th) => ({ type: 'text', title: { th } });
    const source = translate.source(ctx, 'sitePosts');
    const pathOf = async (th) => {
      const item = (await translate.items(ctx, source)).find((x) => x.id === 'p');
      const field = item.fields.find((f) => f.path.startsWith('blocks.') && f.value.th === th);
      assert.ok(field, th);
      return field.path;
    };
    const fresh = (blocks) => posts.set('p', { slug: 'p', title: { en: 'Post', th: 'ประกาศ' }, summary: {}, blocks });
    const titles = () => posts.get('p').blocks.map((b) => b.title.en || '');

    fresh([block('หนึ่ง'), block('สอง'), block('สาม')]);
    const [one, two, three] = [await pathOf('หนึ่ง'), await pathOf('สอง'), await pathOf('สาม')];
    assert.equal(new Set([one, two, three]).size, 3, 'every block has its own path');
    fresh([block('สอง'), block('สาม')]);
    assert.equal(await source.save(ctx, 'p', three, 'en', 'Three'), true, 'the first block was dropped: the third is still found');
    assert.deepEqual(titles(), ['', 'Three']);
    assert.equal(await source.save(ctx, 'p', one, 'en', 'One'), false, 'the dropped block is gone');
    assert.deepEqual(titles(), ['', 'Three']);

    fresh([block('หนึ่ง'), block('สอง'), block('สาม')]);
    fresh([block('หนึ่ง สอง'), block('สาม')]);
    assert.equal(await source.save(ctx, 'p', two, 'en', 'Two'), false, 'merged blocks: nothing is guessed');
    assert.deepEqual(titles(), ['', ''], 'no other block got the text');
    assert.equal(await translate.findField(ctx, source, 'p', two), null);
    assert.ok(await translate.findField(ctx, source, 'p', three), 'the block that stayed is still found');

    fresh([block('สาม'), block('สอง'), block('หนึ่ง')]);
    assert.equal(await source.save(ctx, 'p', two, 'en', 'Two'), true, 'reordered blocks');
    assert.deepEqual(titles(), ['', 'Two', '']);

    fresh([block('เหมือนกัน'), block('เหมือนกัน')]);
    const same = await pathOf('เหมือนกัน');
    assert.equal(await source.save(ctx, 'p', same, 'en', 'Same'), true);
    assert.equal(await source.save(ctx, 'p', same, 'en', 'Same'), true, 'two blocks with the same text are filled one after the other');
    assert.deepEqual(titles(), ['Same', 'Same']);
  });
}

async function serverChecks({ check, root }) {
  const fake = fakeClaude({ mode: (text) => (text.includes('REFUSE') ? 'refusal' : 'ok') });
  const fakeUrl = await fake.listen();
  const port = await testPort(process.env.SCX_TRANSLATE_PORT, 'SCX_TRANSLATE_PORT');
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-translate-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const env = { ...process.env };
  delete env.SCX_ANTHROPIC_API_KEY;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, SCX_SMTP_URL: '',
      SCX_TRANSLATE_API_URL: fakeUrl, SCX_TRANSLATE_HOURLY: String(HOURLY),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jars = {};
  const answers = [];
  async function call(as, method, url, body) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jars[as] ? { Cookie: jars[as] } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=') && as !== 'anon') jars[as] = line.split(';')[0];
    const text = await res.text();
    answers.push(text);
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, headers: res.headers, data };
  }
  const signIn = async (as, identifier, password) => {
    jars[as] = '';
    const r = await call(as, 'POST', '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  const switchTo = async (changes) => {
    const r = await call('admin', 'POST', '/api/admin/features', { changes, password: ADMIN_PW });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  const missing = async (qs = 'lang=en') => {
    const r = await call('admin', 'GET', `/api/admin/translate/missing?${qs}&limit=200`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const find = (data, source, path, test = () => true) => data.items.find((x) => x.source === source && x.path === path && test(x));
  const whileEnglishOff = async (fn) => {
    const before = (await call('admin', 'GET', '/api/admin/languages')).data;
    const set = (enabled, def) => call('admin', 'POST', '/api/admin/languages', { enabled, default: def, password: ADMIN_PW });
    assert.equal((await set(['th'], 'th')).status, 200, 'content kept from a time when English was off');
    try {
      return await fn();
    } finally {
      assert.equal((await set(before.enabled, before.default)).status, 200);
    }
  };

  try {
    await waitForServer(server, port, () => log);
    await signIn('admin', 'admin', ADMIN_PW);
    await signIn('student', '64000001', 'scholaryx-demo');
    const fx = {};

    await check('translate (server): off by default: every route is 404 for everyone, the system is not listed, and the tab is tied to the switch', async () => {
      for (const as of ['anon', 'student', 'admin']) {
        assert.equal((await call(as, 'GET', '/api/admin/translate/missing')).status, 404, as);
        assert.equal((await call(as, 'POST', '/api/admin/translate/draft', { source: 'announcements' })).status, 404, as);
        assert.equal((await call(as, 'POST', '/api/admin/translate/save', { source: 'announcements' })).status, 404, as);
      }
      assert.ok(!(await call('anon', 'GET', '/api/branding')).data.features.includes('translator'));
      assert.ok(!(await call('admin', 'GET', '/api/me')).data.permissions.includes('translate.use'));
      const tabs = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'features.js'), 'utf8');
      assert.match(tabs, /translator: \['translations'\]/);
      const html = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
      assert.match(html, /data-view="translations"/);
      assert.match(html, /id="translations" data-group="translations"[^>]*hidden/);
      assert.match(html, /id="translate-note" data-group="overview"[^>]*hidden/);
    });

    await check('translate (server): switched on without a key: content missing English is listed, there is no AI button, and draft answers 409 translator_not_configured', async () => {
      await switchTo({ translator: true });
      assert.ok((await call('anon', 'GET', '/api/branding')).data.features.includes('translator'));
      assert.ok((await call('admin', 'GET', '/api/me')).data.permissions.includes('translate.use'));
      await signIn('staff', 'staff-001', 'scholaryx-staff');
      const [r, r2] = await whileEnglishOff(async () => [
        await call('staff', 'POST', '/api/staff/announcements', { titleTh: TH_TITLE, bodyTh: TH_BODY }),
        await call('staff', 'POST', '/api/staff/announcements', { titleTh: 'ปฏิเสธ REFUSE', bodyTh: DROP }),
      ]);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      fx.annId = r.data.announcement.id;
      assert.equal(r2.status, 201, JSON.stringify(r2.data));
      fx.ann2 = r2.data.announcement.id;
      const data = await missing();
      assert.equal(data.draft, false);
      assert.ok(data.count >= 2);
      const title = find(data, 'announcements', 'title', (x) => x.id === fx.annId);
      assert.ok(title, 'the new announcement title is listed');
      assert.equal(title.value.th, TH_TITLE);
      assert.equal(title.canDraft, false);
      assert.ok(find(data, 'announcements', 'body', (x) => x.id === fx.annId));
      assert.ok(!find(data, 'announcements', 'title', (x) => x.id === 'ann-1'), 'content that has English is not listed');
      assert.ok(data.items.every((x) => x.value.en === ''));
      assert.deepEqual(data.sources.map((s) => s.key).sort(), ['announcements', 'categories', 'documents', 'facultySites', 'landing', 'orgUnits', 'sitePosts', 'website']);
      assert.ok(data.items.every((x) => !/\b(request|grade|message|user)s?\b/i.test(x.source)), 'no personal sources');
      const blocked = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.annId, path: 'title', from: 'th', to: 'en' });
      assert.deepEqual([blocked.status, blocked.data.error], [409, 'translator_not_configured']);
      const th = await missing('lang=th');
      assert.equal(th.lang, 'th');
      assert.equal((await call('admin', 'GET', '/api/admin/translate/missing?lang=fr')).status, 400);
      assert.equal(fake.seen.length, 0);
    });

    await check('translate (server): students and signed-out visitors cannot list, draft or save', async () => {
      assert.equal((await call('student', 'GET', '/api/admin/translate/missing')).status, 403);
      assert.equal((await call('student', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.annId, path: 'title', from: 'th', to: 'en' })).status, 403);
      assert.equal((await call('student', 'POST', '/api/admin/translate/save', { source: 'announcements', id: fx.annId, path: 'title', lang: 'en', text: 'x' })).status, 403);
      assert.equal((await call('anon', 'GET', '/api/admin/translate/missing')).status, 401);
    });

    await check('translate (server): with the key set in Secrets, a draft goes to the Claude API with the key only in its header and comes back with placeholders and links intact, unsaved', async () => {
      const set = await call('admin', 'POST', '/api/admin/secrets', { name: 'SCX_ANTHROPIC_API_KEY', value: KEY, password: 'scholaryx-admin' });
      assert.equal(set.status, 200, JSON.stringify(set.data));
      assert.ok(set.data.secrets.find((s) => s.name === 'SCX_ANTHROPIC_API_KEY' && s.set && s.editable));
      const data = await missing();
      assert.equal(data.draft, true);
      assert.equal(find(data, 'announcements', 'body', (x) => x.id === fx.annId).canDraft, true);
      const r = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.annId, path: 'body', from: 'th', to: 'en' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.match(r.data.text, /\{\{subject\.name\}\}/);
      assert.match(r.data.text, /https:\/\/www\.example\.ac\.th\/exam/);
      assert.match(r.data.text, /registrar@example\.ac\.th/);
      assert.match(r.data.text, /^Dear/);
      const sent = fake.seen[fake.seen.length - 1];
      assert.equal(sent.headers['x-api-key'], KEY);
      assert.equal(sent.headers['anthropic-version'], '2026-10-21');
      assert.equal(sent.body.model, 'claude-opus-5-5');
      assert.equal(sent.text, TH_BODY, 'only the original text is sent');
      assert.ok(!JSON.stringify(sent.body).includes(KEY));
      assert.ok(!JSON.stringify(sent.body).includes('64000001'));
      const after = await missing();
      assert.ok(find(after, 'announcements', 'body', (x) => x.id === fx.annId), 'a draft is not saved');
    });

    await check('translate (server): a draft that drops a placeholder or a refusal gives a plain error; nothing is saved', async () => {
      const lost = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.ann2, path: 'body', from: 'th', to: 'en' });
      assert.deepEqual([lost.status, lost.data.error], [422, 'translate_lost_markup']);
      const refused = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.ann2, path: 'title', from: 'th', to: 'en' });
      assert.deepEqual([refused.status, refused.data.error], [422, 'translate_refused']);
      const unknown = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'requests', id: 'x', path: 'note', from: 'th', to: 'en' });
      assert.equal(unknown.status, 404);
    });

    await check('translate (server): university posts, faculty pages and document categories are sources: listed, drafted with placeholders kept, saved without markup, and shown', async () => {
      const save = (body) => call('admin', 'POST', '/api/admin/translate/save', body);
      const blockOf = (data, source, id, part, prefix = '') => data.items.find((x) => x.source === source && x.id === id && x.path.startsWith(prefix) && new RegExp(`^blocks\.[0-9a-f]{12}\.${part}$`).test(x.path.slice(prefix.length)));
      const made = await call('admin', 'POST', '/api/site/pages', {
        title: { en: 'Exam week', th: '' }, published: true,
        blocks: [{ type: 'text', title: { en: 'Dates', th: '' }, body: { th: TH_BODY } }, { type: 'list', title: { en: 'Rooms' }, text: { en: 'Building 1\n- Room 101' } }],
      });
      assert.equal(made.status, 200, JSON.stringify(made.data));
      const slug = made.data.page.slug;
      const en = await missing();
      const body = blockOf(en, 'sitePosts', slug, 'body');
      assert.ok(body, 'a block written only in Thai is listed under missing English');
      assert.equal(body.value.th, TH_BODY);
      assert.equal(body.multiline, true);
      const th = await missing('lang=th');
      assert.ok(find(th, 'sitePosts', 'title', (x) => x.id === slug));
      const list = blockOf(th, 'sitePosts', slug, 'text');
      assert.equal(list.value.en, 'Building 1\n- Room 101');
      const draft = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'sitePosts', id: slug, path: body.path, from: 'th', to: 'en' });
      assert.equal(draft.status, 200, JSON.stringify(draft.data));
      assert.match(draft.data.text, /\{\{subject\.name\}\}/);
      assert.match(draft.data.text, /https:\/\/www\.example\.ac\.th\/exam/);
      assert.equal(fake.seen[fake.seen.length - 1].text, TH_BODY, 'only that text is sent');
      const saved = await save({ source: 'sitePosts', id: slug, path: body.path, lang: 'en', text: `${draft.data.text}\n\nGood luck <script>alert(1)</script>` });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(saved.data.ok, true);
      assert.equal((await save({ source: 'sitePosts', id: slug, path: 'title', lang: 'th', text: 'สัปดาห์สอบ' })).status, 200);
      assert.equal((await save({ source: 'sitePosts', id: slug, path: list.path, lang: 'th', text: 'อาคาร 1\n- ห้อง 101' })).status, 200);
      assert.equal((await save({ source: 'sitePosts', id: slug, path: 'blocks.000000000000.title', lang: 'th', text: 'x' })).status, 404);
      assert.equal((await save({ source: 'sitePosts', id: slug, path: body.path.replace(/body$/, 'image'), lang: 'th', text: 'x' })).status, 404);
      const enPage = (await call('anon', 'GET', `/edu/${slug}?lang=en`)).data;
      assert.match(enPage, /<p>Dear \{\{subject\.name\}\}/);
      assert.match(enPage, /<p>Good luck &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/p>/);
      const thPage = (await call('anon', 'GET', `/edu/${slug}?lang=th`)).data;
      assert.match(thPage, /<h1 class="st-posthead__title">สัปดาห์สอบ<\/h1>/);
      assert.match(thPage, /<li>ห้อง 101<\/li>/);
      assert.ok(!blockOf(await missing(), 'sitePosts', slug, 'body'));

      const fac = await call('admin', 'POST', '/api/site/faculties', { code: 'trsci', kind: 'faculty', faculty: { en: 'Faculty of Science', th: 'คณะวิทยาศาสตร์' } });
      assert.equal(fac.status, 200, JSON.stringify(fac.data));
      const facSaved = await call('admin', 'POST', '/api/site/faculties/trsci', { published: true, intro: { th: 'วิทยาศาสตร์เพื่อชุมชน' }, pages: [{ title: { en: 'About', th: '' }, blocks: [{ type: 'image', caption: { th: 'อาคารเรียน' } }] }] });
      assert.equal(facSaved.status, 200, JSON.stringify(facSaved.data));
      const facMissing = await missing();
      assert.ok(find(facMissing, 'facultySites', 'intro', (x) => x.id === 'trsci'));
      const caption = blockOf(facMissing, 'facultySites', 'trsci', 'caption', 'pages.1.');
      assert.ok(caption);
      assert.equal((await save({ source: 'facultySites', id: 'trsci', path: 'intro', lang: 'en', text: 'Science for the <b>community</b>' })).status, 200);
      assert.equal((await save({ source: 'facultySites', id: 'trsci', path: caption.path, lang: 'en', text: 'Lecture hall' })).status, 200);
      assert.equal((await save({ source: 'facultySites', id: 'trsci', path: 'pages.1.title', lang: 'th', text: 'เกี่ยวกับเรา' })).status, 200);
      const site = (await call('admin', 'GET', '/api/site/faculties/trsci')).data.site;
      assert.deepEqual(site.intro, { en: 'Science for the <b>community</b>', th: 'วิทยาศาสตร์เพื่อชุมชน' });
      assert.deepEqual(site.pages[0].title, { en: 'About', th: 'เกี่ยวกับเรา' });
      assert.deepEqual(site.pages[0].blocks[0].caption, { en: 'Lecture hall', th: 'อาคารเรียน' });
      assert.match((await call('anon', 'GET', '/edu/trsci/?lang=en')).data, /<p class="fc-hero__intro">Science for the &lt;b&gt;community&lt;\/b&gt;<\/p>/);

      await signIn('staff', 'staff-001', 'scholaryx-staff');
      const cat = await call('staff', 'POST', '/api/staff/categories/academic', { name: { en: 'Academic records', th: '' } });
      assert.equal(cat.status, 200, JSON.stringify(cat.data));
      assert.ok(find(await missing('lang=th'), 'categories', 'name', (x) => x.id === 'academic'), 'a category without Thai is listed');
      assert.equal((await save({ source: 'categories', id: 'academic', path: 'name', lang: 'th', text: '<>' })).status, 400, 'nothing left after cleaning');
      const catSaved = await save({ source: 'categories', id: 'academic', path: 'name', lang: 'th', text: 'ผลการเรียน <i>' });
      assert.equal(catSaved.status, 200, JSON.stringify(catSaved.data));
      assert.deepEqual(catSaved.data.value, { en: 'Academic records', th: 'ผลการเรียน i' });
      assert.deepEqual((await call('student', 'GET', '/api/categories')).data.categories.find((c) => c.id === 'academic').name, { en: 'Academic records', th: 'ผลการเรียน i' });

      const ann = await save({ source: 'announcements', id: fx.ann2, path: 'title', lang: 'en', text: 'Refused <img src=x onerror=alert(1)>' });
      assert.equal(ann.status, 200, JSON.stringify(ann.data));
      assert.equal(ann.data.value.en, 'Refused img src=x onerror=alert(1)', 'plain-text sources drop markup');
    });

    await check('translate (server): drafts are limited per admin per hour', async () => {
      let last;
      for (let i = 0; i < HOURLY; i++) {
        last = await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.annId, path: 'title', from: 'th', to: 'en' });
        if (last.status === 429) break;
      }
      assert.deepEqual([last.status, last.data.error], [429, 'translate_limit']);
      assert.ok(Number(last.headers.get('retry-after')) > 0);
    });

    await check('translate (server): saving puts the text in the source, never over existing text without asking, and only paths the source lists', async () => {
      const save = (body) => call('admin', 'POST', '/api/admin/translate/save', body);
      const ok = await save({ source: 'announcements', id: fx.annId, path: 'title', lang: 'en', text: 'Midterm exam dates' });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.value.en, 'Midterm exam dates');
      assert.equal(ok.data.value.th, TH_TITLE);
      const shown = (await call('student', 'GET', '/api/announcements')).data.announcements.find((a) => a.id === fx.annId);
      assert.equal(shown.title.en, 'Midterm exam dates');
      assert.equal(shown.title.th, TH_TITLE);
      assert.deepEqual([(await save({ source: 'announcements', id: fx.annId, path: 'title', lang: 'en', text: 'Other' })).status], [409]);
      const noProof = await save({ source: 'announcements', id: fx.annId, path: 'title', lang: 'en', text: 'Other', replace: true });
      assert.deepEqual([noProof.status, noProof.data.error], [403, 'proof_needed']);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: 'title', lang: 'en', text: 'Midterm exam dates (updated)', replace: true, password: ADMIN_PW })).status, 200);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: 'important', lang: 'en', text: 'x' })).status, 404);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: '__proto__', lang: 'en', text: 'x' })).status, 404);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: 'body', lang: 'en', text: 'x'.repeat(2001) })).status, 400);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: 'body', lang: 'en', text: '   ' })).status, 400);
      assert.equal((await save({ source: 'announcements', id: fx.annId, path: 'body', lang: 'xx', text: 'x' })).status, 400);
      assert.equal((await save({ source: 'nope', id: fx.annId, path: 'body', lang: 'en', text: 'x' })).status, 404);

      const lp = await save({ source: 'landing', id: 'front', path: 'hero.title', lang: 'th', text: 'ยินดีต้อนรับ' });
      if (lp.status === 409) assert.equal(lp.data.error, 'translation_exists');
      else assert.equal(lp.status, 200, JSON.stringify(lp.data));
      const front = (await call('admin', 'GET', '/api/admin/landing')).data;
      assert.ok(front.hero.title.th, 'the front page has the text');

      const org = (await call('admin', 'GET', '/api/admin/org-units')).data;
      const parent = org.units.find((u) => u.kind === 'faculty');
      const madeUnit = await call('admin', 'POST', '/api/admin/org-units', { kind: 'department', parentId: parent.id, code: 'tr-dept', name: { en: 'Department of Translation Checks' } });
      assert.equal(madeUnit.status, 201, JSON.stringify(madeUnit.data));
      const unit = madeUnit.data.unit;
      assert.ok(find(await missing('lang=th'), 'orgUnits', 'name', (x) => x.id === unit.id), 'a unit without Thai is listed under missing Thai');
      {
        const needs = await save({ source: 'orgUnits', id: unit.id, path: 'name', lang: 'th', text: 'หน่วยทดสอบ' });
        assert.deepEqual([needs.status, needs.data.error], [403, 'proof_needed'], 'unit names ask for the password, like the organisation tab');
        assert.equal((await save({ source: 'orgUnits', id: unit.id, path: 'name', lang: 'th', text: 'หน่วยทดสอบ', password: ADMIN_PW })).status, 200);
        const again = (await call('admin', 'GET', '/api/admin/org-units')).data.units.find((u) => u.id === unit.id);
        assert.equal(again.name.th, 'หน่วยทดสอบ');
        assert.equal(again.name.en, unit.name.en);
      }

      const site = await whileEnglishOff(() => call('admin', 'POST', '/api/site/faculties', { code: 'trfac', kind: 'faculty', faculty: { th: 'คณะทดสอบการแปล' } }));
      assert.equal(site.status, 200, JSON.stringify(site.data));
      const listed = find(await missing(), 'facultySites', 'faculty', (x) => x.id === 'trfac');
      assert.ok(listed);
      assert.equal((await save({ source: 'facultySites', id: 'trfac', path: 'faculty', lang: 'en', text: 'Faculty of Translation Tests' })).status, 200);
      assert.equal((await call('admin', 'GET', '/api/site/faculties/trfac')).data.site.faculty.en, 'Faculty of Translation Tests');
      assert.ok(!find(await missing(), 'facultySites', 'faculty', (x) => x.id === 'trfac'));
    });

    await check('translate (server): the history has each draft and save without the text, and the key appears in no answer, log or history', async () => {
      const entries = (await call('admin', 'GET', '/api/admin/audit/search?limit=500')).data.entries;
      const asked = entries.filter((e) => e.action === 'translation_requested');
      const saved = entries.filter((e) => e.action === 'translation_saved');
      assert.ok(asked.length >= 3, `requested ${asked.length}`);
      assert.ok(saved.length >= 3, `saved ${saved.length}`);
      for (const e of [...asked, ...saved]) {
        const s = JSON.stringify(e);
        for (const text of [TH_BODY, TH_TITLE, 'Midterm exam dates', 'Dear', 'ยินดีต้อนรับ', 'Faculty of Translation Tests']) assert.ok(!s.includes(text), `no content in the history: ${text}`);
      }
      assert.ok(asked.every((e) => Number.isInteger(e.chars) && e.chars > 0 && e.source && e.item));
      const secrets = await call('admin', 'GET', '/api/admin/secrets');
      assert.ok(!JSON.stringify(secrets.data).includes(KEY));
      const auditFile = fs.readdirSync(privateDir).filter((f) => f.startsWith('admin-audit')).map((f) => fs.readFileSync(path.join(privateDir, f), 'utf8')).join('\n');
      assert.ok(!auditFile.includes(KEY), 'not in the history file');
      assert.ok(answers.every((a) => !a.includes(KEY)), 'not in any answer');
      assert.ok(!log.includes(KEY), 'not in the server log');
    });

    await check('translate (server): switched off again: routes 404 and the data stays', async () => {
      await switchTo({ translator: false });
      assert.equal((await call('admin', 'GET', '/api/admin/translate/missing')).status, 404);
      assert.equal((await call('admin', 'POST', '/api/admin/translate/draft', { source: 'announcements', id: fx.annId, path: 'body', from: 'th', to: 'en' })).status, 404);
      const shown = (await call('student', 'GET', '/api/announcements')).data.announcements.find((a) => a.id === fx.annId);
      assert.equal(shown.title.en, 'Midterm exam dates (updated)');
      const before = fake.seen.length;
      await switchTo({ translator: true });
      assert.equal((await call('admin', 'GET', '/api/admin/translate/missing')).status, 200);
      assert.equal(fake.seen.length, before);
    });
  } finally {
    server.kill();
    await fake.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function translateChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { translateChecks, fakeClaude };
