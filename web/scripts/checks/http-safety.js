'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createSettings } = require('../../server/lib/settings');
const { createDenialLog } = require('../../server/lib/denial-log');
const { secureCookiesFrom, plainHttpTarget } = require('../../server/lib/security');
const { createSitePages } = require('../../server/lib/site-pages');
const { createFacultySites } = require('../../server/lib/faculty-sites');
const { createSiteMedia } = require('../../server/lib/site-media');
const { testPort, waitForServer } = require('../lib/ports');

function auditStore(dir, audit = {}) {
  const envState = { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} };
  return createSettings({ appConfig: {}, envState, audit });
}

const oldHash = (e) => {
  const { hash, ...rest } = e; // eslint-disable-line no-unused-vars
  return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('base64url');
};

async function httpSafetyChecks({ check, root, files }) {
  const keyBefore = process.env.SCX_AUDIT_KEY;
  const log = console.log;
  const quiet = (fn) => {
    console.log = () => {};
    try {
      return fn();
    } finally {
      console.log = log;
    }
  };
  const withTemp = async (fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-audit-'));
    delete process.env.SCX_AUDIT_KEY;
    try {
      await fn(dir);
    } finally {
      if (keyBefore === undefined) delete process.env.SCX_AUDIT_KEY;
      else process.env.SCX_AUDIT_KEY = keyBefore;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  await check('history: every line is sealed with the server key, and cuts, added lines and forged lines are caught', () => withTemp(async (dir) => {
    const s = auditStore(dir, { fullCheckMs: 0 });
    const file = path.join(dir, 'admin-audit.log');
    quiet(() => {
      for (let i = 0; i < 6; i++) s.audit({ action: 'settings_saved', name: String(i) });
    });
    assert.match(fs.readFileSync(path.join(dir, 'secrets.env'), 'utf8'), /^SCX_AUDIT_KEY=/m, 'the key is kept with the other private keys');
    const good = s.verifyAudit();
    assert.deepEqual([good.ok, good.lines, good.sealed, good.legacy], [true, 6, 6, 0]);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.ok(lines.every((l) => typeof JSON.parse(l).mac === 'string'));
    const put = (list) => fs.writeFileSync(file, `${list.join('\n')}\n`);

    put(lines.slice(0, -2));
    const cut = s.verifyAudit();
    assert.equal(cut.ok, false, 'the last lines were removed');
    assert.equal(cut.reason, 'cut');
    assert.equal(cut.brokenAt, 5);

    put(['{"at":"2020-01-01T00:00:00.000Z","action":"settings_saved","name":"planted"}', ...lines]);
    assert.equal(s.verifyAudit().ok, false, 'a line without a hash put at the start');

    const last = JSON.parse(lines[lines.length - 1]);
    const forged = { at: new Date().toISOString(), action: 'settings_saved', name: 'forged', prev: last.hash };
    forged.hash = oldHash(forged);
    put([...lines, JSON.stringify(forged)]);
    assert.equal(s.verifyAudit().reason, 'unsealed', 'a chained line without a seal after sealed ones');
    put([...lines, JSON.stringify({ ...forged, mac: 'x'.repeat(43) })]);
    assert.equal(s.verifyAudit().reason, 'bad_seal', 'a seal made without the key');

    const edited = JSON.parse(lines[2]);
    edited.name = 'changed';
    edited.hash = oldHash(edited);
    put([...lines.slice(0, 2), JSON.stringify(edited), ...lines.slice(3)]);
    assert.equal(s.verifyAudit().brokenAt, 3, 'a line changed and given a new hash');

    put(lines);
    assert.equal(s.verifyAudit().ok, true);
    fs.rmSync(file);
    assert.equal(s.verifyAudit().ok, false, 'the whole history deleted');
    put(lines);
    fs.writeFileSync(path.join(dir, 'admin-audit.head'), JSON.stringify({ line: 6, hash: last.hash, mac: 'x' }));
    assert.equal(s.verifyAudit().reason, 'bad_head', 'a head written without the key');
  }));

  await check('history: lines from before the seal still check as older lines, and new ones are sealed after them', () => withTemp(async (dir) => {
    const file = path.join(dir, 'admin-audit.log');
    const old = [{ at: '2025-01-01T00:00:00.000Z', action: 'settings_saved', name: 'before the chain' }];
    let prev = '';
    for (let i = 0; i < 3; i++) {
      const e = { at: `2025-01-0${i + 2}T00:00:00.000Z`, action: 'secret_set', name: `n${i}`, prev };
      e.hash = oldHash(e);
      prev = e.hash;
      old.push(e);
    }
    fs.writeFileSync(file, `${old.map((e) => JSON.stringify(e)).join('\n')}\n`);
    const s = auditStore(dir, { fullCheckMs: 0 });
    const before = s.verifyAudit();
    assert.deepEqual([before.ok, before.chained, before.sealed, before.legacy], [true, 3, 0, 3]);
    quiet(() => s.audit({ action: 'settings_saved', name: 'after' }));
    const after = s.verifyAudit();
    assert.deepEqual([after.ok, after.lines, after.sealed, after.legacy], [true, 5, 1, 3], JSON.stringify(after));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').pop()).prev, prev, 'the chain goes on from the older lines');
  }));

  await check('history: checks read only what was added, the latest lines only the end, and a full file starts a new one', () => withTemp(async (dir) => {
    const file = path.join(dir, 'admin-audit.log');
    const s = auditStore(dir, { maxBytes: 200 * 1024, keepFiles: 2 });
    quiet(() => {
      for (let i = 0; i < 600; i++) s.audit({ action: 'settings_saved', name: `line ${i} ${'x'.repeat(80)}` });
    });
    assert.equal(s.verifyAudit().ok, true);
    const readSync = fs.readSync;
    let read = 0;
    fs.readSync = (...args) => {
      const n = readSync(...args);
      read += n;
      return n;
    };
    try {
      quiet(() => s.audit({ action: 'settings_saved', name: 'one more' }));
      read = 0;
      assert.equal(s.verifyAudit().ok, true);
      assert.ok(read < 2000, `only the new line and the one before it are read (${read} bytes)`);
      read = 0;
      assert.equal(s.readAudit(3)[0].name, 'one more');
      assert.ok(read < fs.statSync(file).size, 'the latest lines come from the end of the file');
    } finally {
      fs.readSync = readSync;
    }
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    fs.writeFileSync(file, `${lines.slice(0, -1).join('\n')}\n`);
    assert.equal(s.verifyAudit().ok, false, 'a cut is still caught between full checks');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);

    quiet(() => {
      for (let i = 0; i < 3000; i++) s.audit({ action: 'settings_saved', name: `more ${i} ${'y'.repeat(80)}` });
    });
    const rotated = fs.readdirSync(dir).filter((f) => /^admin-audit\.\d{8}T\d{9}Z\.log$/.test(f)).sort();
    assert.equal(rotated.length, 2, `older files kept: ${rotated.join(', ')}`);
    assert.ok(fs.statSync(file).size <= 201 * 1024, 'the current file stays near its size');
    const first = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]);
    assert.equal(first.action, 'audit_rotated');
    const previous = fs.readFileSync(path.join(dir, first.name), 'utf8').trim().split('\n');
    assert.equal(first.prev, JSON.parse(previous[previous.length - 1]).hash, 'the new file carries the chain on');
    assert.equal(first.count, previous.length);
    assert.equal(s.verifyAudit().ok, true);
  }));

  await check('history: refusals are written once a minute per address with a count, cut short, and capped in all', async () => {
    let t = 1000000;
    const written = [];
    const d = createDenialLog({ audit: (e) => written.push(e), now: () => t, timer: false, maxPerWindow: 5 });
    for (let i = 0; i < 500; i++) d.record({ ip: '192.0.2.9', method: 'GET', path: `/api/admin/${'a'.repeat(5000)}`, code: 'admin_address_not_allowed' });
    for (let i = 0; i < 50; i++) d.record({ ip: `2001:db8:5:6::${i.toString(16)}`, method: 'GET', path: '/api/admin/x', code: 'admin_address_not_allowed' });
    assert.equal(written.length, 2, 'one line for the address, one for the IPv6 /64');
    assert.ok(written[0].name.length < 160, `the path is cut (${written[0].name.length})`);
    t += 61000;
    d.tick();
    const counts = written.slice(2).map((e) => e.count).sort((a, b) => a - b);
    assert.deepEqual(counts, [49, 499], 'how many more came is written when the minute ends');
    written.length = 0;
    for (let i = 0; i < 40; i++) d.record({ ip: `198.51.100.${i}`, method: 'GET', path: '/x', code: 'admin_only' });
    assert.equal(written.length, 5, 'at most this many lines a minute in all');
    t += 61000;
    d.tick();
    const many = written.find((e) => e.name.startsWith('many addresses'));
    assert.ok(many && many.count === 35, JSON.stringify(written.slice(-2)));
  });

  await check('https: cookies and HSTS follow an https address from the environment or the back office', async () => {
    const at = (publicUrl, server = {}) => secureCookiesFrom({ get: () => ({ site: { publicUrl } }) }, server);
    assert.equal(at(''), false);
    assert.equal(at('http://localhost:3000'), false);
    assert.equal(at('https://docs.example.edu'), true);
    assert.equal(at('', { secureCookies: true }), true);
  });

  await check('https: plain http from another address goes to the https address, only that one, and never in a loop', async () => {
    const pub = 'https://docs.example.edu';
    const req = (host, headers = {}, ip = '192.168.1.9', encrypted = false) => ({ headers: { host, ...headers }, socket: { remoteAddress: ip, encrypted } });
    const at = (p) => new URL(p, 'http://localhost');
    const lan = '192.168.1.20:3000';
    assert.equal(plainHttpTarget(req(lan), at('/edu/7?lang=en'), pub, false), 'https://docs.example.edu/edu/7?lang=en');
    assert.equal(plainHttpTarget(req(lan), at('/'), '', false), '', 'no public address');
    assert.equal(plainHttpTarget(req(lan), at('/'), 'http://localhost:3000', false), '', 'an http address');
    for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'app.localhost', 'LOCALHOST']) {
      assert.equal(plainHttpTarget(req(host, {}, '127.0.0.1'), at('/login'), pub, false), '', host);
    }
    assert.equal(plainHttpTarget(req(lan, {}, '192.168.1.9', true), at('/'), pub, false), '', 'a connection that is already https');
    assert.equal(plainHttpTarget(req(lan, { 'x-forwarded-proto': 'https' }), at('/'), pub, false), `${pub}/`, 'the header counts only with a proxy set');
    assert.equal(plainHttpTarget(req(lan, { 'x-forwarded-proto': 'https' }), at('/'), pub, 'cloudflare'), `${pub}/`, 'and only from this computer behind Cloudflare');
    assert.equal(plainHttpTarget(req('docs.example.edu', { 'x-forwarded-proto': 'https' }, '127.0.0.1'), at('/'), pub, 'cloudflare'), '');
    assert.equal(plainHttpTarget(req('docs.example.edu', { 'x-forwarded-proto': 'http' }, '127.0.0.1'), at('/a?b=1'), pub, 'cloudflare'), `${pub}/a?b=1`, 'the proxy says plain http');
    assert.equal(plainHttpTarget(req('docs.example.edu', {}, '127.0.0.1'), at('/'), pub, false), '', 'the public name with no word from a proxy: no loop');
    assert.equal(plainHttpTarget(req('localhost', { 'x-forwarded-host': lan }, '127.0.0.1'), at('/'), pub, 'cloudflare'), `${pub}/`, 'the address the proxy was asked for');
    for (const target of [
      plainHttpTarget(req('evil.example', { 'x-forwarded-host': 'evil.example' }), at('//evil.example/x'), pub, true),
      plainHttpTarget(req('evil.example'), at('/.//evil.example/x'), pub, false),
    ]) assert.ok(target.startsWith(`${pub}/`) && new URL(target).host === 'docs.example.edu', target);
  });

  await check('history: the overview advises moving the seal key out of the private folder only while it is there', () => withTemp(async (dir) => {
    const s = auditStore(dir);
    assert.equal(s.auditKeyInPrivateFolder(), false, 'no key yet');
    quiet(() => s.audit({ action: 'settings_saved', name: 'x' }));
    assert.equal(s.auditKeyInPrivateFolder(), true, 'made in secrets.env');
    const key = process.env.SCX_AUDIT_KEY;
    const fromServer = (fileValues) => createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(['SCX_AUDIT_KEY']), fileValues } });
    assert.equal(fromServer({}).auditKeyInPrivateFolder(), false, 'set in the server environment');
    assert.equal(fromServer({ SCX_AUDIT_KEY: key }).auditKeyInPrivateFolder(), true, 'a copy still in secrets.env');
  }));

  await check('university pages: a picture no page uses any more is removed after a day, used ones stay', () => withTemp(async (dir) => {
    const sitePages = createSitePages(dir);
    const facultySites = createFacultySites(dir);
    const settings = { get: () => ({ sitePages: { slides: [{ file: 'cccccccccccccccccccc.webp' }] }, landing: {} }) };
    const media = createSiteMedia({ sitePages, facultySites, settings });
    const used = sitePages.saveMedia(Buffer.from('used'), 'webp').file;
    const lonely = sitePages.saveMedia(Buffer.from('lonely'), 'webp').file;
    const fresh = sitePages.saveMedia(Buffer.from('fresh'), 'webp').file;
    fs.writeFileSync(path.join(dir, 'media', 'cccccccccccccccccccc.webp'), 'slide');
    sitePages.save({ slug: '7', title: 'x', blocks: [{ type: 'image', title: '', image: used, caption: '' }] });
    const day = Date.now() - 2 * 24 * 3600 * 1000;
    for (const f of [used, lonely, 'cccccccccccccccccccc.webp']) fs.utimesSync(path.join(dir, 'media', f), new Date(day), new Date(day));
    assert.equal(media.sweep(), 1);
    assert.ok(!sitePages.hasMedia(lonely), 'the file no page uses is gone');
    assert.ok(sitePages.hasMedia(used) && sitePages.hasMedia(fresh) && sitePages.hasMedia('cccccccccccccccccccc.webp'), 'used, slide and just-uploaded files stay');
  }));

  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-http-'));
  const privateDir = path.join(tmp, 'private');
  const siteDir = path.join(tmp, 'site');
  fs.mkdirSync(privateDir, { recursive: true });
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({
    network: { allowlist: [{ address: '203.0.113.0/24' }], adminOnlyFromAllowlist: true },
    security: { rateLimits: { api: { perAddress: 40 } } },
  }));
  const env = { ...process.env };
  delete env.SCX_AUDIT_KEY;
  delete env.SCX_PUBLIC_URL;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: siteDir,
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_TWO_FACTOR_ROLES: '', SCX_TRUST_PROXY: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });

  function client(address) {
    const jar = new Map();
    return async function call(method, url, { body, raw = false, headers = {}, octet = null } = {}) {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(base + url, {
        method,
        redirect: 'manual',
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(octet ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(octet) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          'X-Forwarded-For': address,
          ...headers,
        },
        body: body !== undefined ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
      });
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(';');
        const i = pair.indexOf('=');
        if (pair.slice(i + 1)) jar.set(pair.slice(0, i), pair.slice(i + 1));
        else jar.delete(pair.slice(0, i));
      }
      const type = res.headers.get('content-type') || '';
      const data = raw ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
      return { status: res.status, headers: res.headers, data };
    };
  }
  const auditLines = () => fs.readFileSync(path.join(privateDir, 'admin-audit.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  try {
    await waitForServer(server, port, () => out);
    const admin = client('203.0.113.5');
    let signIn;

    await check('https: with no https address, cookies are not https-only and there is no HSTS', async () => {
      signIn = await admin('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
      assert.equal(signIn.status, 200, JSON.stringify(signIn.data));
      assert.ok(!/;\s*Secure/i.test(signIn.headers.get('set-cookie')), signIn.headers.get('set-cookie'));
      assert.equal(signIn.headers.get('strict-transport-security'), null);
    });

    await check('history: strangers flooding a locked back office hit the request limit and fill one line', async () => {
      const stranger = client('192.0.2.77');
      const statuses = [];
      for (let i = 0; i < 70; i++) statuses.push((await stranger('POST', `/api/admin/secrets/${'a'.repeat(3000)}/delete`, { body: {} })).status);
      assert.deepEqual([...new Set(statuses.slice(0, 40))], [401]);
      assert.deepEqual([...new Set(statuses.slice(40))], [429], 'the limit applies before the lock');
      for (let i = 1; i < 30; i++) await client(`2001:db8:7:8::${i.toString(16)}`)('GET', '/api/admin/overview');
      const denied = auditLines().filter((e) => e.action === 'access_denied');
      assert.equal(denied.filter((e) => e.ip === '192.0.2.77').length, 0, JSON.stringify(denied.map((e) => e.ip)));
      assert.equal(denied.filter((e) => String(e.ip).startsWith('2001:db8:7:8:')).length, 0, 'signed-out strangers get 401 before the address lock');
      assert.ok(denied.every((e) => e.name.length < 160), 'the path is cut short');
      const audit = (await admin('GET', '/api/admin/audit')).data;
      assert.equal(audit.integrity.ok, true, JSON.stringify(audit.integrity));
      assert.ok(audit.integrity.sealed > 0 && audit.integrity.sealed === audit.integrity.chained, 'every line is sealed');
      assert.ok(!audit.entries.some((e) => e.action === 'access_denied'), 'no stranger line reaches the history');
      assert.ok(!fs.readFileSync(path.join(privateDir, 'admin-audit.log'), 'utf8').includes('a'.repeat(200)));
    });

    await check('history: the overview says the history is broken once its end is cut', async () => {
      const file = path.join(privateDir, 'admin-audit.log');
      const text = fs.readFileSync(file, 'utf8');
      const lines = text.trim().split('\n');
      fs.writeFileSync(file, `${lines.slice(0, -1).join('\n')}\n`);
      const o = (await admin('GET', '/api/admin/overview')).data;
      assert.equal(o.checks.historyIntact, false);
      assert.equal(o.auditKeyInPrivateFolder, true, 'the key was made in the private folder');
      fs.writeFileSync(file, text);
      assert.equal((await admin('GET', '/api/admin/overview')).data.checks.historyIntact, true);
    });

    let code = '';
    await check('university pages: a faculty page or home page not published yet is for editors only and never cached', async () => {
      const added = await admin('POST', '/api/site/faculties', { body: { code: 'science', faculty: { th: 'คณะวิทยาศาสตร์', en: 'Science' } } });
      assert.equal(added.status, 200, JSON.stringify(added.data));
      code = added.data.site.code;
      const visitor = client('198.51.100.20');
      assert.equal((await visitor('GET', `/edu/${code}/`)).status, 404);
      const preview = await admin('GET', `/edu/${code}/`);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get('cache-control'), 'private, no-store');

      const home = await admin('POST', '/api/site/pages', { body: { slug: 'index', title: { en: 'หน้าแรกฉบับร่าง', th: 'หน้าแรกฉบับร่าง' }, summary: '', blocks: [{ type: 'text', title: '', body: 'ยังไม่เสร็จ' }], published: false } });
      assert.equal(home.status, 200, JSON.stringify(home.data));
      assert.equal((await visitor('GET', '/edu/')).status, 404, 'a draft home page is not open to everyone');
      assert.ok(!(await visitor('GET', '/sitemap.xml')).data.includes('/edu/</loc>'), 'nor listed for search engines');
      const own = await admin('GET', '/edu/');
      assert.equal(own.status, 200);
      assert.match(own.data, /หน้าแรกฉบับร่าง/);
      assert.equal(own.headers.get('cache-control'), 'private, no-store');
      assert.equal((await admin('POST', '/api/site/pages', { body: { original: 'index', title: { en: 'Home', th: 'หน้าแรก' }, summary: '', blocks: [], published: true } })).status, 200);
      const open = await visitor('GET', '/edu/');
      assert.equal(open.status, 200);
      assert.equal(open.headers.get('cache-control'), 'no-cache');
    });

    await check('university pages: files of a deleted post or a removed picture are no longer served and are removed', async () => {
      const visitor = client('198.51.100.21');
      const pic = await admin('POST', '/api/site/media/image', { body: await files.makeWebp(40, 30), octet: 'p.webp' });
      assert.equal(pic.status, 200, JSON.stringify(pic.data));
      const pdf = await admin('POST', '/api/site/media/file', { body: files.PDF.ok, octet: 'notice.pdf' });
      assert.equal(pdf.status, 200, JSON.stringify(pdf.data));
      assert.equal((await visitor('GET', pic.data.url)).status, 404, 'uploaded but on no page yet: not for everyone');
      const mine = await admin('GET', pic.data.url, { raw: true });
      assert.equal(mine.status, 200, 'the editor sees it in the editor');
      assert.equal(mine.headers.get('cache-control'), 'private, no-store');
      const post = (blocks, attachments = []) => ({ title: { en: 'Notice', th: 'ประกาศ' }, summary: '', categories: '', blocks, attachments, cover: '', published: true, pinned: false });
      const a = await admin('POST', '/api/site/pages', { body: post([{ type: 'image', title: '', image: pic.data.file, caption: '' }], [{ file: pdf.data.file, name: 'notice.pdf', size: pdf.data.size }]) });
      const b = await admin('POST', '/api/site/pages', { body: post([{ type: 'image', title: '', image: pic.data.file, caption: '' }]) });
      assert.equal(a.status, 200, JSON.stringify(a.data));
      const shown = await visitor('GET', pdf.data.url, { raw: true });
      assert.equal(shown.status, 200);
      assert.equal(shown.headers.get('cache-control'), 'public, max-age=300, must-revalidate', 'a CDN asks again within five minutes');
      const etag = shown.headers.get('etag');
      const modified = shown.headers.get('last-modified');
      assert.ok(etag && modified, 'with a tag and a date to ask with');
      for (const headers of [{ 'If-None-Match': etag }, { 'If-Modified-Since': modified }]) {
        const again = await visitor('GET', pdf.data.url, { headers });
        assert.equal(again.status, 304, JSON.stringify(headers));
        assert.equal(again.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
      }
      assert.equal((await visitor('GET', pdf.data.url, { raw: true, headers: { Range: 'bytes=0-3', 'If-Range': modified } })).status, 206);
      assert.equal((await visitor('GET', pdf.data.url, { raw: true, headers: { Range: 'bytes=0-3', 'If-Range': 'Mon, 01 Jan 2001 00:00:00 GMT' } })).status, 200, 'a changed file is sent whole');
      assert.equal((await admin('POST', `/api/site/pages/${a.data.page.slug}/delete`, { body: {} })).status, 200);
      assert.equal((await visitor('GET', pdf.data.url)).status, 404, 'the deleted post\'s file');
      const asked = await visitor('GET', pdf.data.url, { headers: { 'If-None-Match': etag } });
      assert.equal(asked.status, 404, 'a cache asking again hears it is gone');
      assert.equal(asked.headers.get('cache-control'), 'no-store');
      assert.ok(!fs.existsSync(path.join(siteDir, 'media', pdf.data.file)), 'and it is removed');
      assert.equal((await visitor('GET', pic.data.url)).status, 200, 'a picture another post still uses stays');
      assert.equal((await admin('POST', '/api/site/pages', { body: { ...post([]), original: b.data.page.slug } })).status, 200);
      assert.equal((await visitor('GET', pic.data.url)).status, 404, 'taken off the last page that used it');
      assert.ok(!fs.existsSync(path.join(siteDir, 'media', pic.data.file)));

      const fpic = await admin('POST', `/api/site/faculties/${code}/media/image`, { body: await files.makeWebp(30, 20), octet: 'f.webp' });
      assert.equal(fpic.status, 200, JSON.stringify(fpic.data));
      const current = (await admin('GET', `/api/site/faculties/${code}`)).data.site;
      const withPic = await admin('POST', `/api/site/faculties/${code}`, { body: { ...current, published: true, blocks: [{ type: 'image', title: '', image: fpic.data.file, caption: '' }] } });
      assert.equal(withPic.status, 200, JSON.stringify(withPic.data));
      assert.equal((await visitor('GET', fpic.data.url)).status, 200);
      assert.equal((await admin('POST', `/api/site/faculties/${code}`, { body: { ...current, published: true, blocks: [] } })).status, 200);
      assert.equal((await visitor('GET', fpic.data.url)).status, 404, 'a faculty picture taken off its site');
      assert.ok(!fs.existsSync(path.join(siteDir, 'faculties', code, 'media', fpic.data.file)));
    });

    await check('university pages: pictures of draft posts and unpublished faculty sites are served only to editors until published', async () => {
      const visitor = client('198.51.100.23');
      const pic = await admin('POST', '/api/site/media/image', { body: await files.makeWebp(41, 31), octet: 'd.webp' });
      assert.equal(pic.status, 200, JSON.stringify(pic.data));
      const post = (published) => ({ title: { en: 'Draft', th: 'ร่าง' }, summary: '', categories: '', blocks: [{ type: 'image', title: '', image: pic.data.file, caption: '' }], attachments: [], cover: '', published, pinned: false });
      const draft = await admin('POST', '/api/site/pages', { body: post(false) });
      assert.equal(draft.status, 200, JSON.stringify(draft.data));
      assert.equal((await visitor('GET', pic.data.url)).status, 404, 'a draft post picture is not public');
      const mine = await admin('GET', pic.data.url, { raw: true });
      assert.equal(mine.status, 200);
      assert.equal(mine.headers.get('cache-control'), 'private, no-store');
      assert.equal((await admin('POST', '/api/site/pages', { body: { ...post(true), original: draft.data.page.slug } })).status, 200);
      assert.equal((await visitor('GET', pic.data.url)).status, 200, 'published');
      assert.equal((await admin('POST', '/api/site/pages', { body: { ...post(false), original: draft.data.page.slug } })).status, 200);
      assert.equal((await visitor('GET', pic.data.url)).status, 404, 'back to a draft');

      const fpic = await admin('POST', `/api/site/faculties/${code}/media/image`, { body: await files.makeWebp(31, 21), octet: 'g.webp' });
      assert.equal(fpic.status, 200, JSON.stringify(fpic.data));
      const current = (await admin('GET', `/api/site/faculties/${code}`)).data.site;
      const site = (published) => ({ ...current, published, blocks: [{ type: 'image', title: '', image: fpic.data.file, caption: '' }] });
      assert.equal((await admin('POST', `/api/site/faculties/${code}`, { body: site(false) })).status, 200);
      assert.equal((await visitor('GET', fpic.data.url)).status, 404, 'an unpublished faculty site picture is not public');
      assert.equal((await admin('GET', fpic.data.url, { raw: true })).status, 200);
      assert.equal((await admin('POST', `/api/site/faculties/${code}`, { body: site(true) })).status, 200);
      assert.equal((await visitor('GET', fpic.data.url)).status, 200, 'published');
      assert.equal((await admin('POST', `/api/site/faculties/${code}`, { body: { ...current, published: true, blocks: [] } })).status, 200);
    });

    await check('https: an https address set in the back office turns on https-only cookies and HSTS at once', async () => {
      const now = (await admin('GET', '/api/admin/settings')).data.settings;
      assert.equal((await admin('POST', '/api/admin/settings', { body: { settings: { ...now, site: { publicUrl: 'http://localhost:3000' } }, password: 'scholaryx-admin' } })).status, 200);
      assert.equal((await admin('GET', '/api/admin/overview')).data.checks.siteAddress, false, 'an http address is not https');
      const saved = await admin('POST', '/api/admin/settings', { body: { settings: { ...now, site: { publicUrl: 'https://docs.example.edu' } }, password: 'scholaryx-admin' } });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal((await admin('GET', '/api/admin/overview')).status, 401, 'the plain-name session cookie no longer counts');
      const token = /scx_sid=([^;]+)/.exec(signIn.headers.get('set-cookie'))[1];
      const hostCookie = { Cookie: `__Host-scx_sid=${token}` };
      const next = await admin('GET', '/api/admin/overview', { headers: hostCookie });
      assert.equal(next.status, 200, 'the same session under the __Host- name');
      assert.match(next.headers.get('strict-transport-security') || '', /max-age=31536000/);
      assert.equal(next.data.checks.siteAddress, true);
      const lang = await client('198.51.100.22')('GET', '/edu/?lang=en');
      assert.match(lang.headers.get('set-cookie') || '', /scx_lang=en;.*Secure/);
      const out2 = await admin('POST', '/api/auth/logout', { body: {}, headers: hostCookie });
      assert.match(out2.headers.get('set-cookie') || '', /__Host-scx_sid=;.*Secure/);
    });

    await check('https: pages opened over plain http by another address move to the https address, the API says why', async () => {
      const raw = (method, url, headers = {}) => new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
        });
        r.on('error', reject);
        r.end(headers['Content-Type'] ? '{}' : undefined);
      });
      const lan = { Host: '192.168.1.20:3000' };
      for (const method of ['GET', 'HEAD']) {
        const page = await raw(method, '/edu/?lang=en', lan);
        assert.equal(page.status, 308, method);
        assert.equal(page.headers.location, 'https://docs.example.edu/edu/?lang=en');
        assert.equal(page.headers['cache-control'], 'no-store');
      }
      assert.equal((await raw('GET', '/css/base/reset.css', lan)).headers.location, 'https://docs.example.edu/css/base/reset.css');
      assert.equal((await raw('GET', '//evil.example/x', { Host: 'evil.example' })).headers.location, 'https://docs.example.edu/x');
      assert.equal((await raw('GET', '/', { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' })).headers.location, 'https://docs.example.edu/');
      const api = await raw('GET', '/api/me', lan);
      assert.equal(api.status, 403);
      assert.equal(JSON.parse(api.data).error, 'use_https');
      const write = await raw('POST', '/api/auth/login', { ...lan, 'Content-Type': 'application/json' });
      assert.equal(JSON.parse(write.data).error, 'use_https', 'sign-in is refused with words, not a cookie the browser drops');
      const form = await raw('POST', '/contact', { ...lan, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' });
      assert.equal(form.status, 403);
      assert.match(form.data, /https/);
      assert.equal((await raw('GET', '/edu/', { Host: `localhost:${port}` })).status, 200, 'this computer keeps working');
      assert.equal((await raw('GET', '/edu/', { ...lan, 'X-Forwarded-Proto': 'https' })).status, 200, 'https at the proxy');
      assert.equal((await raw('GET', '/edu/', { Host: 'docs.example.edu' })).status, 200, 'the public name itself: no loop');
      assert.equal((await raw('GET', '/edu/', { Host: 'docs.example.edu', 'X-Forwarded-Proto': 'http' })).status, 308, 'the proxy says plain http');
    });
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { httpSafetyChecks };
