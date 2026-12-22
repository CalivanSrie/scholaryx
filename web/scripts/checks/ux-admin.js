'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const view = (root, name) => read(root, 'views', `${name}.html`);
const page = (root, file) => read(root, 'public', 'js', 'pages', file);

function fnBody(text, name) {
  const at = text.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(at >= 0, `function ${name} exists`);
  const open = text.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && (depth -= 1) === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

const linkedCss = (root, html) => [...html.matchAll(/<link rel="stylesheet" href="\/css\/([^"]+)"/g)].map((m) => read(root, 'public', 'css', m[1])).join('\n');

function paddedClass(cssText, cls) {
  const esc = cls.replace(/[-_]/g, (c) => `\\${c}`);
  const re = new RegExp(`(?:^|[},\\s])(?:textarea)?\\.${esc}\\s*\\{([^}]*)\\}`, 'gm');
  return [...cssText.matchAll(re)].some((m) => /padding(-block|-top)?\s*:/.test(m[1]));
}

async function uxAdminChecks({ check, root }) {
  await check('ux-admin: every admin tab opens its own section (the tab list and the section router agree)', () => {
    const tabs = [...view(root, 'admin').matchAll(/<a href="[^"]*" data-view="([a-z]+)"/g)].map((m) => m[1]);
    assert.ok(tabs.includes('reclists') && tabs.length >= 10, 'the admin tab bar lists its tabs');
    const src = page(root, 'admin-overview.js');
    const views = JSON.parse(/const VIEWS = (\[[^\]]*\])/.exec(src)[1].replace(/'/g, '"'));
    assert.deepEqual(tabs.filter((v) => !views.includes(v)), [], 'tabs the router does not know fall back to the overview');
    for (const v of tabs.filter((x) => x !== 'overview')) {
      const shown = [view(root, 'admin'), ...fs.readdirSync(path.join(root, 'public', 'css', 'pages')).filter((f) => f.startsWith('admin')).map((f) => read(root, 'public', 'css', 'pages', f))].join('\n');
      assert.ok(shown.includes(`.admin[data-view="${v}"] > [data-group="${v}"]`), `a stylesheet shows the ${v} section`);
    }
  });

  await check('ux-admin: the chosen admin tab is scrolled into the tab bar when the bar is wider than the screen', () => {
    const show = page(root, 'admin-overview.js').slice(page(root, 'admin-overview.js').indexOf('export function setUpViews'));
    assert.match(show.slice(0, show.indexOf('window.addEventListener')), /\.scrollIntoView\(\{[^}]*inline: 'nearest'/);
  });

  await check('ux-admin: role cards name every right in words, including rights only the admin role can hold', () => {
    const P = require(path.join(root, 'server', 'lib', 'permissions.js'));
    const fixed = P.PERMISSIONS.filter((p) => p.adminRoleOnly);
    assert.ok(fixed.some((p) => p.key === 'system.mode'), 'system.mode is a right only the admin role holds');
    const org = read(root, 'server', 'api', 'org.js');
    const rolesRoute = org.slice(org.indexOf("route('GET', '/api/admin/roles'"));
    assert.match(rolesRoute.slice(0, rolesRoute.indexOf('});')), /fixedPermissions: P\.PERMISSIONS\.filter\(\(p\) => p\.adminRoleOnly/);
    assert.match(fnBody(page(root, 'admin-roles.js').replace(/const permissionName = \(key\) => \{/, 'function permissionName(key) {'), 'permissionName'), /state\.data\.fixedPermissions/);
  });

  await check('ux-admin: dashboard and statistics settings ask for proof in the shared prompt, not in a password box of their own', () => {
    for (const [html, files] of [['dashboard', ['dashboard.js']], ['stats-export', ['stats-export.js', 'stats-export-editor.js']]]) {
      const markup = view(root, html);
      assert.doesNotMatch(markup, /type="password"/, `${html}.html has no password box`);
      assert.match(markup, /href="\/css\/components\/dialog\.css"/, `${html}.html loads the prompt styles`);
      for (const f of files) {
        const src = page(root, f);
        assert.doesNotMatch(src, /type: 'password'|password: [^,}]*\.value/, `${f} sends no typed password`);
        assert.match(src, /import \{ withProof \} from '\.\.\/components\/proof-dialog\.js';/, `${f} uses withProof`);
      }
    }
    assert.match(page(root, 'dashboard.js'), /withProof\(\(proof\) => api\('\/dashboard\/settings'/);
    assert.match(page(root, 'stats-export.js'), /withProof\(\(proof\) => api\('\/stats\/templates\/import'/);
    const editor = page(root, 'stats-export-editor.js');
    assert.match(editor, /withProof\(\(proof\) => api\('\/stats\/templates', \{ method: 'POST'/);
    assert.match(editor, /withProof\(\(proof\) => api\(`\/stats\/templates\/\$\{enc\(template\.id\)\}`, \{ method: 'PUT'/);
  });

  await check('ux-admin: the dashboard says exactly which small counts are hidden (1 to k-1, as the rule hides them)', () => {
    assert.match(read(root, 'server', 'lib', 'metrics', 'suppress.js'), /t\.value < k/);
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    assert.match(en['dashboard.smallCells'], /1 to \{max\}/);
    assert.match(th['dashboard.smallCells'], /1 ถึง \{max\}/);
    assert.match(page(root, 'dashboard.js'), /t\('dashboard\.smallCells', \{ k: data\.minCell, max: data\.minCell - 1 \}\)/);
  });

  await check('ux-admin: statistics template errors name the field in words, not as a raw path', () => {
    const src = page(root, 'stats-export.js');
    assert.match(fnBody(src, 'problemText'), /\$\{fieldLabel\(field\)\}:/);
    const label = fnBody(src, 'fieldLabel');
    assert.match(label, /stats\.editor\.columns/);
    const keys = [...src.matchAll(/'(stats\.editor\.[a-zA-Z]+)'/g)].map((m) => m[1]);
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    assert.deepEqual(keys.filter((k) => !en[k]), [], 'every label the error uses exists');
  });

  await check('ux-admin: the access log page sends people without the audit right home, like the other office pages', () => {
    const line = read(root, 'server', 'index.js').split('\n').find((l) => l.includes("'/access-log': {"));
    assert.match(line, /needs: 'access\.audit'/);
    assert.match(read(root, 'server', 'lib', 'access-log', 'rights.js'), /const RIGHT = 'access\.audit';/);
  });

  await check('ux-admin: busy buttons on the health and backup pages keep focus (aria-busy, not disabled)', () => {
    assert.doesNotMatch(fnBody(page(root, 'system-health.js'), 'checkNow'), /disabled = /);
    assert.match(fnBody(page(root, 'system-health.js'), 'checkNow'), /setAttribute\('aria-busy', 'true'\)/);
    const backups = page(root, 'backups.js');
    assert.doesNotMatch(fnBody(backups, 'runNow'), /button\.disabled = true/);
    assert.doesNotMatch(fnBody(backups, 'testOne'), /disabled = (true|false)/);
  });

  await check('ux-admin: an empty backup list shows its empty line without an empty table', () => {
    assert.match(fnBody(page(root, 'backups.js'), 'render'), /\.bk-table-wrap'\)\.hidden = state\.items\.length === 0/);
  });

  await check('ux-admin: every text box on the admin and website editor pages has inner space at the top', () => {
    for (const name of ['admin', 'site', 'integrations', 'stats-export', 'dashboard', 'backups', 'access-log', 'system-health']) {
      const html = view(root, name);
      const styles = linkedCss(root, html);
      for (const m of html.matchAll(/<textarea class="([^"]+)"[^>]*id="([^"]+)"/g)) {
        const classes = m[1].split(/\s+/).filter((c) => c !== 'field__input');
        if (!m[1].split(/\s+/).includes('field__input')) continue;
        assert.ok(classes.some((c) => paddedClass(styles, c)), `${name}.html #${m[2]} has padding from a stylesheet the page loads`);
      }
    }
    for (const f of ['admin-translate.js', 'integrations-keys.js', 'stats-export-editor.js', 'site-edit.js']) {
      for (const m of page(root, f).matchAll(/h\('textarea', \{ class: '([^']+)'/g)) {
        if (m[1].split(/\s+/).includes('field__input')) assert.ok(m[1].split(/\s+/).includes('field__input--area'), `${f}: a text box uses field__input--area (${m[1]})`);
      }
    }
  });
}

module.exports = { uxAdminChecks };
