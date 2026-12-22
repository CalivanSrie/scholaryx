'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const css = (root, file) => read(root, path.join('public', 'css', file));

function rule(text, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...text.matchAll(new RegExp(`(?:^|[}\\n])\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
  assert.ok(found.length, `${selector} has a rule`);
  return found.join(';');
}

function prop(body, name) {
  const m = [...body.matchAll(new RegExp(`(?:^|[;\\s{])${name}\\s*:\\s*([^;]+)`, 'g'))];
  return m.length ? m[m.length - 1][1].trim() : null;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.css') ? [path.join(dir, d.name)] : []));
}

function topTracks(value) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function bareFr(value) {
  const found = [];
  for (const track of topTracks(value)) {
    if (/^[\d.]*fr$/.test(track)) found.push(track);
    const rep = track.match(/^repeat\((.*)\)$/s);
    if (rep) for (const inner of topTracks(rep[1].slice(rep[1].indexOf(',') + 1).trim())) if (/^[\d.]*fr$/.test(inner)) found.push(`repeat(…, ${inner})`);
  }
  return found;
}

function fnSource(text, name) {
  const start = text.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} is defined`);
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error(`${name} has no end`);
}

async function uiFixes1218Checks({ check, root }) {
  await check('ui 1218: the admissions office views give their one column room to shrink, and its tables scroll inside their box', () => {
    for (const [file, sel] of [['pages/admissions-office.css', '.ao-views, .ao-view'], ['pages/admissions-enrol.css', '.ae-views, .ae-view']]) {
      const body = rule(css(root, file), sel);
      assert.equal(prop(body, 'grid-template-columns'), 'minmax(0, 1fr)', sel);
      assert.equal(prop(body, 'min-width'), '0', sel);
    }
    assert.match(read(root, 'views/admissions-office.html'), /href="\/css\/components\/table\.css"/);
  });

  await check('ui 1218: the sign-in history column shrinks with a narrow window', () => {
    const body = rule(css(root, 'pages/sign-ins.css'), '.signins');
    assert.equal(prop(body, 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(prop(body, 'min-width'), '0');
  });

  await check('ui 1218: a tab never grows past its tab bar, and its label wraps (zoom 500%)', () => {
    const body = rule(css(root, 'components/tabs.css'), '.staff-tabs > button,\n.staff-tabs > a');
    assert.equal(prop(body, 'min-width'), '0');
    assert.equal(prop(body, 'max-width'), '100%');
    assert.equal(prop(body, 'overflow-wrap'), 'anywhere');
  });

  await check('ui 1218: the back office status row, front-page buttons and security cards fit a 205 px window (zoom 500%)', () => {
    const admin = css(root, 'pages/admin.css');
    assert.match(prop(rule(admin, '.status-row'), 'grid-template-columns'), /^repeat\(auto-fit, minmax\(min\(100%, [\d.]+rem\), 1fr\)\)$/);
    assert.equal(prop(rule(admin, '.admin'), 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(prop(rule(admin, ':where(.admin) > .card, .path-note, .secret-list'), 'grid-template-columns'), 'minmax(0, 1fr)');
    const landing = css(root, 'pages/admin-landing.css');
    assert.equal(prop(rule(landing, '.landing__buttons'), 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(prop(rule(landing, '.landing__button'), 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(prop(rule(landing, '.landing__button-head'), 'flex-wrap'), 'wrap');
    const network = css(root, 'pages/admin-network.css');
    assert.match(prop(rule(network, '.network__grid'), 'grid-template-columns'), /minmax\(min\(100%, [\d.]+rem\), 1fr\)/);
    assert.equal(prop(rule(network, '.network__group'), 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(prop(rule(css(root, 'components/card.css'), '.card__intro'), 'overflow-wrap'), 'anywhere');
  });

  await check('ui 1218: on phones the notification bell sits in the app frame, below the demo banner, not under it', () => {
    const nav = read(root, 'public/js/core/nav.js');
    assert.match(nav, /\(document\.querySelector\('\.app'\) \|\| document\.body\)\.append\(bell\)/);
    assert.doesNotMatch(nav, /document\.body\.append\(bell\)/);
    assert.equal(prop(rule(css(root, 'base/shell.css'), '.app'), 'position'), 'relative');
  });

  await check('ui 1218: thesis teacher search sends no request for an empty or one-letter query (the API answers 400)', () => {
    const src = read(root, 'public/js/pages/thesis.js');
    assert.match(src, /^const MIN_TEACHER_TEXT = 2;$/m);
    const picker = fnSource(src, 'teacherPicker');
    const guard = picker.search(/if \(\[\.\.\.text\.replace\(\/\\\*\/g, ''\)\.trim\(\)\]\.length < MIN_TEACHER_TEXT\) \{\s*show\(\[\]\);\s*return;\s*\}/);
    assert.ok(guard >= 0, 'a length guard that shows the empty list');
    const call = picker.indexOf('/teachers/search');
    assert.ok(call > guard, 'the guard comes before the request');
  });

  await check('ui 1218: the viewport tool survives a page that navigates, and never presses sign-out', async () => {
    const src = read(root, 'scripts/check-viewports.mjs');
    const settle = new Function(`${fnSource(src, 'settle')}; return settle;`)();
    let waited = 0;
    const page = {
      evaluate: () => Promise.reject(new Error('Execution context was destroyed, most likely because of a navigation')),
      waitForLoadState: () => { waited += 1; return Promise.resolve(); },
      waitForTimeout: () => Promise.resolve(),
    };
    await settle(page);
    assert.equal(waited, 1);
    const triggers = fnSource(src, 'markTriggers');
    assert.match(triggers, /:not\(\.panel__link--danger\)/);
    assert.match(triggers, /:not\(#sign-out\)/);
  });

  await check('ui 1218: in demo mode the app frame leaves room for the banner, so a page that fits does not scroll', () => {
    const banner = css(root, 'components/demo-banner.css');
    const body = rule(banner, ':where([data-site-mode="demo"]) body:has(> .app)');
    assert.equal(prop(body, 'display'), 'flex');
    assert.equal(prop(body, 'flex-direction'), 'column');
    assert.equal(prop(body, 'min-height'), '100dvh');
    const app = rule(banner, ':where([data-site-mode="demo"]) body > .app');
    assert.equal(prop(app, 'min-height'), '0');
    assert.equal(prop(app, 'flex'), '1 0 auto');
    const nav = rule(banner, ':where([data-site-mode="demo"]) body > .app > .app-nav');
    assert.equal(prop(nav, 'height'), 'auto');
    assert.equal(prop(nav, 'max-height'), '100dvh');
    assert.equal(prop(nav, 'contain'), 'size');
  });

  await check('ui 1218: the demo "try as" buttons size to their labels, so the long admin label keeps one line at 1280 px', () => {
    const tryCss = css(root, 'components/demo-try.css');
    const list = rule(tryCss, '.demo-try__buttons');
    assert.equal(prop(list, 'display'), 'flex');
    assert.equal(prop(list, 'flex-wrap'), 'wrap');
    assert.equal(prop(list, 'grid-template-columns'), null);
    assert.equal(prop(rule(tryCss, '.demo-try__buttons .btn'), 'flex'), '1 1 auto');
  });

  await check('ui 1218: no grid column track is a bare fr (every fr track can shrink below its content)', () => {
    const bad = [];
    for (const file of walk(path.join(root, 'public', 'css'))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/grid-template-columns\s*:\s*([^;}]+)/g)) {
          const found = bareFr(m[1].trim());
          if (found.length) bad.push(`${path.relative(root, file)}:${i + 1} ${found.join(' ')}`);
        }
      });
    }
    assert.deepEqual(bad, []);
  });

  await check('ui 1218: the dashboard, integrations and statistics tables that scroll sideways can be reached and scrolled by keyboard', () => {
    const js = (f) => read(root, path.join('public', 'js', 'pages', f));
    assert.match(js('dashboard-charts.js'), /h\('div', \{ class: 'dv-table-wrap', tabindex: '0', role: 'region', 'aria-label': caption \}/);
    assert.match(js('integrations.js'), /h\('div', \{ class: 'ig-table-wrap', tabindex: '0', role: 'region', 'aria-label': caption \}/);
    for (const f of ['integrations-keys.js', 'integrations-webhooks.js', 'stats-export.js', 'integrations.js', 'dashboard-charts.js']) {
      const src = js(f);
      const wraps = [...src.matchAll(/class: '(?:dv|ig|sx)-table-wrap'([^}]*)\}/g)];
      assert.ok(wraps.length, f);
      for (const w of wraps) assert.match(w[1], /tabindex: '0', role: 'region', 'aria-label': /, f);
    }
    for (const [view, ids] of [['views/stats-export.html', ['sx-list', 'sx-runs-list']], ['views/integrations.html', ['ig-key-list', 'ig-hook-list']]]) {
      const html = read(root, view);
      for (const id of ids) {
        const tag = html.match(new RegExp(`<div class="[a-z]+-table-wrap" id="${id}"[^>]*>`));
        assert.ok(tag, id);
        assert.match(tag[0], /tabindex="0" role="region" aria-labelledby="[a-z-]+-title"/, id);
        const labelledBy = tag[0].match(/aria-labelledby="([^"]+)"/)[1];
        assert.match(html, new RegExp(`id="${labelledBy}"`), `${id} label exists`);
      }
    }
    for (const [file, sel] of [['pages/dashboard.css', '.dv-table-wrap:focus-visible'], ['pages/integrations.css', '.ig-table-wrap:focus-visible'], ['pages/stats-export.css', '.sx-table-wrap:focus-visible']]) {
      assert.match(prop(rule(css(root, file), sel), 'outline'), /var\(--c-focus\)/, sel);
    }
  });
}

module.exports = { uiFixes1218Checks };
