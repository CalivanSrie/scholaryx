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
