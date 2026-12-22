'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { testPort, waitForServer } = require('./lib/ports');
const { useSampleConfig, SAMPLE_SEED } = require('./lib/fixtures');

const root = path.resolve(__dirname, '..');
const USAGE = [
  'Takes the five README screenshots (docs/screenshots/1-login.png … 5-status.png) again from a test server with the sample university.',
  'Usage: SCX_PW_DIR=<folder> node scripts/readme-screenshots.js [--out <folder>] [--lang th|en]',
  'The folder\'s node_modules must hold playwright-core and @sparticuz/chromium; they are not part of package.json.',
  '--out writes the pictures to another folder (default: docs/screenshots of this project). --lang picks the language (default en).',
].join('\n');

const SHOTS = [
  { file: '1-login.png', path: '/login', signedIn: false },
  { file: '2-home.png', path: '/home', signedIn: true },
  { file: '3-hub.png', path: '/hub', signedIn: true },
  { file: '4-request.png', path: '/request', signedIn: true },
  { file: '5-status.png', path: '/status', signedIn: true },
];
const STUDENT = { id: '64000001', password: 'scholaryx-demo' };
const STUDENT_NAME = { en: 'Jirayu Jaidee' };

function seedFor(lang) {
  const seed = JSON.parse(fs.readFileSync(SAMPLE_SEED, 'utf8'));
  const name = STUDENT_NAME[lang];
  if (!name) return seed;
  const student = seed.users.find((u) => u.studentId === STUDENT.id);
  if (!student) throw new Error(`the sample student ${STUDENT.id} is no longer in the sample data`);
  student.name = name;
  return seed;
}
const VIEWPORT = { width: 390, height: 844 };
const SCALE = 2;

function argOf(args, name) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

function loadBrowser(dir) {
  const from = createRequire(path.join(path.resolve(dir), 'package.json'));
  try {
    return { pw: from('playwright-core').chromium, chromiumPath: from.resolve('@sparticuz/chromium') };
  } catch (err) {
    console.error(`SCX_PW_DIR (${dir}) is missing a package: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  return null;
}

async function startServer(lang) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-shots-'));
  const privateDir = path.join(tmp, 'private');
  const seedFile = path.join(tmp, 'seed.json');
  fs.writeFileSync(seedFile, JSON.stringify(seedFor(lang)));
  useSampleConfig(privateDir);
  const formsDir = path.join(tmp, 'forms');
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), formsDir, { recursive: true });
  const port = await testPort(process.env.SCX_SHOTS_PORT, 'SCX_SHOTS_PORT');
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
      SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: seedFile, SCX_PRIVATE_DIR: privateDir,
      SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: formsDir, SCX_SITE_DIR: path.join(tmp, 'site'),
      SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
      SCX_SITE_MODE_LOCK: 'real', SCX_FEATURES_OFF: '',
      SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json'), SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  return { base: `http://127.0.0.1:${port}`, stop };
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => document.documentElement.dataset.pageReady === '1', null, { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('[data-i18n]')].every((el) => el.textContent.trim() !== '' || el.closest('[hidden]')), null, { timeout: 10000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(400);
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
  const { pw, chromiumPath } = loadBrowser(dir);
  const chromium = (await import(pathToFileURL(chromiumPath).href)).default;
  const server = await startServer(lang);
  let browser;
  try {
    browser = await pw.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
    const context = await browser.newContext({
      viewport: VIEWPORT, deviceScaleFactor: SCALE, isMobile: true, hasTouch: true,
      locale: lang === 'th' ? 'th-TH' : 'en-US', timezoneId: 'Asia/Bangkok', colorScheme: 'light', reducedMotion: 'reduce',
    });
    await context.addCookies([{ name: 'scx_lang', value: lang, url: server.base }]);
    await context.route('**/*', (r) => (r.request().url().startsWith(server.base) || r.request().url().startsWith('data:') ? r.continue() : r.abort()));
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(String(e.message || e)));
    for (const shot of SHOTS.filter((s) => !s.signedIn)) {
      await page.goto(server.base + shot.path, { waitUntil: 'load' });
      await settle(page);
      await page.screenshot({ path: path.join(out, shot.file), animations: 'disabled', caret: 'hide' });
      console.log(`${shot.file}  ${shot.path}`);
    }
    await page.goto(`${server.base}/login`, { waitUntil: 'load' });
    await settle(page);
    await page.fill('#identifier', STUDENT.id);
    await page.fill('#password', STUDENT.password);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }), page.click('#login-submit')]);
    for (const shot of SHOTS.filter((s) => s.signedIn)) {
      await page.goto(server.base + shot.path, { waitUntil: 'load' });
      await settle(page);
      const at = new URL(page.url()).pathname;
      if (at !== shot.path) throw new Error(`${shot.path} went to ${at} instead: the README screen is no longer at that address.`);
      await page.screenshot({ path: path.join(out, shot.file), animations: 'disabled', caret: 'hide' });
      console.log(`${shot.file}  ${shot.path}`);
    }
    if (problems.length) throw new Error(`script errors on the pages:\n${problems.join('\n')}`);
    console.log(`Five pictures of ${VIEWPORT.width * SCALE} x ${VIEWPORT.height * SCALE} pixels in ${out}`);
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

module.exports = { seedFor };
