import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const local = createRequire(import.meta.url);

const dir = process.env.SCX_PW_DIR;
if (!dir) {
  console.error('Set SCX_PW_DIR to a folder whose node_modules has playwright-core and @sparticuz/chromium (they are not part of this project), for example: SCX_PW_DIR=/tmp/pw node scripts/e2e-browser.mjs');
  process.exit(2);
}
const outside = createRequire(path.join(path.resolve(dir), 'package.json'));
const { chromium: pw } = outside('playwright-core');
const chromium = (await import(pathToFileURL(outside.resolve('@sparticuz/chromium')).href)).default;

const { openWorld, newPerson, giveRoles, gradeOffice, LOGINS, ENG } = local('./checks/e2e-roles.js');

const only = process.argv.slice(2);
const results = [];

async function people(w) {
  const { need, request, proved, names } = w;
  await w.signIn(names.admin);
  const top = (await w.units()).rootId;
  need(await request(names.admin, 'POST', '/api/admin/roles', proved(names.admin, { id: 'e2e_exec', name: { en: 'Faculty executive', th: 'ผู้บริหารคณะ' }, permissions: ['requests.own', 'dashboard.view', 'stats.export'] })), 201);
  await newPerson(w, 'e2e-exec-01', { role: 'teacher', faculty: ENG, extra: { confirmSameName: true } });
  const given = await giveRoles(w, 'e2e-exec-01', [{ roleId: 'e2e_exec', scopeUnitId: top }]);
  if (given.res.status !== 200) throw new Error(`executive role: ${JSON.stringify(given.res.data)}`);
  await gradeOffice(w, root);
  return {
    head: [LOGINS.teacher3[0], LOGINS.teacher3[1]],
    registrar: [LOGINS.staffEng[0], LOGINS.staffEng[1]],
    student: [LOGINS.student[0], LOGINS.student[1]],
    teacher: [LOGINS.teacher[0], LOGINS.teacher[1]],
    staff: [LOGINS.staff[0], LOGINS.staff[1]],
    admin: [LOGINS.admin[0], LOGINS.admin[1]],
    executive: ['e2e-exec-01', w.passwords.get('e2e-exec-01')],
  };
}

async function walk(browser, base, role, [login, password], codes = []) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'th-TH' });
  await context.route('**/*', (r) => (r.request().url().startsWith(base) || r.request().url().startsWith('data:') ? r.continue() : r.abort()));
  const page = await context.newPage();
  const problems = [];
  const notes = [];
  const pending = new Set();
  page.on('request', (r) => pending.add(r));
  for (const ev of ['response', 'requestfinished', 'requestfailed']) page.on(ev, (x) => pending.delete(x.request ? x.request() : x));
  const quiet = async () => {
    let calm = 0;
    for (let i = 0; i < 150 && calm < 5; i += 1) {
      await page.waitForTimeout(100);
      calm = pending.size ? 0 : calm + 1;
    }
    if (pending.size) problems.push(`${where}: still waiting for ${[...pending].map((r) => r.url().slice(base.length)).join(', ')}`);
  };
  let where = '/login';
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) return;
    if (/^Failed to load resource: net::ERR_FAILED/.test(m.text())) return;
    problems.push(`${where}: console error: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => problems.push(`${where}: script error: ${String(e.message || e).slice(0, 300)}`));
  page.on('requestfailed', (r) => {
    if (!r.url().startsWith(base)) return;
    const why = (r.failure() && r.failure().errorText) || '';
    if (/ERR_ABORTED/.test(why)) return;
    problems.push(`${where}: request failed: ${r.method()} ${r.url().slice(base.length)} ${why}`);
  });
  page.on('response', (r) => {
    if (!r.url().startsWith(base)) return;
    const s = r.status();
    const p = r.url().slice(base.length);
    if (s >= 500) problems.push(`${where}: ${s} ${r.request().method()} ${p}`);
    else if (s >= 400) notes.push(`${where}: ${s} ${r.request().method()} ${p}`);
  });
  try {
    await page.goto(`${base}/login`, { waitUntil: 'load' });
    await quiet();
    await page.fill('#identifier', login);
    await page.fill('#password', password);
    await page.click('#login-submit');
    await page.waitForFunction(() => !location.pathname.startsWith('/login') || document.getElementById('tf-code'), null, { timeout: 15000 });
    if (new URL(page.url()).pathname.startsWith('/login')) {
      await page.fill('#tf-code', codes.shift() || '');
      await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }), page.click('#tf-form button[type="submit"]')]);
    }
    await page.waitForLoadState('load');
    await quiet();
    where = new URL(page.url()).pathname;
    const links = await page.$$eval('#app-nav a[href]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
    if (!links.length) problems.push(`${where}: no menu links after sign-in`);
    for (const href of links) {
      if (!href.startsWith('/')) continue;
      where = href;
      const link = page.locator(`#app-nav a[href="${href}"]`).first();
      if (await link.isVisible()) await link.click();
      else await page.goto(base + href);
      await page.waitForLoadState('load');
      await quiet();
      const at = new URL(page.url());
      if (at.pathname === '/login') problems.push(`${href}: sent back to sign in`);
      const loose = await page.$$eval('.wk-item', (els) => els.filter((el) => getComputedStyle(el).gridColumnStart === 'auto').length);
      if (loose) problems.push(`${href}: ${loose} timetable block(s) without their place in the week grid`);
      const heading = await page.locator('main h1, h1').first().textContent().catch(() => '');
      if (!heading || !heading.trim()) notes.push(`${href}: no heading`);
    }
  } catch (err) {
    problems.push(`${where}: ${String(err.message || err).split('\n')[0]}`);
  } finally {
    await context.close();
  }
  results.push({ role, problems, notes });
}

const w = await openWorld(root, { env: { SCX_JOBS: '0' } });
let browser;
try {
  const who = await people(w);
  browser = await pw.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  const base = `http://127.0.0.1:${w.port}`;
  for (const [role, cred] of Object.entries(who)) {
    if (only.length && !only.includes(role)) continue;
    await walk(browser, base, role, cred, w.backups.get(cred[0]) || []);
  }
} finally {
  if (browser) await browser.close();
  await w.stop();
}

let bad = 0;
for (const r of results) {
  console.log(`${r.problems.length ? '✘' : '✔'} ${r.role}`);
  for (const p of r.problems) console.log(`    ${p}`);
  for (const n of r.notes) console.log(`    (note) ${n}`);
  bad += r.problems.length;
}
process.exit(bad ? 1 : 0);
