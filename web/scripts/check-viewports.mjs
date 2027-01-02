#!/usr/bin/env node

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const { testPort, waitForServer } = require('./lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('./lib/fixtures');
const { AGENT, assertOpened } = require('./lib/check-agent');

const USAGE = `Screen check for every page: widths 360 px to 8K, zoom 25%-500%, no sideways scrolling, the landing page on one screen. A developer tool, not part of npm run check.

  SCX_PW_DIR=<folder with node_modules/playwright-core and @sparticuz/chromium> node scripts/check-viewports.mjs [options]

  --out <file>     JSON results (default _scratch/viewports/viewports.json at the project root; a .txt summary beside it)
  --roles a,b      only these sign-ins: anon, student, teacher, staff, staff2, admin (default all but staff2, which sees the staff pages for one faculty)
  --pages /a,/b    only these addresses
  --part k/n       only the k-th of n shares of the pages, to run the shares side by side (all n shares cover every page)
  --lang th|en|both   page language (default th)
  --all-sizes      measure every window size for every sign-in (default: every size only for one sign-in that opens
                   the page, the spot sizes 1024@500%, 360, 390, 768, 1280, 1920 and 7680 at 100% for the others)
  --jobs N         sign-ins measured at the same time, one browser tab each (default: processor count - 1, at most 3)
  --reload         open the page again for every window size instead of resizing the open page
  --first-only     measure only the state a page opens in (default: also every tab and every dialog a button in the page
                   opens, at the spot sizes, each dialog closed with Escape before the next)
  A notice to acknowledge is measured once per sign-in and acknowledged before the page behind it is measured. A dialog
  that still keeps the page from being used is reported as "blocked", because what lies behind it was not measured.
  --serve          only start the sample server, print its address and a session per sign-in, and wait (to look at a page by hand)

Zoom Z% on a W x H screen is emulated by a window of W/(Z/100) x H/(Z/100) CSS px (deviceScaleFactor 1: it only changes
sharpness, not layout). Phones and tablets (360, 390, 768) are measured at 100% only, since zooming there is pinch zoom,
which does not lay the page out again; screens 1024 px and wider get every zoom level. Equal sizes are measured once.
Each page is opened once per sign-in and the window resized through every size (a resize lays the page out again and
fires the resize event, as a real zoom does). Run time: every size only once per page (by one of the sign-ins that open
it, picked so each sign-in has about the same work), spot sizes for the rest, and the sign-ins in parallel tabs; about 10 minutes for all pages.`;

const SCREENS = [[360, 780], [390, 844], [768, 1024], [1024, 768], [1280, 800], [1920, 1080], [2560, 1440], [3840, 2160], [7680, 4320]];
const ZOOMS = [25, 50, 100, 200, 400, 500];
const DESKTOP_FROM = 1024;

const DEFAULT_ROLES = ['anon', 'student', 'teacher', 'staff', 'admin'];
const SPOT = new Set(['1024@500%', '360@100%', '390@100%', '768@100%', '1280@100%', '1920@100%', '7680@100%']);
const ACCOUNTS = {
  student: ['64000001', 'scholaryx-demo'],
  teacher: ['teacher-001', 'scholaryx-teacher'],
  staff: ['staff-001', 'scholaryx-staff'],
  staff2: ['staff-002', 'scholaryx-staff2'],
  admin: ['admin', 'scholaryx-admin'],
};
const PUBLIC_EXTRA = ['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/edu/', '/no-such-page'];

function args(argv) {
  const out = { roles: null, pages: null, lang: 'th', reload: false, out: path.join(root, '..', '_scratch', 'viewports', 'viewports.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--roles') out.roles = argv[++i].split(',');
    else if (a === '--pages') out.pages = argv[++i].split(',');
    else if (a === '--part') {
      const [k, n] = String(argv[++i]).split('/').map(Number);
      if (!(Number.isInteger(k) && Number.isInteger(n) && k >= 1 && k <= n)) throw new Error('--part takes k/n, such as 1/4');
      out.part = { k, n };
    } else if (a === '--lang') out.lang = argv[++i];
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--reload') out.reload = true;
    else if (a === '--first-only') out.firstOnly = true;
    else if (a === '--all-sizes') out.allSizes = true;
    else if (a === '--jobs') out.jobs = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--serve') out.serve = true;
    else if (a === '--help') { console.log(USAGE); process.exit(0); }
    else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

function sizes() {
  const seen = new Map();
  for (const [w, h] of SCREENS) {
    for (const z of w >= DESKTOP_FROM ? ZOOMS : [100]) {
      const width = Math.round((w * 100) / z);
      const height = Math.round((h * 100) / z);
      const key = `${width}x${height}`;
      if (!seen.has(key)) seen.set(key, { width, height, as: [] });
      seen.get(key).as.push(`${w}@${z}%`);
    }
  }
  return [...seen.values()].sort((a, b) => a.width - b.width || a.height - b.height);
}

function browserDir() {
  const dir = process.env.SCX_PW_DIR;
  if (!dir) {
    console.error('Set SCX_PW_DIR to a folder whose node_modules hold playwright-core and @sparticuz/chromium (they are not Scholaryx dependencies).');
    process.exit(2);
  }
  return dir;
}

async function loadBrowser() {
  const dir = browserDir();
  const req = createRequire(path.join(path.resolve(dir), 'package.json'));
  const { chromium: pw } = req('playwright-core');
  const sparticuz = (await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href)).default;
  return pw.launch({ executablePath: await sparticuz.executablePath(), args: sparticuz.args, headless: true });
}

async function seedAdmissionsRound(file, code) {
  const { ConflictError } = require('../server/db');
  const createJson = require('../server/db/admissions/admissions-json');
  const adb = await createJson({ file }, { ConflictError });
  const iso = (ms) => new Date(ms).toISOString();
  const r = await adb.saveRound({ code, name: { en: `Round ${code}`, th: `รอบ ${code}` }, kind: 'portfolio', status: 'open', opensAt: iso(Date.now() - 864e5), closesAt: iso(Date.now() + 30 * 864e5), createdBy: 'staff-x' });
  for (let i = 0; i < 2; i += 1) await adb.saveProgramme({ roundId: r.id, curriculumId: `cur-${i}`, level: 'bachelor', seats: 5, sort: i });
  await adb.saveRoundDocuments(r.id, [
    { key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true },
    { key: 'portfolio', name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' }, required: false },
  ]);
  await adb.close();
}

async function publishLegalPages(file) {
  const db = await require('../server/db/adapters/json')({ file, seed: SAMPLE_SEED }, { root });
  await require('../server/lib/legal').migrateLegalAtStart({ db, mode: 'demo', audit() {}, log: { log() {} } });
  if (typeof db.close === 'function') await db.close();
}

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-viewports-'));
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  useSampleConfig(privateDir);
  const appFile = path.join(privateDir, 'config', 'app.json');
  fs.writeFileSync(appFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(appFile, 'utf8')), security: { rateLimits: { api: { perAddress: 60000, perAccount: 60000 } } } }));
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true }, sitePages: { enabled: true }, features: { admissions: true } }), { mode: 0o600 });
  const admissionsFile = path.join(tmp, 'admissions', 'admissions.json');
  fs.mkdirSync(path.dirname(admissionsFile), { recursive: true });
  const round = `VP${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  let roundSeeded = true;
  try {
    await seedAdmissionsRound(admissionsFile, round);
  } catch (err) {
    roundSeeded = false;
    console.warn(`[viewports] no admissions round in the sample (${err.message}); /apply/round is skipped`);
  }
  await publishLegalPages(path.join(tmp, 'db.json'));
  const port = await testPort(process.env.SCX_VIEWPORTS_PORT, 'SCX_VIEWPORTS_PORT');
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0',
    SCX_ADMISSIONS_JSON_FILE: admissionsFile, SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url'),
  };
  for (const name of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_FEATURES_OFF', 'SCX_SITE_MODE_LOCK']) delete env[name];
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  try {
    await waitForServer(child, port, () => log);
  } catch (err) {
    await stop();
    throw err;
  }
  return { base: `http://127.0.0.1:${port}`, round: roundSeeded ? round : null, stop, log: () => log };
}

async function signIn(base, as) {
  if (as === 'anon') return '';
  const [identifier, password] = ACCOUNTS[as];
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'User-Agent': AGENT }, body: JSON.stringify({ identifier, password }) });
  if (res.status !== 200) throw new Error(`${as} could not sign in (${res.status}): ${await res.text()}`);
  const line = res.headers.getSetCookie().find((l) => l.startsWith('scx_sid='));
  return line.split(';')[0].slice('scx_sid='.length);
}

function pageList(round) {
  const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = src.slice(src.indexOf('const PAGES = {'), src.indexOf('};', src.indexOf('const PAGES = {')));
  const paths = [...block.matchAll(/^\s*'(\/[^']*)':/gm)].map((m) => m[1]);
  const skipped = [];
  const out = [];
  for (const p of paths) {
    if (p === '/apply/round/:code') {
      if (round) out.push(`/apply/round/${round}`);
      else skipped.push({ page: p, why: 'no admissions round could be made in the sample' });
    } else if (p.includes(':')) skipped.push({ page: p, why: 'needs an applicant signed in by an emailed code (no mail in the sample); same view and styles as /apply' });
    else out.push(p);
  }
  return { pages: out, skipped };
}

async function reachable(base, sid, page) {
  const res = await fetch(base + page, { redirect: 'manual', headers: { Accept: 'text/html', 'User-Agent': AGENT, ...(sid ? { Cookie: `scx_sid=${sid}` } : {}) } });
  await res.arrayBuffer();
  return res.status;
}

function measure() {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  const sel = (el) => {
    const parts = [];
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) {
      let s = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(`${s}#${n.id}`); break; }
      const cls = [...n.classList].slice(0, 2).join('.');
      if (cls) s += `.${cls}`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const visible = (el, cs) => cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
  const tiny = (r) => r.width <= 1 || r.height <= 1;
  const scrollsInside = (from, el) => {
    const reach = { x: false, y: false };
    for (let n = from; n && n !== el; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/auto|scroll/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) reach.x = true;
      if (/auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) reach.y = true;
    }
    return reach;
  };
  const result = {
    vw, vh,
    docOverflow: Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0) - vw,
    overflowing: [], cut: [], fixed: [], fixedOverlap: [], fixedCover: 0, innerScroll: [],
  };
  const modal = document.querySelector('dialog[open]:modal');
  const all = [...document.body.querySelectorAll('*')];
  const clippedBy = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.position === 'fixed') {
        const r = a.getBoundingClientRect();
        if ((r.right <= vw + 1 && r.left >= -1) || tiny(r)) return true;
      }
    }
    return false;
  };
  const over = new Set();
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) continue;
    const r = el.getBoundingClientRect();
    if (tiny(r)) continue;
    if ((cs.position === 'fixed' || cs.position === 'sticky') && !modal) {
      if (cs.position === 'fixed' && r.width > vw * 0.5 && r.bottom > 0 && r.top < vh) result.fixed.push({ el: sel(el), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) });
    }
    if ((r.right > vw + 1 || r.left < -1) && !clippedBy(el)) over.add(el);
    if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1 && result.innerScroll.length < 6) result.innerScroll.push({ el: sel(el), by: el.scrollWidth - el.clientWidth });
    const clips = (v) => v === 'hidden' || v === 'clip';
    if ((clips(cs.overflowX) || clips(cs.overflowY)) && cs.textOverflow !== 'ellipsis' && cs.webkitLineClamp === 'none' && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let worst = null;
      for (let t = walker.nextNode(), n = 0; t && n < 80; t = walker.nextNode(), n++) {
        if (!t.data.trim()) continue;
        const holder = t.parentElement;
        const hr = holder.getBoundingClientRect();
        if (hr.width <= 1 || hr.height <= 1) continue;
        const reach = scrollsInside(holder, el);
        const sideways = clips(cs.overflowX) && !reach.x;
        const range = document.createRange();
        range.selectNodeContents(t);
        for (const tr of range.getClientRects()) {
          const by = Math.max(sideways ? tr.right - r.right : 0, sideways ? r.left - tr.left : 0, clips(cs.overflowY) && !reach.y ? tr.bottom - r.bottom : 0);
          if (by > 2 && (!worst || by > worst.by)) worst = { by: Math.round(by), text: t.data.trim().slice(0, 60) };
        }
      }
      if (worst) result.cut.push({ el: sel(el), ...worst });
    }
  }
  for (const el of over) {
    if (el.parentElement && over.has(el.parentElement)) continue;
    const r = el.getBoundingClientRect();
    result.overflowing.push({ el: sel(el), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) });
  }
  result.overflowing = result.overflowing.slice(0, 12);
  result.cut = result.cut.slice(0, 12);
  for (let i = 0; i < result.fixed.length; i++) {
    for (let j = i + 1; j < result.fixed.length; j++) {
      const a = result.fixed[i]; const b = result.fixed[j];
      if (a.top < b.bottom - 1 && b.top < a.bottom - 1 && a.left < b.right - 1 && b.left < a.right - 1) result.fixedOverlap.push(`${a.el} / ${b.el}`);
    }
  }
  const covered = new Array(Math.max(1, Math.ceil(vh))).fill(false);
  for (const f of result.fixed) for (let y = Math.max(0, f.top); y < Math.min(vh, f.bottom); y++) covered[y] = true;
  result.fixedCover = Math.round((covered.filter(Boolean).length / Math.max(1, vh)) * 100);
  result.scrollHeight = de.scrollHeight;
  if (modal) {
    const r = modal.getBoundingClientRect();
    result.dialogOff = { el: sel(modal), top: Math.round(-r.top), bottom: Math.round(r.bottom - vh) };
  }
  return result;
}

function problemsOf(page, m) {
  const out = [];
  if (m.docOverflow > 1) out.push({ kind: 'sideways-scroll', detail: `page is ${m.docOverflow}px wider than the window`, els: m.overflowing.map((o) => o.el) });
  else if (m.overflowing.length) out.push({ kind: 'sticks-out', detail: 'element past the window edge (hidden by overflow on the page)', els: m.overflowing.map((o) => o.el) });
  if (m.cut.length) out.push({ kind: 'text-cut', detail: m.cut.map((c) => `${c.el} (${c.by}px: ${c.text})`).join(' | '), els: m.cut.map((c) => c.el) });
  if (m.fixedOverlap.length) out.push({ kind: 'fixed-overlap', detail: m.fixedOverlap.join(', '), els: m.fixedOverlap });
  if (m.fixedCover > 40) out.push({ kind: 'fixed-cover', detail: `fixed bars cover ${m.fixedCover}% of the window height`, els: m.fixed.map((f) => f.el) });
  if (m.dialogOff && Math.max(m.dialogOff.top, m.dialogOff.bottom) > 1) out.push({ kind: 'dialog-off-screen', detail: `the open dialog runs ${Math.max(m.dialogOff.top, 0)}px past the top and ${Math.max(m.dialogOff.bottom, 0)}px past the bottom of the window`, els: [m.dialogOff.el] });
  if (page === '/' && m.scrollHeight > m.vh + 1) out.push({ kind: 'landing-too-tall', detail: `landing is ${m.scrollHeight}px tall in a ${m.vh}px window`, els: [] });
  return out;
}

const MAX_STATES = 24;
const MAX_OPENERS = 4;

function markTriggers(kind) {
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden], [inert], dialog');
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  document.querySelectorAll('[data-vp-trigger]').forEach((el) => el.removeAttribute('data-vp-trigger'));
  let list;
  if (kind === 'tab') {
    list = [...document.querySelectorAll('[role="tab"], .staff-tabs > a[href^="#"]')].filter(shown);
  } else {
    const main = document.querySelector('.app-main') || document.body;
    const openers = [...(kind === 'dialog' ? document : main).querySelectorAll('[aria-haspopup="dialog"]')];
    const buttons = [...main.querySelectorAll('button:not([type="submit"]):not([disabled]):not([role="tab"]):not(.btn--danger):not(.panel__link--danger):not(#sign-out):not(.field__action)')]
      .filter((el) => !el.closest('form[method="post"] .editor__actions, .staff-tabs, .pager, .segmented'));
    list = [...new Set([...openers, ...buttons])].filter(shown);
  }
  return list.map((el, i) => { el.setAttribute('data-vp-trigger', String(i)); return label(el); });
}

async function settle(page) {
  const painted = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).then(() => true, () => false);
  if (!painted) await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(60);
  await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    return dialog && Promise.race([Promise.allSettled(dialog.getAnimations().map((a) => a.finished)), new Promise((r) => setTimeout(r, 1000))]).then(() => true);
  }).catch(() => {});
}

async function measureSteady(page) {
  const first = await page.evaluate(measure);
  if (!first.dialogOff || Math.max(first.dialogOff.top, first.dialogOff.bottom) <= 1) return first;
  await settle(page);
  return page.evaluate(measure);
}

async function pressTrigger(page, i) {
  const at = `[data-vp-trigger="${i}"]`;
  const opensDialog = await page.evaluate((s) => document.querySelector(s)?.getAttribute('aria-haspopup') === 'dialog', at).catch(() => false);
  const hit = await page.click(at, { timeout: 2000 }).then(() => true, () => false);
  if (hit && opensDialog) await page.waitForSelector('dialog[open]', { state: 'attached', timeout: 3000 }).catch(() => {});
  return hit;
}

async function reportBlocked(page, state, report) {
  const el = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    return dialog && ['dialog', ...dialog.classList].join('.');
  }).catch(() => null);
  if (el) report(state, { width: 1280, height: 800, as: ['1280@100%'] }, [{ kind: 'blocked', detail: 'an open dialog keeps this from being pressed, so what it opens was not measured', els: [el] }]);
  return Boolean(el);
}

const MAX_NOTICES = 8;

async function noticeWaits(base, sid) {
  if (!sid) return false;
  const res = await fetch(`${base}/api/me`, { headers: { Cookie: `scx_sid=${sid}`, 'User-Agent': AGENT } });
  if (res.status !== 200) throw new Error(`the session could not be read (${res.status})`);
  const me = await res.json();
  return Array.isArray(me.attention) && me.attention.length > 0;
}

async function readNotices(page, seen, waits, measureNotice) {
  if (waits && !seen.size) await page.waitForSelector('dialog.sheet--ack[open]', { timeout: 5000 }).then(() => settle(page), () => {});
  const title = () => page.evaluate(() => document.querySelector('dialog.sheet--ack[open] .ack__title')?.textContent ?? null).catch(() => null);
  for (let i = 0; i < MAX_NOTICES; i++) {
    const now = await title();
    if (now === null) return;
    if (!seen.has(now)) {
      seen.add(now);
      await measureNotice(now);
    }
    await page.locator('dialog.sheet--ack[open] .sheet__actions .btn').last().click({ timeout: 2000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await settle(page);
  }
}

async function main() {
  const opt = args(process.argv.slice(2));
  const started = Date.now();
  if (!opt.serve) browserDir();
  const server = await startServer();
  if (opt.serve) {
    console.log(server.base);
    console.log(`a session works only in a browser with this User-Agent: ${AGENT}`);
    for (const as of Object.keys(ACCOUNTS)) console.log(`${as} scx_sid=${await signIn(server.base, as)}`);
    if (server.round) console.log(`round /apply/round/${server.round}`);
    const quit = () => server.stop().then(() => process.exit(0));
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
    return;
  }
  const browser = await loadBrowser().catch(async (err) => { await server.stop(); throw err; });
  const list = sizes();
  const { pages: allPages, skipped } = pageList(server.round);
  const roles = opt.roles || DEFAULT_ROLES;
  const langs = opt.lang === 'both' ? ['th', 'en'] : [opt.lang];
  const results = [];
  const visits = [];
  const host = new URL(server.base).hostname;
  const owner = new Map();
  const notes = new Map();
  const states = [];
  const jobs = [];
  const everyPage = [...new Set([...PUBLIC_EXTRA, ...allPages])];
  const inPart = (p) => !opt.part || everyPage.indexOf(p) % opt.part.n === opt.part.k - 1;
  for (const as of roles) {
    const sid = await signIn(server.base, as);
    const candidates = (as === 'anon' ? everyPage : allPages).filter(inPart);
    const todo = [];
    for (const p of candidates) {
      if (opt.pages && !opt.pages.includes(p)) continue;
      const status = await reachable(server.base, sid, p);
      if (status === 200 || (p === '/no-such-page' && status === 404)) todo.push(p);
    }
    visits.push({ as, pages: todo });
    for (const lang of langs) jobs.push({ as, sid, lang, todo });
  }
  const spot = list.filter((s) => s.as.some((a) => SPOT.has(a)));
  const openers = new Map();
  for (const v of visits) for (const p of v.pages) openers.set(p, [...(openers.get(p) || []), v.as]);
  const load = new Map(visits.map((v) => [v.as, v.pages.length * spot.length]));
  for (const [p, who] of [...openers].sort((a, b) => a[1].length - b[1].length)) {
    const as = who.reduce((best, r) => (load.get(r) < load.get(best) ? r : best));
    owner.set(p, as);
    load.set(as, load.get(as) + list.length - spot.length);
  }
  const measureAt = async (page, p, state, report) => {
    states.push(`${p} ${state}`);
    for (const s of spot) {
      await page.setViewportSize({ width: s.width, height: s.height });
      await settle(page);
      const m = await measureSteady(page).catch((err) => ({ error: err.message }));
      const problems = m.error ? [{ kind: 'error', detail: m.error, els: [] }] : problemsOf(p, m);
      if (problems.length) report(state, s, problems);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await settle(page);
  };
  const openDialogs = async (page, p, where, report, budget) => {
    const kind = where ? 'dialog-in-main' : 'dialog';
    const labels = await page.evaluate(markTriggers, kind);
    let opened = 0;
    for (let i = 0; i < labels.length && opened < MAX_OPENERS && budget.left > 0; i++) {
      const hit = await pressTrigger(page, i);
      if (!hit) {
        if (await reportBlocked(page, `${where}dialog "${labels[i]}"`, report)) return;
        continue;
      }
      await settle(page);
      if (new URL(page.url()).pathname !== new URL(server.base + p).pathname) {
        await page.goto(server.base + p, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
        return;
      }
      const open = await page.evaluate(() => Boolean(document.querySelector('dialog[open]')));
      if (!open) continue;
      opened += 1;
      budget.left -= 1;
      await measureAt(page, p, `${where}dialog "${labels[i]}"`, report);
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
      await settle(page);
      await page.evaluate(markTriggers, kind);
    }
  };
  const measureStates = async (page, p, report) => {
    const budget = { left: MAX_STATES };
    await page.setViewportSize({ width: 1280, height: 800 });
    await settle(page);
    await openDialogs(page, p, '', report, budget);
    const tabs = await page.evaluate(markTriggers, 'tab');
    const first = await page.evaluate(() => [...document.querySelectorAll('[data-vp-trigger]')].findIndex((el) => el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'page'));
    for (let i = 0; i < tabs.length && budget.left > 0; i++) {
      if (i === first) continue;
      await page.evaluate(markTriggers, 'tab');
      const hit = await page.click(`[data-vp-trigger="${i}"]`, { timeout: 2000 }).then(() => true, () => false);
      if (!hit) {
        if (await reportBlocked(page, `tab "${tabs[i]}"`, report)) return;
        continue;
      }
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      budget.left -= 1;
      await measureAt(page, p, `tab "${tabs[i]}"`, report);
      await openDialogs(page, p, `tab "${tabs[i]}" › `, report, budget);
    }
  };
  const runJob = async ({ as, sid, lang, todo }) => {
    const context = await browser.newContext({ userAgent: AGENT, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: lang === 'th' ? 'th-TH' : 'en-US', serviceWorkers: 'block' });
    const cookies = [{ name: 'scx_lang', value: lang, domain: host, path: '/' }];
    if (sid) cookies.push({ name: 'scx_sid', value: sid, domain: host, path: '/', httpOnly: true });
    await context.addCookies(cookies);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const seen = new Set();
    const waits = await noticeWaits(server.base, sid);
    for (const p of todo) {
      const open = async () => {
        await page.goto(server.base + p, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => page.waitForLoadState('load'));
        assertOpened(as, p, page.url());
      };
      const report = (state, s, problems) => results.push({ as, lang, page: p, state, size: `${s.width}x${s.height}`, seenAs: s.as, problems });
      await page.setViewportSize({ width: 1280, height: 800 });
      await open();
      await settle(page);
      await readNotices(page, seen, waits, (title) => measureAt(page, p, `notice "${title}"`, report));
      const sizesHere = opt.allSizes || owner.get(p) === as ? list : spot;
      for (const s of sizesHere) {
        await page.setViewportSize({ width: s.width, height: s.height });
        if (opt.reload) await open();
        await settle(page);
        let m;
        try {
          m = await measureSteady(page);
        } catch (err) {
          results.push({ as, lang, page: p, size: `${s.width}x${s.height}`, seenAs: s.as, problems: [{ kind: 'error', detail: err.message, els: [] }] });
          continue;
        }
        for (const n of m.innerScroll) {
          const key = `${p} ${n.el}`;
          if (!notes.has(key)) notes.set(key, { page: p, el: n.el, sizes: [] });
          notes.get(key).sizes.push(`${s.width}x${s.height}`);
        }
        const problems = problemsOf(p, m);
        if (problems.length) results.push({ as, lang, page: p, size: `${s.width}x${s.height}`, seenAs: s.as, problems });
      }
      if (await reportBlocked(page, 'page', report)) continue;
      if (!opt.firstOnly) await measureStates(page, p, report);
    }
    if (errors.length) results.push({ as, lang, page: '(script errors)', size: '', seenAs: [], problems: [{ kind: 'page-error', detail: [...new Set(errors)].slice(0, 5).join(' | '), els: [] }] });
    await context.close();
    console.log(`[viewports] ${as} ${lang}: ${todo.length} pages done`);
  };
  try {
    const width = opt.jobs || Math.min(3, Math.max(1, os.cpus().length - 1));
    const queue = [...jobs];
    await Promise.all(Array.from({ length: Math.min(width, queue.length) }, async () => {
      while (queue.length) await runJob(queue.shift());
    }));
  } finally {
    await browser.close();
    await server.stop();
  }
  const groups = new Map();
  for (const r of results) {
    for (const pr of r.problems) {
      const key = `${pr.kind} ${pr.els[0] || r.page}`;
      if (!groups.has(key)) groups.set(key, { kind: pr.kind, el: pr.els[0] || '', pages: new Set(), sizes: new Set(), example: `${r.as} ${r.page}${r.state ? ` (${r.state})` : ''} ${r.size}: ${pr.detail}` });
      const g = groups.get(key);
      g.pages.add(r.page);
      g.sizes.add(r.size);
    }
  }
  const summary = [...groups.values()].map((g) => ({ kind: g.kind, el: g.el, pages: [...g.pages], sizes: [...g.sizes], example: g.example }))
    .sort((a, b) => b.pages.length - a.pages.length);
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  const innerScroll = [...notes.values()].map((n) => ({ ...n, sizes: [...new Set(n.sizes)] })).sort((a, b) => b.sizes.length - a.sizes.length);
  const report = { when: new Date().toISOString(), minutes, sizes: list, visits, owners: Object.fromEntries(owner), skipped, failures: results.length, groups: summary, innerScroll, states, results };
  fs.mkdirSync(path.dirname(opt.out), { recursive: true });
  fs.writeFileSync(opt.out, JSON.stringify(report, null, 1));
  const pageCount = visits.reduce((n, v) => n + v.pages.length, 0);
  const lines = [
    `Viewports: ${pageCount} page visits (${visits.map((v) => `${v.as} ${v.pages.length}`).join(', ')}) × ${list.length} window sizes × ${langs.join('+')} in ${minutes} min; ${states.length} tab and dialog states at the spot sizes`,
    `Skipped: ${skipped.map((s) => `${s.page} (${s.why})`).join('; ') || 'none'}`,
    `Problems: ${results.length} page/size results in ${summary.length} groups`,
    ...summary.slice(0, 60).map((g) => `  [${g.kind}] ${g.el || '-'} — ${g.pages.length} page(s): ${g.pages.slice(0, 6).join(' ')}${g.pages.length > 6 ? ' …' : ''} — sizes ${g.sizes.length} (e.g. ${g.example})`),
    `Scrolls sideways inside a box (tables, timetables; allowed, not a failure): ${innerScroll.length} box(es)`,
    ...innerScroll.slice(0, 30).map((n) => `  ${n.page} ${n.el} — ${n.sizes.length} size(s), e.g. ${n.sizes[0]}`),
    `JSON: ${opt.out}`,
  ];
  fs.writeFileSync(opt.out.replace(/\.json$/, '.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  process.exitCode = results.length ? 1 : 0;
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(2);
});
