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

const pwDir = process.env.SCX_PW_DIR;
if (!pwDir) {
  console.error('Accessibility run in a browser (axe-core and a keyboard walk on every page for every demo role).\nUsage: SCX_PW_DIR=<folder> node scripts/check-a11y.mjs [--role guest|student|staff|teacher|admin] [--page /grades] [--lang th|en] [--width 390 --height 844] [--json out.json]\nThe folder\'s node_modules must hold @sparticuz/chromium, playwright-core and axe-core; they are not part of package.json.');
  process.exit(2);
}
const from = createRequire(path.join(path.resolve(pwDir), 'package.json'));
let chromium;
let pw;
let axeSource;
try {
  chromium = from('@sparticuz/chromium');
  chromium = chromium.default || chromium;
  pw = from('playwright-core').chromium;
  axeSource = fs.readFileSync(from.resolve('axe-core/axe.min.js'), 'utf8');
} catch (err) {
  console.error(`SCX_PW_DIR (${pwDir}) is missing a package: ${err.message}`);
  process.exit(2);
}

const { testPort, waitForServer } = require('./lib/ports');
const { useSampleConfig, SAMPLE_SEED } = require('./lib/fixtures');

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const onlyRole = arg('role');
const onlyPage = arg('page');
const jsonOut = arg('json');
const lang = arg('lang') || 'th';
const width = Number(arg('width')) || 1280;
const height = Number(arg('height')) || 900;

const ROLES = [
  { name: 'guest' },
  { name: 'student', id: '64000001', password: 'scholaryx-demo' },
  { name: 'staff', id: 'staff-001', password: 'scholaryx-staff' },
  { name: 'teacher', id: 'teacher-001', password: 'scholaryx-teacher' },
  { name: 'admin', id: 'admin', password: 'scholaryx-admin' },
].filter((r) => !onlyRole || r.name === onlyRole);

const PUBLIC = ['/', '/login', '/forgot', '/reset', '/invite', '/verify', '/privacy-notice', '/apply', '/apply/me', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/edu/', '/no-such-page'];

function appPages() {
  const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = src.slice(src.indexOf('const PAGES = {'), src.indexOf('};', src.indexOf('const PAGES = {')));
  return [...block.matchAll(/'(\/[a-z-]+(?:\/[a-z-]+)?)': \{ view:/g)].map((m) => m[1]).filter((p) => !['/reset', '/invite', '/site-mode'].includes(p));
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-a11y-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const appJson = path.join(privateDir, 'config', 'app.json');
  fs.writeFileSync(appJson, JSON.stringify({ ...JSON.parse(fs.readFileSync(appJson, 'utf8')), security: { rateLimits: { api: { perAddress: 60000 } } } }));
  const { SWITCHABLE } = require('../server/lib/features');
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true }, sitePages: { enabled: true }, features: Object.fromEntries(SWITCHABLE.map((k) => [k, true])) }));
  const formsDir = path.join(tmp, 'forms');
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), formsDir, { recursive: true });
  const port = await testPort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
      SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: privateDir,
      SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: formsDir, SCX_SITE_DIR: path.join(tmp, 'site'),
      SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_WORKFLOW_DEMO: '1',
      SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real', SCX_FEATURES_OFF: '',
      SCX_ADMISSIONS_JSON_FILE: path.join(tmp, 'admissions', 'admissions.json'), SCX_ADMISSIONS_KEY: crypto.randomBytes(32).toString('base64url'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.mouse.move(1, 1);
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('[data-i18n]')].every((el) => el.textContent.trim() !== '' || el.closest('[hidden]')), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function runAxe(page) {
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ content: axeSource });
  return page.evaluate(async (tags) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 6).map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary || '').split('\n').slice(1, 3).join(' ').trim() })) }));
  }, TAGS);
}

async function keyboardWalk(page) {
  await page.evaluate(() => {
    const sel = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
    const shown = (el) => {
      if (el.closest('[hidden], [inert]') || el.disabled) return false;
      const fold = el.closest('details:not([open])');
      if (fold && !(el.tagName === 'SUMMARY' && el.parentElement === fold)) return false;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const look = (el) => {
      const s = getComputedStyle(el);
      return [s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle}${s.outlineWidth}${s.outlineColor}` : '', s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join('|');
    };
    const all = [...document.querySelectorAll(sel)].filter((el) => el.tabIndex >= 0 && shown(el));
    const hosts = [...document.querySelectorAll('.file-pick, .search, .st-search')];
    window.__a11y = { all, base: new Map([...all, ...hosts].map((el) => [el, look(el)])), look };
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  });
  const seen = [];
  const unfocused = [];
  const obscured = [];
  let trapped = false;
  let distinct = 0;
  let still = 0;
  let bodies = 0;
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press('Tab');
    const step = await page.evaluate(() => {
      document.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); });
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { body: true };
      const w = window.__a11y;
      const now = w.look(el);
      let before = w.base.get(el);
      if (before === undefined) before = '';
      const host = el.closest('.file-pick, .search, .st-search');
      const hostNow = host ? w.look(host) : '';
      const s = getComputedStyle(el);
      const ring = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
      const visible = ring || (before !== '' && now !== before) || Boolean(host && hostNow !== w.base.get(host));
      const label = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
      if (!el.dataset.a11yIdx) el.dataset.a11yIdx = String(Object.keys(w).length + Math.random());
      const r = el.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const xs = [r.left + 2, r.left + r.width / 2, r.right - 2].map((x) => Math.min(vw - 1, Math.max(0, x)));
      const ys = [r.top + 2, r.top + r.height / 2, r.bottom - 2].map((y) => Math.min(vh - 1, Math.max(0, y)));
      const stuckOver = (top) => {
        for (let n = top; n && n !== document.body; n = n.parentElement) {
          const p = getComputedStyle(n).position;
          if ((p === 'fixed' || p === 'sticky') && !n.contains(el)) return true;
        }
        return false;
      };
      let covered = 0;
      let points = 0;
      const onScreen = r.width > 2 && r.height > 2 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
      if (onScreen) {
        for (const x of xs) for (const y of ys) {
          points++;
          const top = document.elementFromPoint(x, y);
          if (top && !el.contains(top) && !top.contains(el) && stuckOver(top)) covered++;
        }
      }
      const obscured = onScreen && covered === points ? 'hidden' : covered ? 'partly' : '';
      return { label, key: el.dataset.a11yIdx, visible: Boolean(visible), inPage: w.all.includes(el), obscured };
    });
    if (step.body) {
      if (++bodies > 2) break;
      continue;
    }
    if (seen.length && step.key === seen[0].key) break;
    if (!seen.some((s) => s.key === step.key)) {
      distinct++;
      still = 0;
      if (!step.visible) unfocused.push(step.label);
      if (step.obscured === 'hidden') obscured.push(step.label);
    } else if (++still > 40) {
      trapped = true;
      break;
    }
    seen.push(step);
  }
  const unreached = await page.evaluate((keys) => window.__a11y.all.filter((el) => !keys.includes(el.dataset.a11yIdx) && !(el.type === 'radio' && el.name && window.__a11y.all.some((o) => o.type === 'radio' && o.name === el.name && o.form === el.form && keys.includes(o.dataset.a11yIdx)))).slice(0, 12).map((el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`), seen.map((s) => s.key));
  return { reached: distinct, unfocused: [...new Set(unfocused)], obscured: [...new Set(obscured)], unreached, trapped };
}

async function tabKeys(page) {
  return page.evaluate(async () => {
    const shown = (el) => !el.hidden && !el.closest('[hidden]') && el.getBoundingClientRect().width > 0;
    const problems = [];
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const tabs = [...list.querySelectorAll('[role="tab"]')].filter(shown);
      if (tabs.length < 2) continue;
      const stops = tabs.filter((t) => t.tabIndex === 0);
      if (stops.length !== 1) problems.push(`${list.id || list.className}: ${stops.length} tabs in the Tab order, not 1`);
      const from = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
      from.focus();
      from.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 50));
      const to = document.activeElement;
      if (to === from || !tabs.includes(to)) problems.push(`${list.id || list.className}: ArrowRight did not move to the next tab`);
      else if (to.getAttribute('aria-selected') !== 'true') problems.push(`${list.id || list.className}: ArrowRight moved focus but did not select the tab`);
    }
    return problems;
  });
}


const PURPOSES = [
  [/(^|[-_.])(given|first)[-_.]?name|firstname/i, ['given-name', 'name']],
  [/(^|[-_.])(family|last|sur)[-_.]?name|lastname/i, ['family-name', 'name']],
  [/(^|[-_.])name\.(th|en)$|full[-_.]?name/i, ['name']],
  [/birth|bday|dob/i, ['bday', 'bday-day', 'bday-month', 'bday-year']],
  [/postcode|postal|zip/i, ['postal-code']],
  [/(^|[-_.\s])(street|line[12]|address)([-_.\s]|$)/i, ['street-address', 'address-line1', 'address-line2', 'address-line3']],
  [/(^|[-_.])city$/i, ['address-level2']],
  [/(^|[-_.])region$/i, ['address-level1']],
  [/(^|[-_.])country$/i, ['country', 'country-name']],
];

async function wcag22Probe(page, want) {
  return page.evaluate(({ want, purposes }) => {
    const out = [];
    const shown = (el) => {
      if (el.closest('[hidden], [inert]')) return false;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.getAttribute('name') ? `[name=${el.getAttribute('name')}]` : ''}`;
    if (!document.title.trim()) out.push('2.4.2 the page has no title');
    if (document.documentElement.lang !== want) out.push(`3.1.1 <html lang="${document.documentElement.lang}"> is not ${want}`);
    const inTree = (el) => !el.closest('[hidden], [inert], [aria-hidden="true"], dialog:not([open])') && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].filter(inTree);
    const h1 = heads.filter((x) => x.tagName === 'H1' || x.getAttribute('aria-level') === '1').length;
    if (h1 !== 1) out.push(`1.3.1 ${h1} top headings shown, not 1`);
    let last = 0;
    for (const x of heads) {
      if (x.closest('dialog:not([open])')) continue;
      const level = Number(x.getAttribute('aria-level') || x.tagName.slice(1)) || 2;
      if (last && level > last + 1) out.push(`1.3.1 heading jumps from h${last} to h${level}: ${name(x)} "${x.textContent.trim().slice(0, 40)}"`);
      last = level;
    }
    const fields = [...document.querySelectorAll('input, select, textarea')].filter((el) => shown(el) && !['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color'].includes(el.type));
    for (const el of fields) {
      const ac = (el.getAttribute('autocomplete') || '').trim().toLowerCase();
      const tokens = ac.split(/\s+/);
      const key = `${el.id} ${el.getAttribute('name') || ''}`;
      if (el.type === 'password' && !tokens.some((x) => ['current-password', 'new-password', 'one-time-code'].includes(x))) out.push(`1.3.5 password field without current-password/new-password: ${name(el)}`);
      if (el.type === 'email' && !el.readOnly && !tokens.some((x) => ['email', 'username'].includes(x)) && !/search|filter|find|invite|to$|recipient|contact|staff|teacher|supervisor|new/i.test(key)) out.push(`1.3.5 email field without autocomplete: ${name(el)} (${ac || 'none'})`);
      if (el.type === 'tel' && !tokens.some((x) => x.startsWith('tel'))) out.push(`1.3.5 phone field without autocomplete tel: ${name(el)} (${ac || 'none'})`);
      for (const [src, flags, ok] of purposes) {
        if (!new RegExp(src, flags).test(key)) continue;
        if (!tokens.some((x) => ok.includes(x)) && ac !== 'off') out.push(`1.3.5 ${name(el)} has autocomplete "${ac || 'none'}", want ${ok[0]}`);
        break;
      }
      const codeLike = el.type === 'password' || tokens.includes('one-time-code') || /(^|[-_])(code|otp|totp|token)([-_]|$)/i.test(key);
      if (codeLike) {
        const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
        el.dispatchEvent(ev);
        if (ev.defaultPrevented) out.push(`3.3.8 paste is blocked in ${name(el)}`);
        if (el.getAttribute('onpaste') || el.getAttribute('oncopy')) out.push(`3.3.8 ${name(el)} has a paste handler`);
      }
    }
    for (const el of document.querySelectorAll('[aria-invalid="true"]')) {
      if (!shown(el)) continue;
      const ids = `${el.getAttribute('aria-describedby') || ''} ${el.getAttribute('aria-errormessage') || ''}`.trim().split(/\s+/).filter(Boolean);
      const text = ids.map((id) => document.getElementById(id)).filter(Boolean).map((x) => x.textContent.trim()).join(' ');
      if (!text) out.push(`3.3.1 ${name(el)} is marked invalid but no message is linked to it`);
    }
    for (const el of document.querySelectorAll('[aria-describedby], [aria-labelledby]')) {
      if (!inTree(el)) continue;
      for (const a of ['aria-describedby', 'aria-labelledby']) {
        const v = el.getAttribute(a);
        if (!v) continue;
        for (const id of v.trim().split(/\s+/)) if (!document.getElementById(id)) out.push(`4.1.2 ${name(el)} ${a} points to missing #${id}`);
      }
    }
    for (const el of document.querySelectorAll('[draggable="true"]')) if (shown(el)) out.push(`2.5.7 ${name(el)} is draggable; check it has a one-pointer way too`);
    return out;
  }, { want, purposes: PURPOSES.map(([re, ok]) => [re.source, re.flags, ok]) }).catch((err) => [`probe failed: ${err.message}`]);
}

const SPACING = '*, *::before, *::after { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function textSpacing(page) {
  const clipped = () => {
    const out = new Set();
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && !el.closest('[hidden], [inert], [aria-hidden="true"]');
    };
    for (const el of document.querySelectorAll('body *')) {
      if (!el.children.length && !el.textContent.trim()) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      if (!shown(el)) continue;
      const s = getComputedStyle(el);
      if (s.position === 'absolute' && (s.clip !== 'auto' || s.clipPath !== 'none')) continue;
      const more = el.matches('.rv-clamp__text') && el.parentElement ? el.parentElement.querySelector(':scope > .rv-toggle') : null;
      if (more && !more.hidden && shown(more)) continue;
      const cut = (o) => o === 'hidden' || o === 'clip';
      const tag = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
      if ((cut(s.overflowX) && el.scrollWidth > el.clientWidth + 2) || (cut(s.overflowY) && el.scrollHeight > el.clientHeight + 2)) out.add(`${tag} clips its text`);
      for (let p = el.parentElement, i = 0; p && p !== document.body && i < 4; p = p.parentElement, i++) {
        const ps = getComputedStyle(p);
        if (!cut(ps.overflowX) && !cut(ps.overflowY)) continue;
        const a = el.getBoundingClientRect();
        const b = p.getBoundingClientRect();
        if ((cut(ps.overflowY) && (a.bottom > b.bottom + 2 || a.top < b.top - 2) && !(ps.overflowY === 'auto' || ps.overflowY === 'scroll')) || (cut(ps.overflowX) && (a.right > b.right + 2 || a.left < b.left - 2))) out.add(`${tag} is cut off by ${p.tagName.toLowerCase()}${typeof p.className === 'string' && p.className ? `.${p.className.trim().split(/\s+/)[0]}` : ''}`);
        break;
      }
    }
    return [...out];
  };
  const before = await page.evaluate(clipped).catch(() => []);
  const style = await page.addStyleTag({ content: SPACING });
  await page.waitForTimeout(150);
  const after = await page.evaluate(clipped).catch(() => []);
  await style.evaluate((n) => n.remove()).catch(() => {});
  return after.filter((x) => !before.includes(x)).slice(0, 10);
}

async function dialogKeys(page) {
  const opener = page.locator('button[aria-haspopup="dialog"]:visible').first();
  if (!(await opener.count())) return [];
  await opener.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog[open]', { timeout: 4000 }).catch(() => {});
  const inside = await page.evaluate(() => {
    const d = document.querySelector('dialog[open]');
    return d ? d.contains(document.activeElement) : null;
  });
  if (inside === null) return ['the dialog did not open from the keyboard'];
  const problems = inside ? [] : ['focus did not move into the dialog'];
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
  if (!(await page.evaluate(() => document.querySelector('dialog[open]').contains(document.activeElement)))) problems.push('Tab left the open dialog');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  if (!(await page.evaluate(() => document.activeElement && document.activeElement.matches('button[aria-haspopup="dialog"]')))) problems.push('focus did not go back to the button that opened the dialog');
  return problems;
}

async function visit(page, base, url) {
  const res = await page.goto(base + url, { waitUntil: 'domcontentloaded' }).catch((err) => ({ err }));
  if (!res || res.err) return null;
  await settle(page);
  return new URL(page.url()).pathname;
}

async function auditRole(browser, base, role, pages) {
  const context = await browser.newContext({ viewport: { width, height }, locale: lang === 'en' ? 'en-GB' : 'th-TH', bypassCSP: true });
  await context.addCookies([{ name: 'scx_lang', value: lang, url: base }]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (role.id) {
    const r = await page.request.post(`${base}/api/auth/login`, { data: { identifier: role.id, password: role.password } });
    if (r.status() !== 200) throw new Error(`${role.name}: sign-in failed (${r.status()})`);
  }
  const done = new Set();
  const out = [];
  for (const url of pages) {
    const landed = await visit(page, base, url);
    if (!landed || (done.has(landed) && url !== '/no-such-page')) continue;
    done.add(landed);
    const entry = { role: role.name, url: landed, violations: [], keyboard: null, errors: [] };
    const add = (list, where) => {
      for (const v of list) {
        const old = entry.violations.find((x) => x.id === v.id);
        if (old) v.nodes.forEach((n) => { if (!old.nodes.some((o) => o.target === n.target) && old.nodes.length < 8) old.nodes.push(n); });
        else entry.violations.push({ ...v, where });
      }
    };
    add(await runAxe(page), 'page');
    entry.wcag22 = await wcag22Probe(page, lang);
    entry.spacing = await textSpacing(page);
    entry.keyboard = await keyboardWalk(page);
    entry.keyboard.tabs = await tabKeys(page);
    entry.keyboard.dialog = done.size === 1 ? await dialogKeys(page) : [];
    if (entry.keyboard.tabs.length || entry.keyboard.dialog.length) await visit(page, base, url);
    const tabs = await page.$$eval('[role="tab"]', (els) => els.map((el, i) => ({ i, shown: !el.hidden && el.getBoundingClientRect().width > 0 })).filter((t) => t.shown).map((t) => t.i));
    for (const i of tabs.slice(1)) {
      await page.locator('[role="tab"]').nth(i).click().catch(() => {});
      await settle(page);
      add(await runAxe(page), `tab ${i}`);
      for (const p of await wcag22Probe(page, lang)) if (!entry.wcag22.includes(p)) entry.wcag22.push(`tab ${i}: ${p}`);
      for (const p of await textSpacing(page)) if (!entry.spacing.includes(p)) entry.spacing.push(`tab ${i}: ${p}`);
      const walk = await keyboardWalk(page);
      for (const p of walk.obscured) if (!entry.keyboard.obscured.includes(p)) entry.keyboard.obscured.push(`tab ${i}: ${p}`);
    }
    const links = await page.$$eval('#admin-tabs a[data-view]', (els) => els.filter((el) => el.getBoundingClientRect().width > 0).map((el) => el.getAttribute('href'))).catch(() => []);
    for (const href of links.slice(1)) {
      await page.evaluate((hash) => { location.hash = hash === '#' ? '' : hash; }, href);
      await settle(page);
      add(await runAxe(page), `view ${href}`);
      for (const p of await wcag22Probe(page, lang)) if (!entry.wcag22.includes(p)) entry.wcag22.push(`view ${href}: ${p}`);
      for (const p of await textSpacing(page)) if (!entry.spacing.includes(p)) entry.spacing.push(`view ${href}: ${p}`);
      const walk = await keyboardWalk(page);
      for (const p of walk.obscured) entry.keyboard.obscured.push(`view ${href}: ${p}`);
      for (const p of walk.unfocused) entry.keyboard.unfocused.push(`view ${href}: ${p}`);
      if (walk.trapped) entry.keyboard.trapped = true;
    }
    entry.errors = errors.splice(0);
    out.push(entry);
    const keys = [...entry.keyboard.tabs, ...entry.keyboard.dialog];
    const bad = entry.violations.length + entry.keyboard.unfocused.length + entry.keyboard.unreached.length + (entry.keyboard.trapped ? 1 : 0) + keys.length + entry.wcag22.length + entry.spacing.length + entry.keyboard.obscured.length;
    console.log(`${bad ? '✘' : '✔'} ${role.name.padEnd(7)} ${landed}${bad ? `  axe:${entry.violations.map((v) => v.id).join(',') || '-'} nofocus:${entry.keyboard.unfocused.length} unreached:${entry.keyboard.unreached.length} obscured:${entry.keyboard.obscured.length}${entry.keyboard.trapped ? ' TRAP' : ''}${keys.length ? ` keys: ${keys.join('; ')}` : ''}${entry.wcag22.length ? ` wcag22: ${entry.wcag22.join('; ')}` : ''}${entry.spacing.length ? ` spacing: ${entry.spacing.join('; ')}` : ''}` : ''}`);
  }
  await context.close();
  return out;
}

const server = await startServer();
let browser;
let failed = 0;
try {
  browser = await pw.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  const all = appPages();
  const results = await Promise.all(ROLES.map((role) => {
    const list = (role.id ? all : PUBLIC).filter((p) => !onlyPage || p === onlyPage);
    return auditRole(browser, server.base, role, list);
  }));
  const flat = results.flat();
  failed = flat.filter((e) => e.violations.length || e.keyboard.unfocused.length || e.keyboard.unreached.length || e.keyboard.trapped || e.keyboard.tabs.length || e.keyboard.dialog.length || e.wcag22.length || e.spacing.length || e.keyboard.obscured.length).length;
  const rules = {};
  for (const e of flat) for (const v of e.violations) (rules[v.id] ||= { help: v.help, impact: v.impact, pages: [] }).pages.push(`${e.role} ${e.url} (${v.where})`);
  console.log('\nRules broken:');
  for (const [id, r] of Object.entries(rules)) console.log(`  ${id} [${r.impact}] ${r.help}: ${r.pages.length} page(s)`);
  console.log(`\n${flat.length - failed}/${flat.length} pages clean`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(flat, null, 2));
} catch (err) {
  console.error(err);
  failed = -1;
} finally {
  if (browser) await browser.close();
  await server.stop();
}
process.exit(failed < 0 ? 2 : failed ? 1 : 0);
