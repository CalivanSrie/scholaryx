'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function filesIn(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(p, ext));
    else if (ext.test(entry.name)) out.push(p);
  }
  return out;
}

const DARK = /^(\.vf-|\.auth|\.app-nav|\.topbar|\.st-|\.lp-|\.err|\.fc-top|\.demo-try|\.site-mode|html\[data-app\] \.app-nav)/;

function cssRules(root) {
  const out = [];
  for (const file of filesIn(path.join(root, 'public', 'css'), /\.css$/)) {
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = m[1].trim().replace(/\s+/g, ' ');
      if (selector.startsWith('@')) continue;
      const decl = {};
      for (const part of m[2].split(';')) {
        const i = part.indexOf(':');
        if (i > 0) decl[part.slice(0, i).trim()] = part.slice(i + 1).replace(/!important/, '').trim();
      }
      out.push({ file: path.relative(path.join(root, 'public', 'css'), file), selector, decl });
    }
  }
  return out;
}

function palette(root) {
  const tokens = {};
  const src = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'tokens.css'), 'utf8');
  for (const m of src.matchAll(/(--[\w-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  const brand = JSON.parse(fs.readFileSync(path.join(root, 'config', 'branding.json'), 'utf8')).colors || {};
  const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const brandVars = Object.fromEntries(Object.entries(brand).map(([k, v]) => [`--brand-${kebab(k)}`, v]));
  function color(value, depth = 0) {
    if (!value || depth > 8) return null;
    const v = String(value).trim();
    let m = v.match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/);
    if (m) {
      if (brandVars[m[1]]) return color(brandVars[m[1]], depth + 1);
      if (tokens[m[1]]) return color(tokens[m[1]], depth + 1);
      return m[2] ? color(m[2], depth + 1) : null;
    }
    if (v === '#fff' || v === 'white') return [255, 255, 255, 1];
    if (v === '#000' || v === 'black') return [0, 0, 0, 1];
    m = v.match(/^#([0-9a-f]{6})$/i);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
    m = v.match(/^#([0-9a-f]{3})$/i);
    if (m) return [...m[1]].map((c) => parseInt(c + c, 16)).concat(1);
    m = v.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[/,]\s*([\d.]+)(%?))?\s*\)$/);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[5] ? m[4] / 100 : +m[4]];
    return null;
  }
  return { color, tokens };
}

function over(top, base) {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + base[i] * (1 - a)).concat(1);
}

function luminance(c) {
  const f = (x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function contrast(fg, bg) {
  const base = bg[3] < 1 ? over(bg, [255, 255, 255, 1]) : bg;
  const top = fg[3] < 1 ? over(fg, base) : fg;
  const a = luminance(top);
  const b = luminance(base);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function tags(html) {
  return [...html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)].map((m) => ({ tag: m[1].toLowerCase(), attrs: m[2], at: m.index, raw: m[0] }));
}

const attr = (attrs, name) => {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`));
  return m ? m[1] : null;
};

function viewProblems(name, html) {
  const out = [];
  const all = tags(html);
  const labelled = new Set(all.filter((t) => t.tag === 'label').map((t) => attr(t.attrs, 'for')).filter(Boolean));
  const named = (t) => /\saria-label(ledby)?="[^"]+"|\sdata-i18n-label="[^"]+"|\stitle="[^"]+"/.test(` ${t.attrs}`);
  for (const t of all) {
    if (t.tag === 'html' && !attr(t.attrs, 'lang')) out.push(`${name}: <html> has no lang`);
    if (/\stabindex="[1-9]/.test(` ${t.attrs}`)) out.push(`${name}: positive tabindex on <${t.tag}>`);
    if (t.tag === 'img' && attr(t.attrs, 'alt') === null) out.push(`${name}: <img> without alt`);
    if (['input', 'select', 'textarea'].includes(t.tag)) {
      const type = attr(t.attrs, 'type');
      if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
      if (/\shidden(\s|$|=)/.test(` ${t.attrs} `) && type === 'file') continue;
      const id = attr(t.attrs, 'id');
      const before = html.slice(0, t.at);
      const inLabel = before.lastIndexOf('<label') > before.lastIndexOf('</label>');
      if (!(id && labelled.has(id)) && !named(t) && !inLabel) out.push(`${name}: <${t.tag}${id ? `#${id}` : ''}> has no label`);
    }
  }
  for (const m of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const [, tag, attrs, inner] = m;
    if (named({ attrs }) || /\sdata-i18n="[^"]+"/.test(` ${attrs}`) || attr(attrs, 'id')) continue;
    const text = inner.replace(/<img\b[^>]*\balt="([^"]+)"[^>]*>/g, '$1').replace(/<[^>]+>/g, '').trim();
    if (!text && !/data-i18n="|data-brand="(institution|wordmark)"|visually-hidden/.test(inner)) out.push(`${name}: <${tag}> without a name: ${m[0].slice(0, 80)}`);
  }
  let last = 0;
  for (const m of html.matchAll(/<h([1-6])\b/g)) {
    const level = Number(m[1]);
    if (last && level > last + 1) out.push(`${name}: heading jumps from h${last} to h${level}`);
    last = level;
  }
  if (!/<main\b/.test(html)) out.push(`${name}: no <main>`);
  if ((html.match(/<h1\b/g) || []).length !== 1) out.push(`${name}: not exactly one <h1>`);
  return out;
}

async function a11yChecks({ check, root }) {
  const views = path.join(root, 'views');
  const viewFiles = fs.readdirSync(views).filter((f) => f.endsWith('.html'));
  const js = filesIn(path.join(root, 'public', 'js'), /\.js$/).map((file) => ({ file: path.relative(root, file), text: fs.readFileSync(file, 'utf8') }));
  const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
  const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));

  await check('a11y: every page has its language, one main area and one top heading; headings do not skip a level', async () => {
    const problems = [];
    for (const f of viewFiles) problems.push(...viewProblems(f, fs.readFileSync(path.join(views, f), 'utf8')).filter((p) => /lang|<main>|<h1>|heading/.test(p)));
    assert.deepEqual(problems, []);
  });

  await check('a11y: form fields, buttons, links and pictures in the pages have names (label, aria-label or text)', async () => {
    const problems = [];
    for (const f of viewFiles) problems.push(...viewProblems(f, fs.readFileSync(path.join(views, f), 'utf8')).filter((p) => /label|name|alt/.test(p)));
    assert.deepEqual(problems, []);
    const keys = new Set();
    for (const f of viewFiles) for (const m of fs.readFileSync(path.join(views, f), 'utf8').matchAll(/data-i18n-(?:label|placeholder)="([^"]+)"/g)) keys.add(m[1]);
    const missing = [...keys].filter((k) => !(k in en) || !(k in th) || !String(en[k]).trim() || !String(th[k]).trim());
    assert.deepEqual(missing, [], 'every aria-label key has English and Thai words');
    const login = fs.readFileSync(path.join(views, 'login.html'), 'utf8');
    assert.match(login, /id="toggle-password"[^>]*data-i18n-label="login\.showPassword"/, 'the show-password button has a name before its script loads');
  });

  await check('a11y: nothing sets a positive tabindex (the Tab order follows the page)', async () => {
    const bad = [];
    for (const f of js) if (/tabindex['"]?\s*[:=,]\s*['"]?[1-9]|tabIndex\s*=\s*[1-9]/.test(f.text)) bad.push(f.file);
    for (const f of filesIn(path.join(root, 'server', 'lib'), /\.js$/)) if (/tabindex="[1-9]/.test(fs.readFileSync(f, 'utf8'))) bad.push(path.relative(root, f));
    for (const f of viewFiles) if (/tabindex="[1-9]/.test(fs.readFileSync(path.join(views, f), 'utf8'))) bad.push(f);
    assert.deepEqual(bad, []);
  });

  await check('a11y: the page language changes with the chosen language (app pages, front page, error pages)', async () => {
    const i18n = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'i18n.js'), 'utf8');
    assert.match(i18n, /root\.lang = lang;/);
    for (const f of ['landing-page.js', 'error-page.js']) assert.match(fs.readFileSync(path.join(root, 'server', 'lib', f), 'utf8'), /<html lang="\$\{lang\}"/, f);
    const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.match(index, /lang=/, 'the server sends app pages with the language already set');
  });

  await check('a11y: language links say their short name aloud too (EN English), so voice users can say what they see', async () => {
    const sw = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'lang-switch.js'), 'utf8');
    assert.match(sw, /'aria-label': `\$\{l\.short\} \$\{l\.label\}`/);
    assert.match(fs.readFileSync(path.join(root, 'server', 'lib', 'landing-page.js'), 'utf8'), /aria-label="\$\{attr\(`\$\{LANG_SHORT\[code\]\} \$\{LANG_LABEL\[code\]\}`\)\}"/);
    assert.match(fs.readFileSync(path.join(root, 'server', 'lib', 'error-page.js'), 'utf8'), /aria-label="\$\{LANG_SHORT\[c\]\} \$\{LANG_LABEL\[c\]\}"/);
    const bell = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'notifications.js'), 'utf8');
    assert.match(bell, /icon\('bell'\), label, ' ', badge\)/, 'the bell keeps a space between its word and its count');
    for (const [lang, dict] of [['en', en], ['th', th]]) {
      const spoken = dict['notice.titleCount'].replace('{count}', '3');
      assert.ok(spoken.startsWith(`${dict['notice.title']} 3`) || spoken.startsWith(`${dict['notice.title']}, 3`), `${lang}: the bell's spoken name starts with what it shows`);
    }
  });

  await check('a11y: tabs follow the tab pattern: one Tab stop per tab list, arrow keys, Home and End move between tabs', async () => {
    const keys = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'tab-keys.js'), 'utf8');
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) assert.ok(keys.includes(`'${key}'`), key);
    assert.match(keys, /tab\.tabIndex = want/);
    assert.match(keys, /aria-orientation/);
    const boot = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'boot.js'), 'utf8');
    assert.match(boot, /import \{ setUpTabKeys \} from '\.\/tab-keys\.js';/);
    assert.match(boot, /\n {2}setUpTabKeys\(\);/);
    const tablistPages = viewFiles.filter((f) => /role="tablist"/.test(fs.readFileSync(path.join(views, f), 'utf8')));
    for (const f of tablistPages) {
      const page = fs.readFileSync(path.join(views, f), 'utf8').match(/lazy\.js\?page=([a-z-]+)/)[1];
      assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'pages', `${page}.js`), 'utf8'), /\bboot\(/, `${f} starts through boot()`);
    }
    for (const f of js) {
      if (!/role: 'tab'/.test(f.text)) continue;
      assert.doesNotMatch(f.text, /tabindex: '0'[^)]*role: 'tab'|role: 'tab'[^)]*tabindex: '0'/, `${f.file}: every tab in the Tab order`);
    }
    const staff = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'staff.js'), 'utf8');
    assert.match(staff, /if \(e\.key !== 'ArrowRight' && e\.key !== 'ArrowLeft'\) return;\n\s+e\.preventDefault\(\);/, 'the staff page\'s own arrow keys do not move twice');
  });

  await check('a11y: pop-up windows keep the keyboard inside and give focus back when closed', async () => {
    const bad = [];
    for (const f of js) {
      if (/h\('dialog'/.test(f.text) && !/\.showModal\(\)/.test(f.text)) bad.push(`${f.file}: a <dialog> opened without showModal()`);
      if (/\.show\(\)/.test(f.text) && /h\('dialog'/.test(f.text)) bad.push(`${f.file}: dialog.show() does not hold focus`);
      if (/h\('(?!dialog')[a-z]+', \{[^\n]*role: '(alert)?dialog'/.test(f.text) && !/holdFocus\(/.test(f.text)) bad.push(`${f.file}: a layer with role "dialog" that does not hold focus`);
    }
    assert.deepEqual(bad, []);
    const dom = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'dom.js'), 'utf8');
    assert.match(dom, /export function holdFocus\(layer\)/);
    assert.match(dom, /el\.inert = true/);
    assert.match(dom, /back\.focus\(\)/);
  });

  await check('a11y: messages that appear after an action are announced (status, alert or live region)', async () => {
    const bad = [];
    for (const f of viewFiles) {
      for (const t of tags(fs.readFileSync(path.join(views, f), 'utf8'))) {
        const id = attr(t.attrs, 'id') || '';
        if (!/-(message|error|msg|result)$/.test(id) || /field__error/.test(attr(t.attrs, 'class') || '')) continue;
        if (!/\srole="(status|alert)"|\saria-live="(polite|assertive)"/.test(` ${t.attrs}`)) bad.push(`${f}: #${id}`);
      }
    }
    assert.deepEqual(bad, []);
    const toast = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'toast.js'), 'utf8');
    assert.match(toast, /'aria-live': 'polite'/);
    assert.match(toast, /role: tone === 'error' \? 'alert' : 'status'/);
  });

  await check('a11y: every focused control shows a ring (no outline removed without another visible mark)', async () => {
    const rules = cssRules(root);
    const reset = rules.find((r) => r.file === path.join('base', 'reset.css') && r.selector === ':focus-visible');
    assert.ok(reset && /solid/.test(reset.decl.outline) && parseFloat(reset.decl.outline) >= 2, 'a 2px ring for every focused control');
    const bad = [];
    for (const r of rules) {
      if (!/^(none|0)$/.test(r.decl.outline || '')) continue;
      if (/(title|alert|heading)\b[^,]*:focus$/.test(r.selector)) continue;
      const own = r.decl['box-shadow'] && r.decl['box-shadow'] !== 'none';
      const base = r.selector.split(/[\s>]+/).find((p) => p.startsWith('.')) || r.selector;
      const cls = base.replace(/:.*$/, '').replace(/\[.*$/, '');
      const other = rules.some((x) => x !== r && x.selector.includes(cls.split(' ')[0].replace(/__.*$/, '')) && /:focus-(within|visible)/.test(x.selector) && ((x.decl.outline && !/^(none|0)/.test(x.decl.outline)) || (x.decl['box-shadow'] && x.decl['box-shadow'] !== 'none')));
      if (!own && !other) bad.push(`${r.file}: ${r.selector}`);
    }
    assert.deepEqual(bad, []);
  });

  await check('a11y: buttons, chips and small controls are at least 24px; small check boxes sit inside a bigger label', async () => {
    const rules = cssRules(root);
    const px = (v) => {
      const m = String(v || '').match(/^([\d.]+)(px|rem)$/);
      return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : null;
    };
    const bad = [];
    for (const r of rules) {
      const control = /(^|[\s,>])(button|\.btn(--sm|--lg)?|\.chip|\.icon-btn|\.segmented button|\.field__action|[.\w-]*__(close|arrow|go|open|toggle))(\b|:|$)/.test(r.selector) && !/\.icon\b|svg|::|small|span\b/.test(r.selector);
      const box = /\binput\b/.test(r.selector) && !/::|:focus|:checked/.test(r.selector);
      for (const prop of ['height', 'min-height', 'width', 'min-width']) {
        const v = px(r.decl[prop]);
        if (v === null || v >= 24) continue;
        if (control) bad.push(`${r.file}: ${r.selector} ${prop} ${v}px`);
        if (box && /(^|,\s*)input\b/.test(r.selector)) bad.push(`${r.file}: ${r.selector} ${prop} ${v}px`);
      }
    }
    assert.deepEqual(bad, []);
    const btn = rules.find((r) => r.selector === '.btn--sm');
    assert.ok(px(btn.decl['min-height']) >= 24);
  });

  await check('a11y: the two grade lines differ by more than colour (the running GPA is dashed, in the chart and its key)', async () => {
    const rules = cssRules(root);
    const line = rules.find((r) => r.file.endsWith('grades.css') && r.selector === 'polyline.gp-line--cum');
    assert.ok(line && line.decl['stroke-dasharray'], 'the line is dashed');
    const key = rules.find((r) => r.file.endsWith('grades.css') && r.selector === '.gp-key.gp-line--cum');
    assert.match(key.decl.background || '', /repeating-linear-gradient/, 'its key in the legend is dashed too');
    const { color } = palette(root);
    const page = rules.find((r) => r.file.endsWith('grades.css') && r.decl['--gp-term']);
    for (const name of ['--gp-term', '--gp-cum']) assert.ok(contrast(color(page.decl[name]), [255, 255, 255, 1]) >= 3, `${name} stands out from white (3:1)`);
  });

  await check('a11y: white panels on the dark public pages (apply, outside evaluation) set their own dark text', async () => {
    const rules = cssRules(root);
    const { color } = palette(root);
    const dark = viewFiles.filter((f) => /<body class="auth-page"/.test(fs.readFileSync(path.join(views, f), 'utf8')));
    const bad = [];
    for (const f of dark) {
      const sheets = [...fs.readFileSync(path.join(views, f), 'utf8').matchAll(/href="\/css\/pages\/([\w-]+\.css)"/g)].map((m) => path.join('pages', m[1])).filter((s) => !s.endsWith('auth.css'));
      for (const r of rules) {
        if (!sheets.includes(r.file) || !/(^|[\s,])\.[\w-]*panel\b/.test(r.selector)) continue;
        const bg = color(r.decl.background || r.decl['background-color']);
        if (!bg || bg[3] < 1 || contrast(bg, color('var(--c-on-dark)')) >= 3) continue;
        const fg = color(r.decl.color);
        if (!fg || contrast(fg, bg) < 4.5) bad.push(`${f}: ${r.file} ${r.selector}`);
      }
      for (const r of rules) {
        if (!sheets.includes(r.file) || !/^\.(ap|ie)-(head|bar) /.test(r.selector)) continue;
        const fg = color(r.decl.color);
        if (fg && contrast(fg, color('var(--c-navy-soft)')) < 4.5) bad.push(`${f}: ${r.file} ${r.selector} on the dark page`);
      }
    }
    assert.deepEqual(bad, []);
    assert.ok(dark.includes('apply.html') && dark.includes('intern-evaluate.html'));
  });

  await check('a11y: the full-screen check-in code keeps focus inside and gives it back when closed', async () => {
    const f = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance-teach.js'), 'utf8');
    assert.match(f, /const release = holdFocus\(layer\);/);
    assert.match(f, /layer\.remove\(\);\n\s+release\(\);/);
  });

  await check('a11y: the public menu button is in the Tab order only where it is shown (narrow windows)', async () => {
    const rules = cssRules(root);
    assert.ok(rules.some((r) => r.file.endsWith('site-public.css') && /(^|, )\.st-menu__toggle$/.test(r.selector.split(',').map((s) => s.trim()).join(', ')) && r.decl.display === 'none'), 'hidden on wide windows');
    assert.ok(rules.some((r) => r.file.endsWith('site-public.css') && r.selector === '.st-menu__toggle' && r.decl.display === 'block'), 'back on narrow windows');
  });
}

const TEXT_PAIRS = [
  ['--c-text', '--c-surface'], ['--c-text', '--c-bg'], ['--c-text-2', '--c-surface'], ['--c-text-2', '--c-bg'], ['--c-text-2', '--c-surface-2'],
  ['--c-text-3', '--c-surface'], ['--c-text-3', '--c-bg'], ['--c-text-3', '--c-surface-2'], ['--c-text-2', '--c-info-bg'], ['--c-text', '--c-info-bg'],
  ['--c-primary-strong', '--c-surface'], ['--c-primary-strong', '--c-info-bg'], ['--c-primary-strong', '--c-surface-2'], ['--c-primary-strong', '--c-bg'],
  ['--c-success-text', '--c-surface'], ['--c-success-text', '--c-success-bg'], ['--c-warn-text', '--c-surface'], ['--c-warn-text', '--c-warn-bg'],
  ['--c-danger-text', '--c-surface'], ['--c-danger-text', '--c-danger-bg'], ['--c-danger', '--c-surface'],
  ['--c-on-dark', '--c-navy'], ['--c-on-dark', '--c-navy-soft'], ['--c-on-dark-2', '--c-navy'], ['--c-on-dark-2', '--c-navy-soft'], ['--c-accent', '--c-navy'],
  ['#fff', '--c-primary-strong'], ['#fff', '--c-danger'], ['#fff', '--c-navy-soft'], ['#fff', '--c-success-text'],
  ['--c-navy-soft', '#D5E9FC'], ['--c-danger-text', '#F9D6D9'],
];

const UI_PAIRS = [
  ['--c-focus', '--c-surface'], ['--c-focus', '--c-bg'], ['--c-focus', '--c-surface-2'], ['--c-focus', '--c-info-bg'], ['--c-focus', '--c-navy'],
  ['--c-focus', '--c-navy-soft'], ['--c-focus', '--c-violet'], ['--c-focus', '--c-success-bg'], ['--c-focus', '--c-warn-bg'], ['--c-focus', '--c-danger-bg'],
  ['--c-primary-strong', '--c-surface'], ['--c-primary-strong', '--c-bg'], ['--c-accent', '--c-navy'], ['--c-accent', '--c-navy-soft'],
  ['--c-line-control', '--c-surface'], ['--c-line-control', '--c-surface-2'], ['--c-line-control', '--c-bg'],
  ['--c-line-dark-control', '--c-navy'], ['--c-line-dark-control', '--c-navy-soft'],
  ['--c-success', '--c-success-bg'], ['--c-danger', '--c-danger-bg'], ['--c-warn-text', '--c-warn-bg'],
  ['#fff', '--c-success'], ['#fff', '--c-warn'], ['#fff', '--c-danger'],
];

const ICON_ONLY = /^(\.tile(--[\w-]+)?|\.quick-tile__icon--[\w-]+|\.signer--[\w-]+ \.signer__icon|\.confirm__icon(--[\w-]+)?|\.device__icon|\.case-step--active \.case-step__dot|\.step__dot|\.notice__icon--[\w-]+)$/;

const EMPTY_DOT = new Set(['.step__dot']);


async function a11yContrastChecks({ check, root }) {
  const { color, tokens } = palette(root);
  const val = (name) => color(name.startsWith('--') ? `var(${name})` : name);
  const ratio = (a, b) => contrast(val(a), val(b));

  await check('a11y contrast: text colours on the surfaces they are used on reach 4.5:1 (normal text)', async () => {
    const low = TEXT_PAIRS.map(([fg, bg]) => [fg, bg, ratio(fg, bg)]).filter(([, , r]) => r < 4.5).map(([fg, bg, r]) => `${fg} on ${bg}: ${r.toFixed(2)}`);
    assert.deepEqual(low, []);
  });

  await check('a11y contrast: focus rings, field borders and state icons reach 3:1 against what is around them', async () => {
    assert.ok(tokens['--c-line-control'], 'a border colour for fields');
    const low = UI_PAIRS.map(([fg, bg]) => [fg, bg, ratio(fg, bg)]).filter(([, , r]) => r < 3).map(([fg, bg, r]) => `${fg} on ${bg}: ${r.toFixed(2)}`);
    assert.deepEqual(low, []);
    const rules = cssRules(root);
    for (const sel of ['.field__input', '.gs-input', '.ct-input']) {
      const r = rules.find((x) => x.selector === sel && x.decl.border);
      assert.ok(r, sel);
      assert.match(r.decl.border, /var\(--c-line-control\)/, `${sel}: its border shows where to type`);
    }
    const dark = rules.find((x) => x.selector === '.auth .field__input' && x.decl['border-color']);
    assert.match(dark.decl['border-color'], /var\(--c-line-dark-control\)/, 'sign-in fields on the dark page show their edges');
  });

  await check('a11y contrast: every rule that sets both text and background colour reaches 4.5:1 (3:1 for icon-only tiles)', async () => {
    const low = [];
    for (const r of cssRules(root)) {
      const fg = color(r.decl.color);
      const bgRaw = r.decl['background-color'] || r.decl.background;
      const bg = color(bgRaw);
      if (!fg || !bg || bg[3] < 1) continue;
      if (EMPTY_DOT.has(r.selector)) continue;
      const need = ICON_ONLY.test(r.selector) ? 3 : 4.5;
      const got = contrast(fg, bg);
      if (got < need) low.push(`${r.file}: ${r.selector} ${got.toFixed(2)} < ${need}`);
    }
    assert.deepEqual(low, []);
  });

  await check('a11y contrast: focus styles use a ring that reaches 3:1 (not a faint glow alone)', async () => {
    const bad = [];
    for (const r of cssRules(root)) {
      if (!/:focus(-visible|-within)?\b/.test(r.selector)) continue;
      const ring = r.decl.outline && !/^(none|0)/.test(r.decl.outline) ? r.decl.outline : null;
      const shadow = r.decl['box-shadow'];
      const dark = r.selector.split(',').every((s) => DARK.test(s.trim()));
      const against = dark ? [val('--c-navy'), val('--c-navy-soft')] : [val('--c-surface'), val('--c-bg')];
      const passes = (c) => c && c[3] === 1 && against.every((bg) => contrast(c, bg) >= 3);
      if (ring) {
        const c = color((ring.match(/(var\([^)]+\)|#[0-9a-f]{3,6}|rgba?\([^)]+\))/i) || [])[1]);
        if (c && !passes(c)) bad.push(`${r.file}: ${r.selector} ring ${contrast(c, against[0]).toFixed(2)}`);
        continue;
      }
      if (shadow && shadow !== 'none') {
        const layers = shadow.split(/,(?![^(]*\))/).map((l) => color((l.match(/(var\([^)]+\)|#[0-9a-f]{3,6}|rgba?\([^)]+\))/i) || [])[1]));
        const border = color(r.decl['border-color']);
        if (!layers.some(passes) && !(border && passes(border))) bad.push(`${r.file}: ${r.selector} glow only`);
      }
    }
    assert.deepEqual(bad, []);
  });
}

module.exports = { a11yChecks, a11yContrastChecks, contrast, palette, cssRules };
