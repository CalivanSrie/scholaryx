'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { testPort, waitForServer } = require('./lib/ports');
const { SAMPLE_SEED } = require('./lib/fixtures');
const { hasShowSite } = require('./lib/show-site');

const root = path.resolve(__dirname, '..');
const USAGE = [
  'Takes the README pictures (docs/screenshots/*.webp) again from a test server with the data of the demo mode.',
  'Usage: SCX_PW_DIR=<folder> node scripts/readme-screenshots.js [--out <folder>] [--lang th|en]',
  'The folder\'s node_modules must hold playwright-core, and @sparticuz/chromium unless SCX_PW_BROWSER names a Chromium of your own.',
  'They are not part of package.json.',
  '--out writes the pictures to another folder (default: docs/screenshots of this project). --lang picks the language (default en).',
  'The university website is pictured only where its sample content is present. app-start.webp comes from the Android app itself.',
].join('\n');

const WIDE = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const SHOTS = [
  { file: 'web-university', path: '/edu/', who: '', size: WIDE, show: true },
  { file: 'web-faculty', path: '/edu/eng/', who: '', size: WIDE, show: true },
  { file: 'web-home', path: '/home', who: 'student', size: WIDE },
  { file: 'web-documents', path: '/hub', who: 'student', size: WIDE },
  { file: 'web-timetable', path: '/class-timetable', who: 'student', size: WIDE },
  { file: 'web-grades', path: '/grades', who: 'student', size: WIDE },
  { file: 'web-teacher', path: '/teacher', who: 'teacher', size: WIDE },
  { file: 'web-approvals', path: '/inbox', who: 'approver', size: WIDE },
  { file: 'web-dashboard', path: '/dashboard', who: 'approver', size: WIDE },
  { file: 'app-home', path: '/home', who: 'student', size: PHONE },
  { file: 'app-timetable', path: '/class-timetable', who: 'student', size: PHONE },
  { file: 'app-status', path: '/status', who: 'student', size: PHONE },
  { file: 'app-grades', path: '/grades', who: 'student', size: PHONE },
  { file: 'app-sign', path: '/sign', who: 'teacher', size: PHONE },
];
const ENGLISH_NAMES = {
  '64000001': 'Jirayu Jaidee', 'teacher-001': 'Prasert Witsawakun', 'teacher-002': 'Suda Borihandee', 'teacher-003': 'Asst. Prof. Dr. Prasert Jaingam',
  'staff-001': 'Somsri Thabiandee', 'staff-002': 'Manee Saijai', admin: 'Wichai Dulaerabop',
};
const HIDDEN = '.demo-banner,.toast{display:none!important}';
const QUALITY = 0.86;

function seedFor(lang) {
  const seed = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8'));
  if (lang !== 'en') return seed;
  for (const [id, name] of Object.entries(ENGLISH_NAMES)) {
    const user = seed.users.find((u) => u.studentId === id);
    if (!user) throw new Error(`the sample account ${id} is no longer in the sample data`);
    user.name = name;
  }
  return seed;
}

function argOf(args, name) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

async function loadBrowser(dir) {
  const from = createRequire(path.join(path.resolve(dir), 'package.json'));
  try {
    const pw = from('playwright-core').chromium;
    if (process.env.SCX_PW_BROWSER) return { pw, options: { executablePath: process.env.SCX_PW_BROWSER } };
    const chromium = (await import(pathToFileURL(from.resolve('@sparticuz/chromium')).href)).default;
    return { pw, options: { executablePath: await chromium.executablePath(), args: chromium.args } };
  } catch (err) {
    console.error(`SCX_PW_DIR (${dir}) is missing a package: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  return null;
}

async function startOnce(env, port) {
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => { child.once('exit', r); });
    child.kill();
    await gone;
  };
  try {
    await waitForServer(child, port, () => log);
  } catch (err) {
    await stop();
    throw err;
  }
  return stop;
}

async function startServer(lang) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-shots-'));
  const at = (p) => path.join(tmp, p);
  const port = await testPort(process.env.SCX_SHOTS_PORT, 'SCX_SHOTS_PORT');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_'))),
    PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: at('db/db.json'),
    SCX_PRIVATE_DIR: at('private'), SCX_UPLOAD_DIR: at('uploads'), SCX_SITE_DIR: at('site'), SCX_FORMS_DIR: at('files'), SCX_BACKUP_DIR: at('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0',
  };
  const remove = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  try {
    await (await startOnce(env, port))();
    const file = at('db/demo/db.json');
    const db = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = new Map(seedFor(lang).users.map((u) => [u.studentId, u.name]));
    for (const user of db.users) if (names.has(user.studentId)) user.name = names.get(user.studentId);
    fs.writeFileSync(file, JSON.stringify(db));
    const stop = await startOnce(env, port);
    return { base: `http://127.0.0.1:${port}`, stop: async () => { await stop(); remove(); } };
  } catch (err) {
    remove();
    throw err;
  }
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('[data-i18n]')].every((el) => el.textContent.trim() !== '' || el.closest('[hidden]')), null, { timeout: 10000 }).catch(() => {});
  for (let i = 0; i < 8; i += 1) {
    const read = page.locator('dialog.sheet--ack[open] .sheet__actions button');
    if (!(await read.count())) break;
    await read.last().click();
    await page.waitForTimeout(500);
  }
  await page.addStyleTag({ content: HIDDEN });
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(700);
}

async function asWebp(page, png) {
  const data = await page.evaluate(async ({ from, quality }) => {
    const bytes = Uint8Array.from(atob(from), (c) => c.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext('2d').drawImage(picture, 0, 0);
    return canvas.toDataURL('image/webp', quality);
  }, { from: png.toString('base64'), quality: QUALITY });
  if (!data.startsWith('data:image/webp;')) throw new Error('this browser cannot write WebP');
  return Buffer.from(data.split(',')[1], 'base64');
}

async function takeAll(browser, server, list, { lang, out, problems }) {
  const [{ who, size }] = list;
  const context = await browser.newContext({
    ...size, locale: lang === 'th' ? 'th-TH' : 'en-US', timezoneId: 'Asia/Bangkok', colorScheme: 'light', reducedMotion: 'reduce', bypassCSP: true, serviceWorkers: 'block',
  });
  await context.addCookies([{ name: 'scx_lang', value: lang, url: server.base }]);
  await context.route('**/*', (r) => (/^(data|blob):/.test(r.request().url()) || r.request().url().startsWith(server.base) ? r.continue() : r.abort()));
  if (who) {
    const send = (address) => context.request.post(server.base + address, { data: {}, headers: { Origin: server.base } });
    let res = await send(`/api/auth/demo/${who}`);
    if (res.ok() && (await res.json()).twoFactor) res = await send('/api/auth/2fa/demo-pass');
    if (!res.ok()) throw new Error(`the sample ${who} could not sign in: ${res.status()}`);
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(String(e.message || e)));
  for (const shot of list) {
    await page.goto(server.base + shot.path, { waitUntil: 'load' });
    await settle(page);
    const at = new URL(page.url()).pathname;
    if (at !== shot.path) throw new Error(`${shot.path} went to ${at} instead: the README picture is no longer at that address.`);
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    fs.writeFileSync(path.join(out, `${shot.file}.webp`), await asWebp(page, png));
    console.log(`${shot.file}.webp  ${shot.path}`);
  }
  await context.close();
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(USAGE);
    return;
  }
  const dir = process.env.SCX_PW_DIR;
  if (!dir) {
    console.error(`SCX_PW_DIR is not set.\n\n${USAGE}`);
    process.exit(2);
  }
  const lang = argOf(args, 'lang') || 'en';
  if (!['th', 'en'].includes(lang)) {
    console.error(`--lang must be th or en.\n\n${USAGE}`);
    process.exit(2);
  }
  const out = path.resolve(argOf(args, 'out') || path.join(root, '..', 'docs', 'screenshots'));
  fs.mkdirSync(out, { recursive: true });
  const { pw, options } = await loadBrowser(dir);
  const server = await startServer(lang);
  const problems = [];
  let browser;
  try {
    browser = await pw.launch({ ...options, headless: true });
    const groups = new Map();
    for (const shot of SHOTS.filter((s) => !s.show || hasShowSite(root))) {
      const key = `${shot.who} ${shot.size.viewport.width}`;
      groups.set(key, [...(groups.get(key) || []), shot]);
    }
    await Promise.all([...groups.values()].map((list) => takeAll(browser, server, list, { lang, out, problems })));
    if (problems.length) throw new Error(`script errors on the pages:\n${problems.join('\n')}`);
    console.log(`The pictures are in ${out}`);
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { seedFor, SHOTS };
