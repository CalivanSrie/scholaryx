'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const ROLES = {
  anon: null,
  student: ['64000001', 'scholaryx-demo'],
  teacher: ['teacher-001', 'scholaryx-teacher'],
  staff: ['staff-001', 'scholaryx-staff'],
  admin: ['admin', 'scholaryx-admin'],
};
const PUBLIC_PAGES = ['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/sitemap', '/edu/', '/privacy-notice', '/apply', '/verify', '/login', '/forgot', '/site-mode'];

function pagesOf(root) {
  const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const start = src.indexOf('const PAGES = {');
  const block = src.slice(start, src.indexOf('\n};', start));
  return [...new Set([...block.matchAll(/^\s*'(\/[^']*)':/gm)].map((m) => m[1]).filter((p) => !p.includes(':')).concat(PUBLIC_PAGES))];
}

async function startSite(root, mode) {
  const { testPort, waitForServer } = require(path.join(root, 'scripts', 'lib', 'ports'));
  const { useSampleConfig, SAMPLE_SEED } = require(path.join(root, 'scripts', 'lib', 'fixtures'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-perf2-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true }, sitePages: { enabled: true }, features: { admissions: true } }), { mode: 0o600 });
  const formsDir = path.join(tmp, 'forms');
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), formsDir, { recursive: true });
  const port = await testPort();
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
    SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: privateDir,
    SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: formsDir, SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
    SCX_SITE_MODE_LOCK: mode, SCX_FEATURES_OFF: '',
    SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json'), SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url'),
  };
  for (const name of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_DB_SSL']) delete env[name];
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    await waitForServer(child, port, () => log);
  } catch (err) {
    await stop();
    throw err;
  }
  const base = `http://127.0.0.1:${port}`;
  const cookieOf = async (role) => {
    if (!ROLES[role]) return '';
    const [identifier, password] = ROLES[role];
    const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ identifier, password }) });
    assert.equal(res.status, 200, `${role} signs in`);
    return res.headers.getSetCookie().find((l) => /^scx_(demo_)?sid=/.test(l)).split(';')[0];
  };
  return { base, port, stop, cookieOf };
}

function raw(port, url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { 'User-Agent': 'node', ...headers } }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const INLINE_STYLE = /<style\b|\sstyle\s*=/i;
const OTHER_HOST = /\b(?:https?:)?\/\/(?!127\.0\.0\.1)[a-z0-9.-]+\.[a-z]{2,}/i;

function cspProblems(csp) {
  const out = [];
  if (!csp) return ['no policy'];
  if (/'unsafe-inline'|'unsafe-eval'|'sha(256|384|512)-|'nonce-/.test(csp)) out.push('inline allowance');
  for (const part of csp.split(';').map((s) => s.trim()).filter(Boolean)) {
    const [name, ...values] = part.split(/\s+/);
    if (part === 'report-uri /csp-report') continue;
    for (const v of values) if (!/^'[a-z-]+'$/.test(v) && !['data:', 'blob:'].includes(v)) out.push(`${name} ${v}`);
  }
  return out;
}

async function s13bPerf2Checks({ check, root }) {
  const site = await startSite(root, 'real');
  const seen = [];
  try {
    const cookies = {};
    for (const role of Object.keys(ROLES)) cookies[role] = await site.cookieOf(role);
    for (const url of pagesOf(root)) {
      for (const role of Object.keys(ROLES)) {
        const res = await fetch(site.base + url, { redirect: 'manual', headers: { Accept: 'text/html', Cookie: [cookies[role], 'scx_lang=th'].filter(Boolean).join('; ') } });
        const html = await res.text();
        if (res.status === 200) seen.push({ url, role, html, csp: res.headers.get('content-security-policy') });
      }
    }

    await check('s13b perf2: no page, signed out or in with any role, holds an inline style (a style attribute or a <style> block) that the page rules would block', () => {
      assert.ok(seen.length > 150, `${seen.length} pages opened`);
      for (const p of ['/', '/news', '/programs', '/contact', '/qa', '/feedback', '/sitemap', '/privacy-notice', '/apply', '/verify', '/login', '/grades', '/console', '/staff', '/teacher']) assert.ok(seen.some((s) => s.url === p), `${p} was opened`);
      const bad = seen.filter((s) => INLINE_STYLE.test(s.html)).map((s) => `${s.url} (${s.role}): ${s.html.match(INLINE_STYLE)[0]}`);
      assert.deepEqual(bad, []);
    });

    await check('s13b perf2: every page\'s policy allows only this site (no Google Fonts or other outside host, no inline allowance), and no page loads a style sheet, script, font, picture or frame from another site', () => {
      const badCsp = seen.map((s) => [s, cspProblems(s.csp)]).filter(([, p]) => p.length).map(([s, p]) => `${s.url} (${s.role}): ${p.join(', ')}`);
      assert.deepEqual(badCsp, []);
      const loads = [];
      for (const s of seen) {
        assert.doesNotMatch(s.html, /fonts\.googleapis\.com|fonts\.gstatic\.com/, `${s.url} names Google Fonts`);
        for (const m of s.html.matchAll(/<(link|script|img|iframe|source|video|audio)\b[^>]*\s(?:href|src)="([^"]+)"/gi)) {
          if (m[1].toLowerCase() === 'link' && !/rel="(?:stylesheet|preload|modulepreload|icon|manifest|preconnect|dns-prefetch)"/.test(m[0])) continue;
          if (OTHER_HOST.test(m[2])) loads.push(`${s.url} (${s.role}): ${m[2]}`);
        }
      }
      assert.deepEqual(loads, []);
      const { applySecurityHeaders } = require(path.join(root, 'server', 'lib', 'security.js'));
      const headers = {};
      applySecurityHeaders({ setHeader: (k, v) => { headers[k] = v; } }, { secureCookies: false });
      assert.deepEqual(cspProblems(headers['Content-Security-Policy']), []);
      for (const dir of ['js', 'css']) {
        for (const file of fs.readdirSync(path.join(root, 'public', dir), { recursive: true }).filter((f) => /\.(js|css)$/.test(f))) {
          const src = fs.readFileSync(path.join(root, 'public', dir, file), 'utf8');
          assert.doesNotMatch(src, /https?:\/\/fonts\.(googleapis|gstatic)\.com|@import\s+url\(\s*['"]?https?:/, `${dir}/${file}`);
          if (dir === 'js') assert.doesNotMatch(src, /setAttribute\(\s*['"]style['"]|createElement\(\s*['"]style['"]|<style\b|\sstyle="/, `${dir}/${file} makes a style the page rules block`);
        }
      }
    });

    await check('s13b perf2: style sheets are linked at an address that names their content and are kept a year, so a second page asks the server for none of them; an old or missing name is checked again each time', async () => {
      const page = seen.find((s) => s.url === '/login' && s.role === 'anon');
      const sheets = [...page.html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]).filter((h) => h.startsWith('/css/'));
      assert.ok(sheets.length >= 5, sheets.join(' '));
      for (const href of sheets) {
        const m = /^(\/css\/[a-z0-9/_-]+\.css)\?v=([A-Za-z0-9_-]{16})$/.exec(href);
        assert.ok(m, `${href} carries its version`);
        const file = path.join(root, 'public', m[1]);
        assert.equal(m[2], crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64url').slice(0, 16), `${href} names this content`);
        const got = await raw(site.port, href);
        assert.equal(got.status, 200);
        assert.equal(got.headers['cache-control'], 'public, max-age=31536000, immutable', href);
        assert.equal(got.body.toString('utf8'), fs.readFileSync(file, 'utf8'));
      }
      const loader = /<script type="module" src="(\/js\/core\/lazy\.js\?page=login&amp;v=([A-Za-z0-9_-]{16}))"/.exec(page.html);
      assert.ok(loader, 'the page loader carries its version too');
      assert.equal(loader[2], crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'public', 'js', 'core', 'lazy.js'))).digest('base64url').slice(0, 16));
      assert.equal((await raw(site.port, loader[1].replace('&amp;', '&'))).headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal((await raw(site.port, '/js/core/lazy.js?page=login')).headers['cache-control'], 'no-cache', 'the modules it loads keep their plain addresses and are checked each time');
      for (const s of seen) assert.doesNotMatch(s.html, /lazy\.js\?page=[a-z-]+"/, `${s.url} (${s.role}) loader without version`);
      const plain = sheets[0].split('?')[0];
      for (const other of [plain, `${plain}?v=AAAAAAAAAAAAAAAA`]) assert.equal((await raw(site.port, other)).headers['cache-control'], 'no-cache', other);
      for (const s of seen) {
        const unversioned = [...s.html.matchAll(/<link rel="stylesheet" href="(\/css\/[^"?]+)">/g)].map((x) => x[1]);
        assert.deepEqual(unversioned, [], `${s.url} (${s.role})`);
      }
      const { withAssetVersions, versionOf, isCurrentVersion } = require(path.join(root, 'server', 'lib', 'asset-version.js'));
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-css-'));
      try {
        fs.mkdirSync(path.join(dir, 'css'));
        const f = path.join(dir, 'css', 'a.css');
        fs.writeFileSync(f, 'a{color:red}');
        const v1 = versionOf(f);
        const tagged = withAssetVersions('<link rel="stylesheet" href="/css/a.css">\n<link rel="stylesheet" href="/css/missing.css">', dir);
        assert.equal(tagged, `<link rel="stylesheet" href="/css/a.css?v=${v1}">\n<link rel="stylesheet" href="/css/missing.css">`);
        assert.equal(isCurrentVersion(f, `v=${v1}`), true);
        fs.writeFileSync(f, 'a{color:blue;}');
        assert.notEqual(versionOf(f), v1, 'a changed file gets a new name');
        assert.equal(isCurrentVersion(f, `v=${v1}`), false, 'and the old name is no longer kept a year');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await check('s13b perf2: pages and API answers are sent compressed (brotli, else gzip) when the browser accepts it, and unchanged when it does not', async () => {
      const admin = await site.cookieOf('admin');
      for (const [url, cookie, type] of [['/', '', 'text/html'], ['/login', '', 'text/html'], ['/console', admin, 'text/html'], ['/api/me', admin, 'application/json'], ['/api/admin/overview', admin, 'application/json']]) {
        const plain = await raw(site.port, url, { Accept: type, Cookie: cookie });
        assert.equal(plain.status, 200, url);
        assert.equal(plain.headers['content-encoding'], undefined, url);
        assert.match(String(plain.headers.vary), /Accept-Encoding/, url);
        const br = await raw(site.port, url, { Accept: type, Cookie: cookie, 'Accept-Encoding': 'gzip, br' });
        assert.equal(br.headers['content-encoding'], 'br', url);
        assert.equal(Number(br.headers['content-length']), br.body.length, url);
        const text = zlib.brotliDecompressSync(br.body).toString('utf8');
        assert.ok(br.body.length < text.length / 2, `${url}: ${br.body.length} of ${text.length} bytes`);
        if (type === 'text/html') assert.match(text, /^<!doctype html>/i, url);
        else assert.deepEqual(Object.keys(JSON.parse(text)).sort(), Object.keys(JSON.parse(plain.body.toString('utf8'))).sort(), url);
        const gz = await raw(site.port, url, { Accept: type, Cookie: cookie, 'Accept-Encoding': 'gzip' });
        assert.equal(gz.headers['content-encoding'], 'gzip', url);
        assert.ok(zlib.gunzipSync(gz.body).length > 0);
        const head = await raw(site.port, url, { Accept: type, Cookie: cookie, 'Accept-Encoding': 'br' }, 'HEAD');
        assert.equal(head.body.length, 0, `${url} HEAD`);
      }
    });

    await check('s13b perf2: the grades, home, teacher, registration and calendar pages ask for their own data in the page itself, side by side with the scripts, instead of after them; /grades also asks for its plan and term scores side by side', async () => {
      const student = await site.cookieOf('student');
      const teacher = await site.cookieOf('teacher');
      const preloads = async (url, cookie) => {
        const html = await (await fetch(site.base + url, { headers: { Accept: 'text/html', Cookie: `${cookie}; scx_lang=th` } })).text();
        return [...html.matchAll(/<link rel="preload" href="([^"]+)" as="fetch" crossorigin>/g)].map((m) => m[1].replace(/&amp;/g, '&')).filter((h) => h.startsWith('/api/'));
      };
      assert.deepEqual(await preloads('/grades', student), ['/api/branding', '/api/me', '/api/grades/me', '/api/grades/me/plan']);
      assert.deepEqual(await preloads('/home', student), ['/api/branding', '/api/me', '/api/home']);
      assert.deepEqual(await preloads('/registration', student), ['/api/branding', '/api/me', '/api/registration/me']);
      assert.deepEqual(await preloads('/calendar-links', student), ['/api/branding', '/api/me', '/api/calendar/feeds']);
      assert.deepEqual(await preloads('/teacher', teacher), ['/api/branding', '/api/me', '/api/home', '/api/teacher/requests?state=waiting']);
      assert.deepEqual(await preloads('/status', student), ['/api/branding', '/api/me']);
      for (const href of ['/api/grades/me', '/api/grades/me/plan', '/api/home', '/api/registration/me', '/api/calendar/feeds']) {
        assert.equal((await fetch(site.base + href, { headers: { Cookie: student } })).status, 200, `${href} answers the student`);
      }
      const { withEarlyData } = require(path.join(root, 'server', 'lib', 'first-paint.js'));
      const shell = '<head>\n  <script type="module" src="/js/core/lazy.js?page=x"></script>';
      const made = withEarlyData(shell, { fetches: ['/api/me', '/api/admin/secrets', '/api/grades/me', 'https://example.org/x', '/api/me'] });
      assert.deepEqual([...made.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['/api/me', '/api/grades/me'], 'only known addresses, each once');
      const grades = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'grades.js'), 'utf8');
      const load = grades.slice(grades.indexOf('async function load('));
      assert.ok(load.indexOf("api('/grades/me/plan')") >= 0 && load.indexOf("api('/grades/me/plan')") < load.indexOf("await api('/grades/me')"), 'the plan is asked for before the grades answer arrives');
      const scores = grades.slice(grades.indexOf('async function drawScores('), grades.indexOf('async function', grades.indexOf('async function drawScores(') + 10));
      assert.match(scores, /Promise\.all\(termIds\.map\(/, 'the term scores are asked for together');
      assert.doesNotMatch(scores, /for \(const termId of termIds\)/);
      const assist = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assistance.js'), 'utf8');
      assert.match(assist, /await Promise\.all\(\[api\('\/assistance\/me'\), api\('\/assistance\/me\/views'\)\]\)/);
    });
  } finally {
    await site.stop();
  }

  await check('s13b perf2: on the demo site the front page and sign-in page also hold no inline style, allow only this site, and link the demo notice\'s style sheet by its versioned address', async () => {
    const demo = await startSite(root, 'demo');
    try {
      for (const url of ['/', '/login', '/news', '/privacy-notice']) {
        const res = await fetch(demo.base + url, { headers: { Accept: 'text/html', Cookie: 'scx_lang=th' } });
        const html = await res.text();
        if (res.status !== 200) continue;
        assert.doesNotMatch(html, INLINE_STYLE, url);
        assert.deepEqual(cspProblems(res.headers.get('content-security-policy')), [], url);
        assert.match(html, /<link rel="stylesheet" href="\/css\/components\/demo-banner\.css\?v=[A-Za-z0-9_-]{16}">/, url);
      }
    } finally {
      await demo.stop();
    }
  });

  await check('s13b perf2: the bell\'s notifications ask every source at the same time, and the list is the same, in the same order, as when they were asked one after another', async () => {
    const { register } = require(path.join(root, 'server', 'api', 'notifications.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-notes-'));
    try {
      const routes = {};
      const steps = [];
      let release;
      const gate = new Promise((r) => { release = r; });
      const now = Date.now();
      const at = (min) => new Date(now - min * 60000).toISOString();
      const source = (name, items) => async () => {
        steps.push(`${name} asked`);
        if (steps.length === 3) release();
        await Promise.race([gate, new Promise((r) => setTimeout(r, 300))]);
        steps.push(`${name} answered`);
        if (name === 'broken') throw new Error('down');
        return items;
      };
      register((method, url, fn) => { routes[`${method} ${url}`] = fn; }, {
        db: {},
        settings: { privateDir: dir },
        access: { can: () => false },
        features: { on: () => false },
        noticeSources: [
          source('a', [{ kind: 'x', at: at(5), id: 'a1' }, { kind: 'x', at: at(1), id: 'a2' }]),
          source('broken', []),
          source('b', [{ kind: 'x', at: at(5), id: 'b1' }, { kind: 'x', at: at(3), id: 'b2' }]),
        ],
      });
      const err = console.error;
      console.error = () => {};
      let got;
      try {
        got = await routes['GET /api/notifications']({ user: { id: 'u-perf2' } });
      } finally {
        console.error = err;
      }
      assert.deepEqual(steps.slice(0, 3), ['a asked', 'broken asked', 'b asked'], `every source was asked before any answered: ${steps.join(', ')}`);
      assert.deepEqual(got.items.map((n) => n.id), ['a2', 'b2', 'a1', 'b1'], 'newest first; equal times keep the order of their sources');
      assert.equal(got.unread, 4);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('s13b perf2: the back office\'s list of approval flows reads every saved flow at once instead of once per kind of case, with the same answer', async () => {
    const { createEngine } = require(path.join(root, 'server', 'lib', 'workflow', 'engine.js'));
    const step = (id) => ({ id, name: { en: 'Office', th: 'สำนักงาน' }, mode: 'any', approvers: [{ kind: 'permission', permission: 'admin.settings' }] });
    const saved = [{ type: 'perfx.two', steps: [step('office'), step('dean')], updatedAt: '2026-12-01T00:00:00.000Z', updatedBy: 'Admin' }];
    const calls = { one: 0, all: 0 };
    const base = {
      createCase: async () => null, getCase: async () => null, updateCase: async () => null, listCases: async () => [],
      getWorkflowFlow: async (type) => {
        calls.one += 1;
        const f = saved.find((x) => x.type === type);
        return f ? JSON.parse(JSON.stringify(f)) : null;
      },
      saveWorkflowFlow: async (f) => f, listDelegations: async () => [], createDelegation: async () => null, deleteDelegation: async () => false,
    };
    const listing = { ...base, listWorkflowFlows: async () => { calls.all += 1; return JSON.parse(JSON.stringify(saved)); } };
    const access = { is: {}, can: () => true, role: () => null, roles: () => [] };
    const make = (db) => {
      const engine = createEngine({ db, access, types: new Map(), log: { warn() {} } });
      for (const t of ['perfx.one', 'perfx.two', 'perfx.three']) engine.registerType(t, { name: { en: t, th: t }, defaultSteps: [step('office')] });
      return engine;
    };
    const fast = await make(listing).typeList();
    assert.equal(calls.all, 1, 'one read of all flows');
    assert.equal(calls.one, 0, 'none per kind of case');
    const slow = await make(base).typeList();
    assert.equal(calls.one, 3, 'without the list method each kind is read on its own, as before');
    assert.deepEqual(fast, slow);
    assert.equal(fast.find((x) => x.type === 'perfx.two').custom, true);
    const { createDb } = require(path.join(root, 'server', 'db'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-flows-'));
    const dbs = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require(path.join(root, 'scripts', 'lib', 'fixtures')).SAMPLE_SEED } }, { root }) }];
    const url = process.env.SCX_DB_ADAPTER === 'postgres' ? process.env.SCX_DB_URL : '';
    if (url) dbs.push({ name: 'postgres', db: await require(path.join(root, 'server', 'db', 'adapters', 'postgres'))({ url }) });
    const tag = `p${Date.now().toString(36)}`;
    try {
      for (const { name, db } of dbs) {
        const types = [`${tag}.one`, `${tag}.two`];
        for (const type of types) await db.saveWorkflowFlow({ type, steps: [step('office')], updatedAt: '2026-12-02T00:00:00.000Z', updatedBy: 'Perf' });
        const all = await db.listWorkflowFlows();
        for (const type of types) assert.deepEqual(all.find((f) => f.type === type), await db.getWorkflowFlow(type), `${name}: ${type}`);
        for (const type of types) await db.saveWorkflowFlow({ type, steps: null, updatedBy: 'Perf' });
      }
    } finally {
      for (const { db } of dbs) if (db.close) await db.close().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('s13b perf2: the change history\'s periodic full check runs in turns outside the request (a console open reads only the new lines), still catches an edited older line, and then answers exactly as a full check does', async () => {
    const { createSettings } = require(path.join(root, 'server', 'lib', 'settings.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-audit-'));
    const keyBefore = process.env.SCX_AUDIT_KEY;
    delete process.env.SCX_AUDIT_KEY;
    const log = console.log;
    const readSync = fs.readSync;
    try {
      const envState = () => ({ dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} });
      console.log = () => {};
      const s = createSettings({ appConfig: {}, envState: envState(), audit: { fullCheckMs: 150 } });
      for (let i = 0; i < 2000; i++) s.audit({ action: 'settings_saved', name: `line ${i} ${'x'.repeat(60)}` });
      console.log = log;
      const file = path.join(dir, 'admin-audit.log');
      const size = fs.statSync(file).size;
      const first = s.verifyAudit();
      assert.deepEqual([first.ok, first.lines], [true, 2000]);
      await new Promise((r) => setTimeout(r, 200));
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines[10] = lines[10].replace('line 10 ', 'line X0 ');
      fs.writeFileSync(file, lines.join('\n'));
      assert.equal(fs.statSync(file).size, size);
      let read = 0;
      fs.readSync = (...args) => {
        const n = readSync(...args);
        read += n;
        return n;
      };
      const due = s.verifyAudit();
      fs.readSync = readSync;
      assert.ok(read < size / 10, `the request read ${read} of ${size} bytes`);
      assert.equal(due.lines, 2000);
      let later = due;
      for (let i = 0; i < 100 && later.ok; i++) {
        await new Promise((r) => setTimeout(r, 20));
        later = s.verifyAudit();
      }
      assert.equal(later.ok, false, 'the edited line is caught once the check in turns ends');
      assert.equal(later.brokenAt, 11);
      const fresh = createSettings({ appConfig: {}, envState: { ...envState(), fileValues: { SCX_AUDIT_KEY: process.env.SCX_AUDIT_KEY } }, audit: { fullCheckMs: 150 } });
      assert.deepEqual(later, fresh.verifyAudit(), 'the same answer as a full check');
    } finally {
      fs.readSync = readSync;
      console.log = log;
      if (keyBefore === undefined) delete process.env.SCX_AUDIT_KEY;
      else process.env.SCX_AUDIT_KEY = keyBefore;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { s13bPerf2Checks };
