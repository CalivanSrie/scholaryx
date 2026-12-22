'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const css = (root, file) => read(root, 'public', 'css', file);
const js = (root, file) => read(root, 'public', 'js', file);

function ruleBody(text, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp(`(?:^|[}\\n])\\s*${esc}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : null;
}

function pageImports(root, file, seen = new Set()) {
  if (seen.has(file)) return seen;
  const full = path.join(root, 'public', 'js', 'pages', file);
  if (!fs.existsSync(full)) return seen;
  seen.add(file);
  for (const m of fs.readFileSync(full, 'utf8').matchAll(/from '\.\/([a-z0-9-]+\.js)'/g)) pageImports(root, m[1], seen);
  return seen;
}

const SHARED_CSS = ['base/shell.css', 'base/reset.css', 'components/button.css', 'components/field.css', 'components/chip.css', 'components/dialog.css', 'components/feedback.css', 'components/table.css'];

async function uxSharedChecks({ check, root }) {
  await check('ux-shared: a refused field is outlined in red on every page that uses the shared field styles', () => {
    const field = css(root, 'components/field.css');
    const body = ruleBody(field, '.field__input[aria-invalid="true"]');
    assert.ok(body, 'components/field.css styles .field__input[aria-invalid="true"]');
    assert.match(body, /border-color:\s*var\(--c-danger\)/);
    assert.match(field, /\.field__error:empty\s*\{\s*display:\s*none;/);
    assert.match(field, /\.form-error:empty\s*\{\s*display:\s*none;/);
  });

  await check('ux-shared: required fields carry one shared star (field__req), red wherever it is shown', () => {
    assert.match(ruleBody(css(root, 'components/field.css'), '.field__req') || '', /color:\s*var\(--c-danger-text\)/);
    for (const file of ['components/form-fill.js', 'components/request-contact.js']) {
      const src = js(root, file);
      assert.ok(!src.includes('ff-req'), `${file} uses field__req`);
      assert.match(src, /class: 'field__req', 'aria-hidden': 'true'/);
    }
    assert.ok(!/f\.required \? ' \*'/.test(js(root, 'components/form-fill.js')), 'a required check box has the same star');
  });

  await check('ux-shared: status text colours come from the tokens, not copies of them', () => {
    const files = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.css') && files.push(path.join(dir, d.name))));
    walk(path.join(root, 'public', 'css'));
    const bad = files.filter((f) => /#9a5a06|#9b2129/i.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
    assert.deepEqual(bad, []);
  });

  await check('ux-shared: closing the password/code prompt shows no "an error occurred" message', () => {
    const errors = js(root, 'core/errors.js');
    const start = errors.indexOf('export function errorText(err) {');
    assert.ok(start > 0);
    const firstLine = errors.slice(start).split('\n')[1];
    assert.match(firstLine, /err\.status === 0 && err\.code === 'cancelled'\) return '';/);
    assert.match(js(root, 'components/proof-dialog.js'), /new ApiError\(0, 'cancelled'\)/);
    assert.match(js(root, 'core/toast.js'), /export function toast\([^)]*\) \{\n\s*if \(!message\) return;/);
  });

  await check('ux-shared: a message at the bottom stays while the pointer or keyboard is on it', () => {
    const toast = js(root, 'core/toast.js');
    for (const ev of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) assert.ok(toast.includes(`'${ev}'`), ev);
  });

  await check('ux-shared: on phones the Menu tab is marked when the open page lives in the menu', () => {
    const nav = js(root, 'core/nav.js');
    assert.match(nav, /'data-holds-current': holdsCurrent \? 'true' : null/);
    assert.match(css(root, 'base/shell.css'), /\.app-nav__link\[data-holds-current="true"\][^{]*\{[^}]*color: var\(--c-primary-strong\)/);
  });

  await check('ux-shared: on desktops the side menu scrolls so the open page is in view', () => {
    const nav = js(root, 'core/nav.js');
    assert.match(nav, /function showCurrent\(list\) \{[\s\S]*?querySelector\('\[aria-current="page"\]'\)[\s\S]*?list\.scrollTop \+=/);
    assert.match(nav, /if \(wide\.matches\) showCurrent\(nav\);/);
  });

  await check('ux-shared: a printed page leaves out the menu, the bell and pop-up messages', () => {
    const m = css(root, 'base/shell.css').match(/@media print \{([\s\S]*?)\n\}/);
    assert.ok(m, 'shell.css has print styles');
    assert.match(m[1], /\.app-nav, \.app-bell, \.toast-region[^{]*\{ display: none !important; \}/);
    assert.match(m[1], /\.app \{ display: block; \}/);
  });

  await check('ux-shared: a tab bar whose tabs are all hidden is not shown as an empty bar', () => {
    assert.match(css(root, 'components/tabs.css'), /\.staff-tabs:not\(:has\(> :not\(\[hidden\]\) ~ :not\(\[hidden\]\)\)\) \{ display: none; \}/);
  });

  await check('ux-shared: office tables use one shared table style, linked on every page that draws one', () => {
    const table = css(root, 'components/table.css');
    for (const sel of ['.table-scroll', '.data-table', '.data-table th, .data-table td', '.data-table th']) assert.ok(ruleBody(table, sel), sel);
    assert.match(table, /@media print \{\s*\.table-scroll \{ overflow: visible; border: 0; \}/);
    assert.match(js(root, 'pages/office-tabs.js'), /class: `table-scroll \$\{prefix\}-scroll`[\s\S]*class: `data-table \$\{prefix\}-table`/);
    const pagesDir = path.join(root, 'public', 'css', 'pages');
    const copies = fs.readdirSync(pagesDir).filter((f) => /-table th, \.[a-z]+-table td \{ padding: 0\.5rem 0\.625rem; border-bottom: 1px solid var\(--c-line\); text-align: start; vertical-align: top; overflow-wrap: anywhere; min-width: 4rem; \}/.test(fs.readFileSync(path.join(pagesDir, f), 'utf8')));
    assert.deepEqual(copies, [], 'no page keeps its own copy of the shared table rule');
    const missing = [];
    for (const v of fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html'))) {
      const html = read(root, 'views', v);
      const page = (html.match(/lazy\.js\?page=([a-z0-9-]+)/) || [])[1];
      if (!page) continue;
      const mods = [...pageImports(root, `${page}.js`)];
      const draws = mods.filter((m) => m !== 'office-tabs.js').some((m) => {
        const src = read(root, 'public', 'js', 'pages', m);
        return src.includes('data-table') || (/import \{[^}]*\btable\b[^}]*\} from '\.\/office-tabs\.js'/.test(src) && /\btable\(/.test(src));
      });
      if (!draws) continue;
      const at = html.indexOf('/css/components/table.css');
      const firstPage = html.indexOf('/css/pages/');
      if (at < 0 || (firstPage >= 0 && at > firstPage)) missing.push(v);
    }
    assert.deepEqual(missing, [], 'views that draw a shared table link components/table.css before their page styles');
  });

  await check('ux-shared: the shared shell and component styles size things in rem, not px', () => {
    const bad = [];
    for (const file of SHARED_CSS) {
      css(root, file).split('\n').forEach((line, i) => {
        if (/@media|box-shadow|blur\(|^\s*\/\*/.test(line)) return;
        for (const m of line.matchAll(/(?:^|[^\w.#-])-?(\d+(?:\.\d+)?)px\b/g)) if (Number(m[1]) > 2) bad.push(`${file}:${i + 1} ${m[0].trim()}`);
      });
    }
    assert.deepEqual(bad, []);
    const tokens = css(root, 'base/tokens.css');
    for (const name of ['--r-sm', '--r-md', '--r-lg', '--r-xl', '--tabbar-h', '--sidebar-w']) assert.match(tokens, new RegExp(`${name}: [\\d.]+rem;`), name);
  });
}

module.exports = { uxSharedChecks };
