// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { rulesOf } = require('./s13-ui');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function files(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return files(full, ext);
    return d.name.endsWith(ext) ? [full] : [];
  });
}

function mediaRules(text, query) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const head = `@media ${query} {`;
  for (let at = clean.indexOf(head); at >= 0; at = clean.indexOf(head, at + 1)) {
    let depth = 0;
    let end = at + head.length - 1;
    for (; end < clean.length; end++) {
      if (clean[end] === '{') depth++;
      else if (clean[end] === '}' && --depth === 0) break;
    }
    out.push(...rulesOf(clean.slice(at + head.length, end)));
  }
  return out;
}

function topRules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let flat = '';
  let depth = 0;
  let inMedia = false;
  for (let i = 0; i < clean.length; i++) {
    if (clean.startsWith('@media', i) && depth === 0) inMedia = true;
    const ch = clean[i];
    if (ch === '{') depth++;
    if (!inMedia) flat += ch;
    if (ch === '}') {
      depth--;
      if (depth === 0 && inMedia) inMedia = false;
    }
  }
  return rulesOf(flat);
}

const declsOf = (rules, selector) => Object.fromEntries(rules.filter((r) => r.selector.split(',').map((s) => s.trim()).includes(selector)).flatMap((r) => r.decls));

const DESKTOP = '(min-width: 960px)';

async function s13bShellChecks({ check, root }) {
  const shell = read(root, 'public', 'css', 'base', 'shell.css');
  const desktop = mediaRules(shell, DESKTOP);

  await check('s13b shell: the written UI standard is in the repo and ends with a per-page checklist', () => {
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    assert.match(doc, /^# /m);
    assert.match(doc, /## 7\. เช็กลิสต์ต่อหน้า/);
    assert.ok((doc.match(/^- \[ \] /gm) || []).length >= 8, 'the checklist has its items');
  });

  await check('s13b shell: the spacing scale and the Thai line heights the standard names are tokens in tokens.css', () => {
    const tokens = declsOf(topRules(read(root, 'public', 'css', 'base', 'tokens.css')), ':root');
    for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.match(String(tokens[`--sp-${n}`] || ''), /^[0-9.]+rem$/, `--sp-${n}`);
    assert.ok(Number(tokens['--lh-body']) >= 1.5, '--lh-body');
    assert.ok(Number(tokens['--lh-tight']) >= 1.35, '--lh-tight');
  });

  await check('s13b shell: on desktops every side-menu item (the bell, each link and sign-out) uses one text size token, and a link label does not keep the phone bar\'s small size', () => {
    const link = declsOf(desktop, '.app-nav__link');
    const bell = declsOf(desktop, '.app-bell');
    const label = declsOf(desktop, '.app-nav__link span');
    assert.match(String(link['font-size']), /^var\(--fs-[a-z0-9]+\)$/, 'the link size is a token');
    assert.equal(bell['font-size'], link['font-size'], 'the bell has the size of the links');
    assert.equal(label['font-size'], 'inherit', 'the label inside a link takes the link size');
    assert.equal(label['text-align'], 'start', 'labels line up at the start, not centred like the phone bar');
    assert.equal(bell['line-height'], link['line-height'], 'one line height for every item');
    const heading = declsOf(desktop, '.app-nav__heading');
    assert.match(String(heading['font-size']), /^var\(--fs-[a-z0-9]+\)$/, 'group headings use a token too');
  });

  await check('s13b shell: the side menu has one scroll area, the whole menu, so no second scroll bar shows inside the groups', () => {
    const nav = declsOf(desktop, '.app-nav');
    assert.equal(nav['overflow-y'], 'auto', 'the menu scrolls only when it is taller than the window');
    const groups = declsOf(desktop, '.app-nav > .app-nav__groups');
    assert.ok(!('overflow-y' in groups) && !('overflow' in groups), 'the groups do not scroll on their own');
    assert.ok(!/^1 1/.test(String(groups.flex || '')), 'the groups are not squeezed into a box of their own');
    assert.match(read(root, 'public', 'js', 'core', 'nav.js'), /if \(wide\.matches\) showCurrent\(nav\);/, 'the open page is scrolled into view in the menu itself');
  });

  await check('s13b shell: on desktops the page-title band has square corners, so no rounded corner bleeds past the content', () => {
    const band = declsOf(desktop, '.topbar');
    assert.equal(band['border-radius'], '0');
  });

  await check('s13b shell: tabs keep their own width (no stretched tab across the bar), a compact height and the shared text size', () => {
    const tabs = read(root, 'public', 'css', 'components', 'tabs.css');
    const tab = declsOf(topRules(tabs), '.staff-tabs > a');
    assert.equal(tab.flex, '0 1 auto');
    assert.equal(tab['min-height'], '2.25rem');
    assert.equal(tab['font-size'], 'var(--fs-sm)');
    const bar = declsOf(topRules(tabs), '.staff-tabs');
    assert.equal(bar['justify-content'], 'center');
  });

  await check('s13b shell: the inline "needs your attention" box is gone from the code: no renderer, no styles, no page script that edits it', () => {
    assert.doesNotMatch(read(root, 'public', 'js', 'core', 'app-shell.js'), /renderAttention|attention__/);
    assert.doesNotMatch(read(root, 'public', 'js', 'core', 'boot.js'), /renderAttention/);
    const css = files(path.join(root, 'public', 'css'), '.css').filter((f) => rulesOf(fs.readFileSync(f, 'utf8')).some((r) => /(^|[\s,>+~])\.attention(\b|__)/.test(r.selector)));
    assert.deepEqual(css.map((f) => path.relative(root, f)), []);
    const js = files(path.join(root, 'public', 'js'), '.js').filter((f) => /['"`]\.attention\b|attention__/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(js.map((f) => path.relative(root, f)), []);
  });

  await check('s13b shell: pending items open as a modal acknowledgement pop-up, loaded by every signed-in page, one at a time with "1 of N", recorded through the existing APIs', () => {
    const boot = read(root, 'public', 'js', 'core', 'boot.js');
    const nav = boot.slice(boot.indexOf('if (withNav) {'), boot.indexOf('return { branding, me };'));
    assert.match(nav, /import\('\.\.\/components\/attention-dialog\.js'\)\.then\(\(m\) => m\.showAttention\(me\)\)/, 'boot opens the pop-up on signed-in pages');
    const popup = read(root, 'public', 'js', 'components', 'attention-dialog.js');
    assert.doesNotMatch(popup, /innerHTML|outerHTML|insertAdjacentHTML/);
    assert.match(popup, /dialog\.showModal\(\)/);
    assert.match(popup, /'aria-labelledby': 'ack-title'/);
    assert.match(popup, /t\('attention\.count', \{ n: index \+ 1, total: items\.length \}\)/);
    assert.match(popup, /addEventListener\('cancel', \(e\) => \{\s*if \(!closable\) e\.preventDefault\(\);/, 'Esc does nothing for a required item');
    assert.match(popup, /post\(`\/privacy\/notices\/\$\{enc\(n\.id\)\}\/ack`\)/);
    assert.match(popup, /post\(`\/announcements\/\$\{enc\(a\.id\)\}\/ack`\)/);
    assert.match(popup, /me\.demoReadOnly/, 'a demo account that cannot write gets a close button');
    assert.match(popup, /t\('sitemode\.error\.demo_locked'\)/, 'with the wording the demo uses elsewhere');
    assert.match(popup, /\/css\/components\/dialog\.css/, 'pages without the dialog styles get them');
    for (const lang of ['th', 'en']) {
      const dict = JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
      for (const key of ['attention.count', 'attention.ack', 'attention.later', 'attention.open', 'attention.kind.privacy', 'attention.kind.announcement']) assert.ok(dict[key], `${lang} ${key}`);
    }
    const dialog = rulesOf(read(root, 'public', 'css', 'components', 'dialog.css'));
    assert.equal(declsOf(dialog, '.ack__text')['overflow-y'], 'auto', 'the full text scrolls inside the pop-up');
    const { clean } = require(path.join(root, 'server', 'lib', 'attention.js'));
    const base = { kind: 'survey_reply', id: 's1', title: { en: 'Survey', th: 'แบบสำรวจ' }, href: '/evaluation', since: '2026-12-01T00:00:00Z' };
    assert.equal(clean({ ...base, required: false }).required, false, 'a source can mark an item optional');
    assert.ok(!('required' in clean(base)), 'items are required unless a source says so');
  });

  await check('s13b shell: no shown link leads to /sitemap, in the rendered public pages or in the app (the page still opens when typed)', async () => {
    const { startAdmissionsServer } = require('./admissions-fixture');
    const app = [...files(path.join(root, 'views'), '.html'), ...files(path.join(root, 'public', 'js'), '.js')]
      .filter((f) => /href=["']\/sitemap["'?]|href: ['"`]\/sitemap['"`?]/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(app.map((f) => path.relative(root, f)), []);
    const s = await startAdmissionsServer(root, { features: { website: true, landing: true, facultySites: true, messages: true, verify: true } });
    try {
      for (const p of ['/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/edu/', '/verify', '/no-such-page']) {
        const r = await s.call('GET', p, { headers: { Accept: 'text/html' } });
        assert.ok(r.status === 200 || (p === '/no-such-page' && r.status === 404), `${p} ${r.status}`);
        assert.doesNotMatch(String(r.data), /href="\/sitemap["?]/, `${p} links to /sitemap`);
      }
      const page = await s.call('GET', '/sitemap', { headers: { Accept: 'text/html' } });
      assert.equal(page.status, 200, 'the page itself still opens');
    } finally {
      await s.stop();
    }
  });
}

module.exports = { s13bShellChecks };
