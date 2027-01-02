'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

function rule(root, file, selector) {
  const css = fs.readFileSync(path.join(root, 'public', 'css', file), 'utf8');
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...css.matchAll(new RegExp(`(?:^|[}\\n])\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
  assert.ok(found.length, `${selector} is in ${file}`);
  return found.join(';');
}

function prop(body, name) {
  const m = [...body.matchAll(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'g'))];
  return m.length ? m[m.length - 1][1].trim() : null;
}

async function viewportCssChecks({ check, root }) {
  await check('viewports: a button wraps onto a second line instead of running past its panel', () => {
    const btn = rule(root, 'components/button.css', '.btn');
    assert.notEqual(prop(btn, 'white-space'), 'nowrap');
    assert.equal(prop(btn, 'max-width'), '100%');
  });

  await check('viewports: the header search box shrinks with its column', () => {
    const input = rule(root, 'components/field.css', '.search input');
    assert.equal(prop(input, 'min-width'), '0');
    assert.equal(prop(input, 'width'), '100%');
  });

  await check('viewports: the home summary cards stack when two do not fit', () => {
    const cols = prop(rule(root, 'pages/home.css', '.home__summary'), 'grid-template-columns');
    assert.match(cols, /auto-fit|auto-fill/);
    assert.match(cols, /minmax\(min\(100%/);
  });

  await check('viewports: the home page column never grows past a narrow window (long English card labels)', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'home.css'), 'utf8');
    assert.match(css, /^\.home \{[^}]*grid-template-columns: minmax\(0, 1fr\);/m);
  });

  await check('viewports: the home shortcut tiles go to one column when two do not fit, and never to three', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'home.css'), 'utf8');
    const cols = prop(css.match(/^\.quick-grid \{([^}]*)\}/m)[1], 'grid-template-columns');
    assert.match(cols, /^repeat\(auto-fit, minmax\(max\(min\(100%, [\d.]+rem\), calc\(\(100% - 12px\) \/ 2\)\), 1fr\)\)$/);
  });

  await check('viewports: the sort control above the staff request list wraps and shrinks with its row', () => {
    const sort = rule(root, 'pages/staff.css', '.req-tools__sort');
    assert.equal(prop(sort, 'flex-wrap'), 'wrap');
    assert.equal(prop(sort, 'max-width'), '100%');
    const input = rule(root, 'pages/staff.css', '.req-tools__sort .field__input');
    assert.equal(prop(input, 'max-width'), '100%');
    assert.equal(prop(input, 'min-width'), '0');
  });

  await check('viewports: a segmented control (language switch) wraps inside its panel', () => {
    const seg = rule(root, 'components/chip.css', '.segmented');
    assert.equal(prop(seg, 'flex-wrap'), 'wrap');
    assert.equal(prop(seg, 'max-width'), '100%');
  });

  await check('viewports: the stand-in (delegation) form on the profile page fits a narrow column', () => {
    for (const sel of ['.delegations', '.delegations__form']) {
      assert.equal(prop(rule(root, 'pages/delegations.css', sel), 'grid-template-columns'), 'minmax(0, 1fr)', sel);
    }
  });

  await check('viewports: in a very short window a message takes the place of the bottom bar, one at a time, and never covers more than 40% of the height', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'components', 'feedback.css'), 'utf8');
    const block = css.match(/@media \(max-width: 959\.98px\) and \(max-height: ([\d.]+)em\) \{\n([\s\S]*?)\n\}/);
    assert.ok(block, 'feedback.css has rules for a narrow and very short window');
    assert.ok(Number(block[1]) >= 18, 'the rules start before the bar and a message together pass 40% of the height');
    const of = (selector) => {
      const at = block[2].split('\n').map((l) => l.trim()).find((l) => l.startsWith(`${selector} {`));
      assert.ok(at, `${selector} is set for a very short window`);
      return at.slice(at.indexOf('{') + 1, at.lastIndexOf('}'));
    };
    assert.equal(prop(of('body:has(.toast) .app-nav'), 'visibility'), 'hidden');
    assert.doesNotMatch(prop(of('.toast-region'), 'bottom'), /tabbar-h/);
    assert.equal(prop(of('.toast:not(:last-child)'), 'display'), 'none');
    const height = prop(of('.toast'), 'max-height');
    assert.match(height, /^\d+dvh$/);
    assert.ok(parseInt(height, 10) < 40);
    assert.equal(prop(of('.toast__text'), 'overflow-y'), 'auto');
  });

  await check('viewports: the notice to acknowledge stays below the top of the screen when it leaves room for the bottom bar', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'shell.css'), 'utf8');
    const sheet = css.match(/html:has\(\.app-nav__bar\) \.sheet--ack \{([^}]*)\}/);
    assert.ok(sheet, 'shell.css lifts the notice above the bottom bar');
    assert.match(prop(sheet[1], 'margin-bottom'), /tabbar-h/);
    const height = prop(sheet[1], 'max-height') || '';
    for (const part of ['var(--tabbar-h)', 'env(safe-area-inset-bottom)', 'var(--top-inset)']) assert.ok(height.includes(`- ${part}`), `the height leaves room for ${part}`);
    assert.equal(prop(sheet[1], 'overflow-y'), 'auto');
    assert.match(fs.readFileSync(path.join(root, 'scripts', 'check-viewports.mjs'), 'utf8'), /dialog-off-screen/, 'the screen check reports a dialog that leaves the window');
  });

  await check('viewports: on a demo site the front page leaves 3rem for the notice above it, so that it still fits one screen', () => {
    const css = (...parts) => fs.readFileSync(path.join(root, 'public', 'css', ...parts), 'utf8');
    const room = (text, selector) => {
      const at = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`${selector} {`) && l.includes('min-height: min(')).at(-1);
      assert.ok(at, `${selector} sets a height`);
      return Number(at.match(/100dvh - ([\d.]+)rem/)[1]);
    };
    for (const selector of ['.lp-hero--default', '.lp-has-social .lp-hero--default']) {
      const plain = room(css('pages', 'landing.css'), selector);
      const demo = room(css('components', 'demo-banner.css'), `:where([data-site-mode="demo"]) ${selector}`);
      assert.ok(demo - plain >= 3, `${selector}: ${demo} against ${plain}`);
    }
  });

  await check('viewports: the front page leaves room for the links to the policies in its footer, on a real and on a demo site, whatever fills the top', () => {
    const css = (...parts) => fs.readFileSync(path.join(root, 'public', 'css', ...parts), 'utf8');
    const landing = css('pages', 'landing.css');
    assert.match(landing, /\.landing-page:has\(\.lp-legal\) \{ --lp-legal: 1\.5rem; \}/);
    const tall = (text) => text.split('\n').filter((l) => /(?:min-height: min|max-height: max)\(/.test(l) && /100dvh - (?:1[2-9]|2\d)(?:\.\d+)?rem/.test(l));
    for (const [name, text, least] of [['landing.css', landing, 6], ['demo-banner.css', css('components', 'demo-banner.css'), 6]]) {
      const lines = tall(text).filter((l) => !l.includes('100dvh - 20rem'));
      assert.ok(lines.length >= least, `${name}: ${lines.length} rules`);
      for (const l of lines) assert.ok(l.includes('- var(--lp-legal)'), `${name}: ${l.trim()}`);
    }
  });

  await check('viewports: the screen check opens the pages of the policies and the page that changes the mode of the site', () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'check-viewports.mjs'), 'utf8');
    assert.match(src, /await publishLegalPages\(/);
    assert.doesNotMatch(src, /SCX_SITE_MODE_LOCK: /);
  });

  await check('viewports: the graduation answer ("Requirements still open") wraps in a narrow window instead of pushing the page sideways', () => {
    const verdict = rule(root, 'pages/graduation.css', '.gd-verdict');
    assert.notEqual(prop(verdict, 'white-space'), 'nowrap');
    assert.equal(prop(verdict, 'min-width'), '0');
    assert.equal(prop(verdict, 'overflow-wrap'), 'anywhere');
  });

  await check('viewports: the screen check does not call text cut when it sits in a table that scrolls inside the box', () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'check-viewports.mjs'), 'utf8');
    const found = src.match(/const scrollsInside = (\(from, el\) => \{[\s\S]*?\n  \});/);
    assert.ok(found, 'check-viewports.mjs knows which boxes scroll by themselves');
    const scrollsInside = new Function('getComputedStyle', `return ${found[1]};`)((n) => n.style);
    const box = (overflowX, scrollWidth, parentElement) => ({ style: { overflowX, overflowY: 'visible' }, scrollWidth, clientWidth: 145, scrollHeight: 10, clientHeight: 10, parentElement });
    const pageBox = box('clip', 840, null);
    const cell = (wrap) => box('visible', 145, wrap);
    assert.deepEqual(scrollsInside(cell(box('auto', 840, pageBox)), pageBox), { x: true, y: false });
    assert.deepEqual(scrollsInside(cell(box('hidden', 840, pageBox)), pageBox), { x: false, y: false });
    assert.deepEqual(scrollsInside(cell(box('auto', 145, pageBox)), pageBox), { x: false, y: false });
  });

  await check('viewports: the screen check waits for a dialog that opens late, and measures it again once it has stopped moving', async () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'check-viewports.mjs'), 'utf8');
    const from = src.indexOf('async function settle(page)');
    const part = src.slice(from, src.indexOf('async function main()', from));
    assert.match(part, /async function measureSteady\(page\)/);
    assert.match(part, /async function pressTrigger\(page, i\)/);
    const measure = () => {};
    const { measureSteady, pressTrigger } = new Function('measure', `${part}\nreturn { measureSteady, pressTrigger };`)(measure);
    const read = async (offsets) => {
      const left = [...offsets];
      const page = { evaluate: async (fn) => (fn === measure ? { dialogOff: { top: 0, bottom: left.length > 1 ? left.shift() : left[0] } } : true), waitForTimeout: async () => {}, waitForLoadState: async () => {} };
      return (await measureSteady(page)).dialogOff.bottom;
    };
    assert.equal(await read([24, 0]), 0, 'a dialog caught on its way in is measured again');
    assert.equal(await read([24, 24]), 24, 'a dialog that stays outside the window is still reported');
    const waited = async (opens) => {
      const calls = [];
      await pressTrigger({ evaluate: async () => opens, click: async () => { calls.push('click'); }, waitForSelector: async (s) => { calls.push(s); } }, 0);
      return calls;
    };
    assert.deepEqual(await waited(true), ['click', 'dialog[open]']);
    assert.deepEqual(await waited(false), ['click']);
    assert.equal(src.slice(src.indexOf('async function main()')).includes('page.evaluate(measure)'), false);
  });

  await check('viewports: the scripts that sign in for a browser use the name of that browser, and stop when a page behind the sign-in shows the sign-in page', () => {
    const { AGENT, assertOpened } = require('../lib/check-agent');
    assert.match(AGENT, /^Mozilla\/5\.0 .* Chrome\/\d+/);
    for (const name of ['check-viewports.mjs', 'check-web-vitals.mjs']) {
      const src = fs.readFileSync(path.join(root, 'scripts', name), 'utf8');
      const asked = src.split('\n').filter((l) => /\bfetch\(/.test(l));
      assert.ok(asked.length >= 2, name);
      for (const l of asked) assert.ok(l.includes("'User-Agent': AGENT"), `${name}: ${l.trim()}`);
      assert.match(src, /newContext\(\{ userAgent: AGENT,/, name);
      assert.match(src, /assertOpened\(/, name);
    }
    assert.throws(() => assertOpened('student', '/home', 'http://127.0.0.1:1/login?next=%2Fhome'), /sign-in page/);
    assert.doesNotThrow(() => assertOpened('student', '/home', 'http://127.0.0.1:1/home'));
    assert.doesNotThrow(() => assertOpened('anon', '/apply/me', 'http://127.0.0.1:1/login'));
    assert.doesNotThrow(() => assertOpened(undefined, '/login', 'http://127.0.0.1:1/login'));
  });

  await check('viewports: the screen check measures and acknowledges a notice before the page behind it, and reports a dialog that keeps the page from being used', async () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'check-viewports.mjs'), 'utf8');
    const from = src.indexOf('async function settle(page)');
    const part = src.slice(from, src.indexOf('async function main()', from));
    assert.match(part, /async function readNotices\(/, 'notices are read');
    assert.match(part, /async function reportBlocked\(/, 'a dialog in the way is reported');
    const { readNotices, reportBlocked } = new Function('measure', `${part}\nreturn { readNotices, reportBlocked };`)(() => {});
    const site = (titles, works, late = false) => {
      const left = late ? [] : [...titles];
      const appear = async () => { if (late) left.push(...titles); };
      const document = {
        querySelector: (s) => {
          if (!left.length) return null;
          return s.includes('.ack__title') ? { textContent: left[0] } : { classList: ['sheet', 'sheet--ack'], getAnimations: () => [] };
        },
      };
      const run = (fn) => new Function('document', 'requestAnimationFrame', `return (${fn})();`)(document, (go) => go());
      const button = { last: () => button, click: async () => { if (works) left.shift(); } };
      return { left, page: { evaluate: async (fn) => run(fn), locator: () => button, waitForSelector: appear, waitForLoadState: async () => {}, waitForTimeout: async () => {} } };
    };
    const measured = [];
    const seen = new Set();
    const note = async (title) => { measured.push(title); };
    const good = site(['Privacy', 'Terms'], true);
    await readNotices(good.page, seen, true, note);
    assert.deepEqual(measured, ['Privacy', 'Terms']);
    assert.deepEqual(good.left, []);
    const lateSeen = [];
    const late = site(['Privacy'], true, true);
    await readNotices(late.page, new Set(), true, async (title) => { lateSeen.push(title); });
    assert.deepEqual([lateSeen, late.left], [['Privacy'], []], 'a notice that opens after the page has settled is waited for');
    const reports = [];
    const report = (state, size, problems) => reports.push([state, problems[0].kind, problems[0].els[0]]);
    assert.equal(await reportBlocked(good.page, 'page', report), false);
    const stuck = site(['Privacy'], false);
    await readNotices(stuck.page, seen, true, note);
    assert.deepEqual(measured, ['Privacy', 'Terms'], 'a notice is measured once per sign-in');
    assert.equal(await reportBlocked(stuck.page, 'page', report), true);
    assert.deepEqual(reports, [['page', 'blocked', 'dialog.sheet.sheet--ack']]);
    const main = src.slice(src.indexOf('async function main()'));
    const job = main.slice(main.indexOf('const runJob'));
    assert.ok(job.indexOf('readNotices(') > 0 && job.indexOf('readNotices(') < job.indexOf('measureSteady('), 'notices are read before the page is measured');
    assert.equal(main.match(/if \(!hit\) \{\n\s+if \(await reportBlocked\(/g).length, 2, 'a tab or button that cannot be pressed is not passed over in silence');
  });

  await check('viewports: on a phone the sign-in page is packed closer so that it fits, and lies in two columns when the phone is on its side', () => {
    const blocks = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/^@media ([^{]+) \{\n([\s\S]*?)\n\}/gm)].map(([, query, body]) => ({ query, body }));
    const css = (...parts) => path.join(root, 'public', 'css', ...parts);
    const on = (file, query, selector) => {
      const found = blocks(file).filter((b) => query.test(b.query) && b.body.includes(`${selector} {`));
      assert.ok(found.length, `${path.basename(file)} sets ${selector} for ${query}`);
      return found.map((b) => b.body).join('\n');
    };
    const tall = /max-width: 39\.99em\) and \(max-height: 58em/;
    const low = /max-width: 39\.99em\) and \(max-height: 46em/;
    const side = /min-width: 40em\) and .*max-height: 40em/;
    assert.match(on(css('pages', 'auth.css'), tall, '.auth__logo'), /\.auth__logo \{ width: 4rem;/);
    assert.match(on(css('pages', 'auth.css'), low, '.auth__hero'), /grid-template-columns: auto minmax\(0, 1fr\)/);
    assert.match(on(css('pages', 'auth.css'), side, '.auth'), /grid-template-columns: minmax\(0, \.8fr\) minmax\(0, 1\.2fr\)/);
    assert.match(on(css('components', 'demo-banner.css'), tall, ':where([data-site-mode="demo"]) .lang-corner'), /height: \.75rem;/);
    const app = path.join(root, '..', 'app', 'www');
    if (!fs.existsSync(app)) return;
    assert.match(on(path.join(app, 'welcome.css'), low, '.welcome__head'), /grid-template-columns: auto minmax\(0, 1fr\)/);
    assert.match(on(path.join(app, 'welcome.css'), side, '.welcome'), /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/);
    assert.match(on(path.join(app, 'offline.css'), /max-height: 30em/, '.box'), /\.box img \{ width: 2\.5rem;/);
  });

  await check('viewports: check-viewports.mjs without SCX_PW_DIR stops with a message and starts no server', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-vpcheck-'));
    try {
      const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
      delete env.SCX_PW_DIR;
      const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-viewports.mjs')], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
      assert.equal(res.status, 2, res.stderr);
      assert.match(res.stderr, /SCX_PW_DIR/);
      assert.deepEqual(fs.readdirSync(tmp), []);
      const help = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-viewports.mjs'), '--help'], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
      assert.equal(help.status, 0);
      assert.match(help.stdout, /zoom 25%-500%/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { viewportCssChecks };
