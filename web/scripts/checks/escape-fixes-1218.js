'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const SITE_ADDRESS = 'https://uni.example.ac.th';
const ODD_NAME = "Uni $' $& $` App";

function pageParts(root) {
  const lib = (name) => require(path.join(root, 'server', 'lib', name));
  const landingPage = lib('landing-page');
  const { normalizeSettings } = lib('site-pages');
  const { publicView } = lib('landing');
  const messages = lib('messages');
  const contactPages = lib('contact-pages');
  const options = (over = {}) => ({
    view: publicView({}), branding: { appName: 'Scholaryx' }, lang: 'th', dict: {}, origin: '', defaultLang: 'th', year: 2026, query: new URLSearchParams(), ...over,
  });
  const post = (slug, categories) => ({
    slug, title: { th: `ข่าว ${slug}`, en: `News ${slug}` }, summary: { th: '', en: '' }, categories, published: true, pinned: false, blocks: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  });
  return { landingPage, normalizeSettings, messages, contactPages, options, post };
}

function rawGet(port, pathname, host, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers: { Host: host, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function startServer(root) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-escape-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ server: { allowedOrigins: [SITE_ADDRESS] } }));
  const createJson = require(path.join(root, 'server', 'db', 'adapters', 'json'));
  await createJson({ file: dbFile, seed: SAMPLE_SEED }, { root });
  const port = await testPort();
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '',
      SCX_APP_NAME: ODD_NAME,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const stop = () => {
    server.kill();
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      return;
    }
  };
  try {
    await waitForServer(server, port, () => log);
  } catch (err) {
    stop();
    throw err;
  }
  return { port, stop };
}

async function escapeFixChecks({ check, root }) {
  const { landingPage, normalizeSettings, messages, contactPages, options, post } = pageParts(root);
  const site = (over = {}) => normalizeSettings({ enabled: true, ...over });

  await check('escape fixes 1218: page addresses come from a strict Host, and from the listed site addresses when there are any', async () => {
    const at = (host, publicUrl = '', allowed = []) => landingPage.originFor({ headers: { host } }, publicUrl, allowed);
    assert.equal(at('127.0.0.1:3000'), 'http://127.0.0.1:3000');
    assert.equal(at('localhost:8080'), 'http://localhost:8080');
    assert.equal(at('uni.example.ac.th'), 'http://uni.example.ac.th');
    assert.equal(at('[::1]:3000'), 'http://[::1]:3000');
    assert.equal(at('evil.example', 'https://pub.example/'), 'https://pub.example');
    for (const host of ['-bad.example', 'bad-.example', 'a..b', '.', '.example', 'example.', 'x:99999', 'x:0', '999.1.1.1', '1.2.3', '[zz]:80', '[::1', 'a_b.example', 'ex ample', 'evil.example/x', 'evil.example@x', `${'a'.repeat(64)}.example`, '']) {
      assert.equal(at(host), '', `refused: ${JSON.stringify(host)}`);
    }
    assert.equal(at('evil.example', '', [SITE_ADDRESS]), SITE_ADDRESS, 'a made-up Host gives the listed address');
    assert.equal(at('uni.example.ac.th', '', ['http://other.example', SITE_ADDRESS]), SITE_ADDRESS, 'a listed Host gives its own listed address');
    assert.equal(at('-bad', '', [SITE_ADDRESS]), SITE_ADDRESS);
    assert.equal(at('uni.example.ac.th', '', ['javascript:alert(1)', 'not a url']), 'http://uni.example.ac.th', 'only http(s) entries count; with none left the strict Host is used');
    assert.equal(at('-bad', '', ['javascript:alert(1)']), '');
  });

  const s = await startServer(root);
  try {
    await check('escape fixes 1218: the public pages, robots.txt and error pages never print a made-up Host when the site lists its addresses', async () => {
      const evil = `evil.example:${s.port}`;
      const front = await rawGet(s.port, '/', evil, { Accept: 'text/html' });
      assert.equal(front.status, 200, front.body.slice(0, 300));
      assert.ok(!front.body.includes('evil.example'), 'front page');
      assert.match(front.body, new RegExp(`<link rel="canonical" href="${SITE_ADDRESS.replace(/\./g, '\\.')}/"`));
      const robots = await rawGet(s.port, '/robots.txt', evil);
      assert.equal(robots.status, 200);
      assert.ok(!robots.body.includes('evil.example'), 'robots.txt');
      assert.ok(robots.body.includes(SITE_ADDRESS), 'robots.txt names the listed address');
      const missing = await rawGet(s.port, '/no-such-page-here', evil, { Accept: 'text/html' });
      assert.equal(missing.status, 404);
      assert.ok(!missing.body.includes('evil.example'), 'error page');
    });

    await check('escape fixes 1218: an app page\'s tab title puts the app name in as it is, "$" patterns included', async () => {
      const login = await rawGet(s.port, '/login', `127.0.0.1:${s.port}`, { Accept: 'text/html' });
      assert.equal(login.status, 200);
      assert.equal(login.body.match(/<title>/g).length, 1, 'one title');
      assert.match(login.body, /<title>[^<]*Uni \$' \$&amp; \$` App<\/title>/);
    });
  } finally {
    s.stop();
  }

  await check('escape fixes 1218: /news?cat= shows only a category that exists in the heading', async () => {
    const posts = [post('1', ['Exams']), post('2', [])];
    const h1 = (html) => (/<h1 class="st-board__title" id="st-all">([^<]*)<\/h1>/.exec(html) || [])[1];
    const spoof = landingPage.renderSitePosts({ ...options(), site: site(), posts, category: 'Site closed call 000' });
    assert.ok(!spoof.includes('Site closed call 000'), 'made-up text is not shown');
    assert.equal(h1(spoof), h1(landingPage.renderSitePosts({ ...options(), site: site(), posts })), 'the normal heading');
    const known = landingPage.renderSitePosts({ ...options(), site: site(), posts, category: 'exams' });
    assert.equal(h1(known), 'Exams', 'a real category, spelled as saved');
    assert.equal(known.match(/class="st-card"/g).length, 1);
  });

  await check('escape fixes 1218: readable addresses keep direction and invisible characters encoded', async () => {
    const { readableUrl } = landingPage.parts;
    assert.equal(readableUrl('https://a.example/%E0%B8%81%E0%B8%82'), 'https://a.example/กข', 'Thai is still shown');
    for (const [code, ch] of [['%E2%80%AE', '\u202e'], ['%E2%80%AA', '\u202a'], ['%E2%81%A6', '\u2066'], ['%E2%81%A9', '\u2069'], ['%E2%80%8F', '\u200f'], ['%E2%80%8E', '\u200e'], ['%E2%80%8B', '\u200b'], ['%D8%9C', '\u061c'], ['%EF%BB%BF', '\ufeff'], ['%0A', '\n']]) {
      const shown = readableUrl(`https://a.example/x${code}gpj.exe`);
      assert.ok(!shown.includes(ch), `${code} stays encoded`);
      assert.ok(shown.toUpperCase().includes(code), `${code} is shown encoded`);
    }
    assert.ok(!readableUrl('https://a.example/\u202e%E0%B8%81').includes('\u202e'), 'a raw one is encoded too');
    assert.ok(!readableUrl('https://a.example/\u202e%E0%B8').includes('\u202e'), 'also when the address cannot be decoded');
  });

  await check('escape fixes 1218: an error page inside the university frame never links to "//host" or "/\\host"', async () => {
    const error = { status: 404, title: 'Not found', text: 'Gone', actions: [], note: 'n' };
    for (const bad of ['//evil.example/x', '/\\evil.example/x', '/\\/evil.example']) {
      const html = landingPage.renderSiteError({ ...options(), site: site(), error, path: bad });
      assert.ok(!/href="[^"]*evil\.example/.test(html), `no link from ${bad}`);
    }
    const fine = landingPage.renderSiteError({ ...options(), site: site(), error, path: '/edu/missing' });
    assert.match(fine, /href="\/edu\/missing\?lang=en"/, 'a normal path keeps its language links');
  });

  await check('escape fixes 1218: phone links on /contact are dialled as written (Thai digits, short numbers, "or", extensions)', async () => {
    const telOf = (phone) => {
      const html = contactPages.renderContact({
        ...options(), site: site({ footer: { phone } }), contact: messages.normalizeContactSettings({}), units: [],
        form: { values: {}, errors: {}, sent: false, wait: 0, token: 't' },
      });
      return (/<a href="(tel:[^"]*)">/.exec(html) || [])[1] || '';
    };
    assert.equal(telOf('๐ ๒๑๒๓ ๔๕๖๗ หรือ 081 234 5678'), 'tel:021234567');
    assert.equal(telOf('1669'), 'tel:1669');
    assert.equal(telOf('+66 2 123 4567 x 12'), 'tel:+6621234567');
    assert.equal(telOf('0 2000 0000 ต่อ 100'), 'tel:020000000');
    assert.equal(telOf('02 123 4567 +'), 'tel:021234567');
  });
}

module.exports = { escapeFixChecks };
