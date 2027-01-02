import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(import.meta.url);

const USAGE = `Core Web Vitals (LCP and CLS) of every app page and the public pages on a first visit, on a slow phone (1.6 Mbps, 150 ms, CPU 4 times slower) and on a computer.
Usage: SCX_PW_DIR=<folder> node scripts/check-web-vitals.mjs [options]
  --page /hub         only this address (more than one: --page /a,/b)
  --main              only the six main pages (/login /home /hub /request /status /grades)
  --roles a,b         only these sign-ins: anon, student, teacher, staff, admin
  --all-roles         every page with every sign-in that opens it (default: each page with one sign-in that opens it)
  --lang th|en        one language (default both)
  --screen phone|computer
  --runs 3            LCP is the median and CLS the highest of the runs
  --fast              phone size without the slow network and processor
  --json out.json     the results as JSON
  --repeat            also open each page a second time in the same tab and count what still goes to the server
Each line also gives the time to the first byte of the page (TTFB), the number of requests and the bytes transferred.
It fails when a page shifts more than CLS 0.1, or shows a text key its page's word list lacks.
The folder's node_modules must hold @sparticuz/chromium and playwright-core; they are not part of package.json.`;

const pwDir = process.env.SCX_PW_DIR;
if (!pwDir) {
  console.error(USAGE);
  process.exit(2);
}
const from = createRequire(path.join(path.resolve(pwDir), 'package.json'));
let chromium;
let pw;
try {
  chromium = from('@sparticuz/chromium');
  chromium = chromium.default || chromium;
  pw = from('playwright-core').chromium;
} catch (err) {
  console.error(`SCX_PW_DIR (${pwDir}) is missing a package: ${err.message}`);
  process.exit(2);
}

const { testPort, waitForServer } = require('./lib/ports');
const { useSampleConfig, SAMPLE_SEED } = require('./lib/fixtures');
const { AGENT, assertOpened } = require('./lib/check-agent');

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(USAGE);
  process.exit(0);
}
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const onlyPages = arg('page') ? arg('page').split(',') : null;
const langs = arg('lang') ? [arg('lang')] : ['th', 'en'];
const runs = Math.max(1, Number(arg('runs')) || 1);
const jsonOut = arg('json');
const fast = args.includes('--fast');
const onlyScreen = arg('screen');
const allRoles = args.includes('--all-roles');
const mainOnly = args.includes('--main');
const repeat = args.includes('--repeat');

const MAIN = [
  { url: '/login' },
  { url: '/home', role: 'student' },
  { url: '/hub', role: 'student' },
  { url: '/request', role: 'student' },
  { url: '/status', role: 'student' },
  { url: '/grades', role: 'student' },
];
const ROLES = {
  anon: null,
  student: { id: '64000001', password: 'scholaryx-demo' },
  teacher: { id: 'teacher-001', password: 'scholaryx-teacher' },
  staff: { id: 'staff-001', password: 'scholaryx-staff' },
  admin: { id: 'admin', password: 'scholaryx-admin' },
};
const roleNames = arg('roles') ? arg('roles').split(',').filter((r) => r in ROLES) : Object.keys(ROLES);
const SCREENS = [
  { name: 'phone', width: 390, height: 844, mobile: true, throttle: !fast },
  { name: 'computer', width: 1280, height: 800, mobile: false, throttle: false },
].filter((s) => !onlyScreen || s.name === onlyScreen);
const PUBLIC_PAGES = ['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/sitemap', '/edu/'];
const LCP_BUDGET = 2500;
const CLS_BUDGET = 0.1;

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-vitals-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const appJson = path.join(privateDir, 'config', 'app.json');
  fs.writeFileSync(appJson, JSON.stringify({ ...JSON.parse(fs.readFileSync(appJson, 'utf8')), security: { rateLimits: { api: { perAddress: 60000, perAccount: 60000 } } } }));
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true }, sitePages: { enabled: true }, features: { admissions: true } }), { mode: 0o600 });
  const formsDir = path.join(tmp, 'forms');
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), formsDir, { recursive: true });
  const port = await testPort();
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
    SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: privateDir,
    SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: formsDir, SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
    SCX_SITE_MODE_LOCK: 'real', SCX_FEATURES_OFF: '',
    SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json'), SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url'),
  };
  for (const name of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL']) delete env[name];
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  await waitForServer(child, port, () => log);
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  };
  return { base: `http://127.0.0.1:${port}`, stop };
}

async function sessionOf(base, role) {
  const who = ROLES[role];
  if (!who) return '';
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'User-Agent': AGENT }, body: JSON.stringify({ identifier: who.id, password: who.password }) });
  if (res.status !== 200) throw new Error(`${role} could not sign in (${res.status})`);
  const line = res.headers.getSetCookie().find((l) => l.startsWith('scx_sid='));
  return line.split(';')[0].slice('scx_sid='.length);
}

function appPages() {
  const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const start = src.indexOf('const PAGES = {');
  const block = src.slice(start, src.indexOf('\n};', start));
  return [...block.matchAll(/^\s*'(\/[^']*)':/gm)].map((m) => m[1]).filter((p) => !p.includes(':')).concat(PUBLIC_PAGES);
}

async function opens(base, sid, url) {
  const res = await fetch(base + url, { redirect: 'manual', headers: { Accept: 'text/html', 'User-Agent': AGENT, ...(sid ? { Cookie: `scx_sid=${sid}` } : {}) } });
  await res.arrayBuffer();
  return res.status === 200;
}

async function planOf(base) {
  if (mainOnly) return MAIN.filter((p) => !onlyPages || onlyPages.includes(p.url));
  const sessions = {};
  for (const role of roleNames) sessions[role] = await sessionOf(base, role);
  const plan = [];
  const load = Object.fromEntries(roleNames.map((r) => [r, 0]));
  for (const url of appPages().filter((p) => !onlyPages || onlyPages.includes(p))) {
    const can = [];
    for (const role of roleNames) if (await opens(base, sessions[role], url)) can.push(role);
    if (!can.length) {
      console.log(`- ${url}: no sign-in in this run opens it (feature off or needs a link)`);
      continue;
    }
    const main = MAIN.find((m) => m.url === url);
    const usual = main ? main.role || 'anon' : PUBLIC_PAGES.includes(url) ? 'anon' : '';
    const pick = usual && can.includes(usual) ? usual : can.reduce((a, b) => (load[b] < load[a] ? b : a));
    for (const role of allRoles ? can : [pick]) {
      load[role] += 1;
      plan.push({ url, role: role === 'anon' ? undefined : role });
    }
  }
  return plan;
}

const OBSERVE = () => {
  window.__vitals = { lcp: 0, lcpNode: '', shifts: [] };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__vitals.lcp = e.startTime;
      const n = e.element;
      window.__vitals.lcpNode = n ? `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''}${n.className && typeof n.className === 'string' ? `.${n.className.trim().split(/\s+/).join('.')}` : ''}` : '';
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      const nodes = (e.sources || []).map((s) => (s.node && s.node.nodeType === 1 ? `${s.node.tagName.toLowerCase()}${s.node.id ? `#${s.node.id}` : ''}${s.node.className && typeof s.node.className === 'string' ? `.${s.node.className.trim().split(/\s+/)[0]}` : ''}` : '')).filter(Boolean);
      window.__vitals.shifts.push({ t: e.startTime, v: e.value, nodes });
    }
  }).observe({ type: 'layout-shift', buffered: true });
};

const INSPECT = async () => {
  let missing = [];
  try {
    const m = await import('/js/core/i18n.js');
    missing = typeof m.missingText === 'function' ? await m.missingText() : [];
  } catch {
    missing = [];
  }
  const unsized = [...document.images].filter((img) => img.isConnected && !(img.getAttribute('width') && img.getAttribute('height')) && img.getBoundingClientRect().width > 0)
    .map((img) => (img.getAttribute('src') || '').slice(0, 60));
  const whole = performance.getEntriesByType('resource').some((e) => /^\/i18n\/[a-z]{2,3}\.json$/.test(new URL(e.name).pathname));
  return { missing, unsized, whole };
};

const TTFB = () => {
  const nav = performance.getEntriesByType('navigation')[0];
  return nav ? Math.round(nav.responseStart - nav.requestStart) : 0;
};

function countTraffic(cdp) {
  let now = null;
  const reset = () => {
    now = { asked: new Set(), cached: new Set(), sent: new Set(), bytes: 0 };
  };
  reset();
  cdp.on('Network.requestWillBeSent', (e) => now.asked.add(e.requestId));
  cdp.on('Network.requestServedFromCache', (e) => now.cached.add(e.requestId));
  cdp.on('Network.responseReceived', (e) => {
    if (e.response.fromDiskCache || e.response.fromPrefetchCache || e.response.fromServiceWorker) now.cached.add(e.requestId);
    else if (!now.cached.has(e.requestId)) now.sent.add(e.requestId);
  });
  cdp.on('Network.loadingFinished', (e) => {
    if (now.sent.has(e.requestId)) now.bytes += e.encodedDataLength;
  });
  return {
    reset,
    read: () => ({ requests: now.asked.size, network: [...now.sent].filter((id) => !now.cached.has(id)).length, bytes: now.bytes }),
  };
}

function clsOf(shifts) {
  let best = 0;
  let sum = 0;
  let first = 0;
  let last = 0;
  for (const s of shifts) {
    if (sum && (s.t - last > 1000 || s.t - first > 5000)) sum = 0;
    if (!sum) first = s.t;
    sum += s.v;
    last = s.t;
    best = Math.max(best, sum);
  }
  return best;
}

async function measure(browser, base, item, lang, screen) {
  const context = await browser.newContext({ userAgent: AGENT, viewport: { width: screen.width, height: screen.height }, isMobile: screen.mobile, hasTouch: screen.mobile, locale: lang === 'en' ? 'en-GB' : 'th-TH' });
  try {
    await context.addCookies([{ name: 'scx_lang', value: lang, url: base }]);
    if (item.role) await context.addCookies([{ name: 'scx_sid', value: await sessionOf(base, item.role), url: base }]);
    const page = await context.newPage();
    await page.addInitScript(OBSERVE);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    const counter = countTraffic(cdp);
    if (screen.throttle) {
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    await page.goto(base + item.url, { waitUntil: 'load', timeout: 60000 });
    assertOpened(item.role, item.url, page.url());
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const v = await page.evaluate(() => window.__vitals);
    const fcp = await page.evaluate(() => Math.round((performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0));
    const { missing, unsized, whole } = await page.evaluate(INSPECT);
    const worst = [...v.shifts].sort((a, b) => b.v - a.v).slice(0, 3).map((s) => `${s.v.toFixed(3)}@${Math.round(s.t)}ms ${s.nodes.join(',')}`);
    const traffic = { ttfb: await page.evaluate(TTFB), ...counter.read() };
    let again = null;
    if (repeat) {
      counter.reset();
      await page.goto(base + item.url, { waitUntil: 'load', timeout: 60000 });
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1000);
      again = { ttfb: await page.evaluate(TTFB), ...counter.read() };
    }
    return { fcp, lcp: Math.round(v.lcp), lcpNode: v.lcpNode, cls: Number(clsOf(v.shifts).toFixed(3)), worst, landed: new URL(page.url()).pathname, missing, unsized, whole, traffic, again };
  } finally {
    await context.close();
  }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const server = await startServer();
const browser = await pw.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
const out = [];
let over = 0;
let lacking = 0;
try {
  const plan = await planOf(server.base);
  for (const screen of SCREENS) {
    for (const lang of langs) {
      for (const item of plan) {
        const tries = [];
        for (let i = 0; i < runs; i++) tries.push(await measure(browser, server.base, item, lang, screen));
        const lcp = median(tries.map((r) => r.lcp));
        const cls = Math.max(...tries.map((r) => r.cls));
        const fcp = median(tries.map((r) => r.fcp));
        const missing = [...new Set(tries.flatMap((r) => r.missing))];
        const unsized = [...new Set(tries.flatMap((r) => r.unsized))];
        const ttfb = median(tries.map((r) => r.traffic.ttfb));
        const { requests, bytes } = tries[0].traffic;
        const again = tries[0].again;
        const row = { screen: screen.name, lang, url: item.url, role: item.role || 'anon', landed: tries[0].landed, ttfb, fcp, lcp, cls, requests, bytes, again, lcpNode: tries[0].lcpNode, worst: tries.find((r) => r.cls === cls).worst, missing, unsized, whole: tries.some((r) => r.whole) };
        out.push(row);
        const flags = [cls > CLS_BUDGET ? 'CLS over' : '', screen.throttle && lcp > LCP_BUDGET ? 'LCP over' : '', missing.length ? `text missing: ${missing.slice(0, 5).join(' ')}` : '', row.whole && !missing.length ? 'loaded the whole word list' : '',unsized.length ? `picture without a size: ${unsized.slice(0, 3).join(' ')}` : ''].filter(Boolean);
        if (cls > CLS_BUDGET) over++;
        if (missing.length) lacking++;
        const traffic = ` · TTFB ${ttfb} ms · ${requests} requests ${Math.round(bytes / 1024)} KB${again ? ` · again ${again.network} to the server ${Math.round(again.bytes / 1024)} KB` : ''}`;
        console.log(`${flags.length ? '✘' : '✔'} ${screen.name} ${lang} ${item.url} (${row.role}): FCP ${fcp} ms · LCP ${lcp} ms (${row.lcpNode}) · CLS ${cls}${traffic}${cls > 0.01 ? `  [${row.worst.join(' | ')}]` : ''}${flags.length ? `  ${flags.join(', ')}` : ''}`);
      }
    }
  }
} finally {
  await browser.close();
  await server.stop();
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2));
console.log(over ? `${over} page(s) shift more than CLS ${CLS_BUDGET}` : `every page stays within CLS ${CLS_BUDGET}`);
if (lacking) console.log(`${lacking} page(s) show a text key their word list lacks`);
over += lacking;
process.exit(over ? 1 : 0);
