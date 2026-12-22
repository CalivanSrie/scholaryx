'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { nullInserts } = require('./ux-teacher');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

function jsFiles(root) {
  const base = path.join(root, 'public', 'js');
  const out = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) walk(full);
    else if (d.name.endsWith('.js')) out.push(path.relative(base, full).split(path.sep).join('/'));
  });
  walk(base);
  return out.sort();
}

function skipString(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j += 1) {
    if (src[j] === '\\') j += 1;
    else if (src[j] === q) return j;
  }
  return src.length;
}

function closing(src, at) {
  const open = src[at];
  const close = { '(': ')', '[': ']', '{': '}' }[open];
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') i = skipString(src, i);
    else if (c === open) depth += 1;
    else if (c === close && --depth === 0) return i;
  }
  return src.length;
}

function topArgs(src, open) {
  const out = [];
  let cur = '';
  let depth = 0;
  const end = closing(src, open);
  for (let i = open + 1; i < end; i += 1) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const j = skipString(src, i);
      cur += src.slice(i, j + 1);
      i = j;
      continue;
    }
    if ('([{'.includes(c)) depth += 1;
    if (')]}'.includes(c)) depth -= 1;
    if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

const flatten = (text) => {
  let out = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      const j = skipString(text, i);
      if (!depth) out += "''";
      i = j;
      continue;
    }
    if ('([{'.includes(c)) {
      if (!depth) out += c;
      depth += 1;
    } else if (')]}'.includes(c)) {
      depth -= 1;
      if (!depth) out += c;
    } else if (!depth) out += c;
  }
  return out;
};

function ownBody(src, open) {
  const end = closing(src, open);
  let out = '';
  for (let i = open + 1; i < end; i += 1) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const j = skipString(src, i);
      out += "''";
      i = j;
      continue;
    }
    if (c === '{') {
      const before = src.slice(Math.max(open, i - 200), i).trimEnd();
      let nested = before.endsWith('=>');
      if (!nested && before.endsWith(')')) {
        let depth = 0;
        let j = before.length - 1;
        for (; j >= 0; j -= 1) {
          if (before[j] === ')') depth += 1;
          else if (before[j] === '(' && --depth === 0) break;
        }
        nested = !/\b(if|for|while|switch|catch|with)\s*$/.test(before.slice(0, j));
      }
      if (nested) {
        i = closing(src, i);
        continue;
      }
    }
    out += c;
  }
  return out;
}

function nullableNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/function\s+([\w$]+)\s*\([^)]*\)\s*\{/g)) {
    if (/\breturn null;/.test(ownBody(src, m.index + m[0].length - 1))) names.add(m[1]);
  }
  for (const m of src.matchAll(/const\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*=>\s*(?!\{)/g)) {
    const start = m.index + m[0].length;
    const body = flatten(src.slice(start, src.indexOf(';\n', start) + 1 || undefined));
    if (/(^|[?:]\s*)null\s*\)*;?$/.test(body.trim()) || /\?\s*null\s*:/.test(body)) names.add(m[1]);
  }
  return names;
}

function maybeNullVars(src) {
  const names = new Set();
  for (const m of src.matchAll(/const\s+([\w$]+)\s*=\s*/g)) {
    const start = m.index + m[0].length;
    const stop = src.indexOf(';\n', start);
    const body = flatten(src.slice(start, stop < 0 ? undefined : stop)).trim();
    if (/[?:]\s*null$/.test(body) || /\?\s*null\s*:/.test(body)) names.add(m[1]);
  }
  return names;
}

function looseChildren(src) {
  const found = [];
  const calls = nullableNames(src);
  const vars = maybeNullVars(src);
  const line = (at) => src.slice(0, at).split('\n').length;
  for (const hit of nullInserts(src)) found.push(hit);
  for (const m of src.matchAll(/\.(replaceChildren|append|prepend|before|after)\(/g)) {
    const open = m.index + m[0].length - 1;
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const lead = src.slice(lineStart, m.index);
    for (const arg of topArgs(src, open)) {
      if (arg.startsWith('...')) continue;
      const flat = flatten(arg);
      const call = /^(?:await\s+)?([\w$]+)\(\)$/.exec(flat);
      if (call && calls.has(call[1])) found.push(`line ${line(m.index)}: ${call[1]}() may give null`);
      if (/^[\w$]+$/.test(arg) && vars.has(arg) && !new RegExp(`(\\bif \\(|&& |\\? )${arg}\\b|\\b${arg} &&`).test(lead)) found.push(`line ${line(m.index)}: ${arg} may be null`);
      if (/(^|[?:]\s*)[\w$.]+\.(map|filter)\(\)\s*(:|$)/.test(flat)) found.push(`line ${line(m.index)}: a list is written as text`);
    }
  }
  return found;
}

function switchedOffWhileSending(root) {
  const out = [];
  for (const file of jsFiles(root)) {
    const src = read(root, 'public', 'js', file);
    const lines = src.split('\n');
    lines.forEach((text, i) => {
      if (/\.disabled = (busy|on);/.test(text) || /toggleAttribute\('aria-busy'/.test(text)) out.push(`${file}:${i + 1}`);
      const on = /([\w$]+)\.disabled = true;/.exec(text);
      if (!on) return;
      if (new RegExp(`(const|let) ${on[1]} = h\\('input'`).test(src)) return;
      if (lines.slice(i + 1, i + 30).some((x) => x.includes(`${on[1]}.disabled = false;`))) out.push(`${file}:${i + 1} ${on[1]}`);
    });
  }
  return out;
}

function loadShowCurrent(root) {
  const src = read(root, 'public', 'js', 'core', 'nav.js');
  const at = src.indexOf('function showCurrent(');
  assert.ok(at >= 0, 'nav.js has showCurrent');
  const text = src.slice(at, closing(src, src.indexOf('{', at)) + 1);
  return new Function(`${text}\nreturn showCurrent;`)();
}

function fakeMenu(groups, currentAt, height) {
  const rows = [];
  let y = 0;
  groups.forEach((count, g) => {
    if (g) y += 16;
    rows.push({ top: y, height: 18, kind: 'h2' });
    y += 22;
    for (let n = 0; n < count; n += 1) {
      if (n) y += 4;
      rows.push({ top: y, height: 46, kind: 'li' });
      y += 46;
    }
  });
  const total = y;
  const items = rows.filter((r) => r.kind === 'li');
  const current = items[currentAt];
  const boxTop = 200;
  let scroll = 0;
  const rect = (r) => ({ top: boxTop + r.top - scroll, bottom: boxTop + r.top + r.height - scroll, height: r.height });
  const list = {
    get scrollTop() { return scroll; },
    set scrollTop(v) { scroll = Math.max(0, Math.min(total - height, v)); },
    scrollHeight: total,
    clientHeight: height,
    getBoundingClientRect: () => ({ top: boxTop, bottom: boxTop + height, height }),
    querySelector: () => ({ getBoundingClientRect: () => rect(current) }),
    querySelectorAll: () => rows.map((r) => ({ getBoundingClientRect: () => rect(r) })),
  };
  return { list, rows, current, boxTop, height, scrollNow: () => scroll };
}

async function uxFollowupChecks({ check, root }) {
  await check('ux-followup: no page hands a part that may be missing (null) or a whole list straight to replaceChildren/append, so the words "null" or "[object HTMLElement]" never show', () => {
    const bad = [];
    for (const file of jsFiles(root)) for (const hit of looseChildren(read(root, 'public', 'js', file))) bad.push(`${file} ${hit}`);
    assert.deepEqual(bad, []);
  });

  await check('ux-followup: cancelling a transferred credit asks for the reason in the system\'s own box, and no page uses the browser\'s confirm, alert or prompt box', () => {
    for (const file of jsFiles(root)) assert.doesNotMatch(read(root, 'public', 'js', file), /window\.(confirm|alert|prompt)\(/, file);
    const page = read(root, 'public', 'js', 'pages', 'credit-transfer.js');
    assert.match(page, /import \{ reasonBox \} from '\.\.\/components\/confirm\.js';/);
    assert.match(page, /const reason = await reasonBox\(t\('transfer\.voidReason'\), \{.*confirmLabel: t\('transfer\.void'\).*danger: true \}\);\n\s*if \(!reason\) return;/);
    const box = read(root, 'public', 'js', 'components', 'confirm.js');
    assert.match(box, /export function reasonBox\(label,/);
    assert.match(box, /if \(!text\) \{\n\s*event\.preventDefault\(\);\n\s*input\.setAttribute\('aria-invalid', 'true'\);\n\s*error\.hidden = false;/);
    assert.match(box, /dialog\.addEventListener\('close', \(\) => \{ dialog\.remove\(\); resolve\(answer\); \}\);/);
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
      for (const key of ['transfer.voidReason', 'transfer.void', 'common.back', 'form.error.required', 'common.confirmRemoveTitle']) assert.ok(dict[key], `${lang} ${key}`);
    }
  });

  await check('ux-followup: buttons on every page, the competency and graduation office pages included, show aria-busy while sending instead of being switched off and losing keyboard focus', () => {
    assert.deepEqual(switchedOffWhileSending(root), []);
    for (const [file, name] of [['pages/competency-office.js', 'submit'], ['pages/graduation-office.js', 'save'], ['pages/graduation-office.js', 'ask']]) {
      assert.match(read(root, 'public', 'js', file), new RegExp(`${name}\\.setAttribute\\('aria-busy', 'true'\\);`), `${file} ${name}`);
    }
    assert.match(read(root, 'public', 'js', 'components', 'file-dialog.js'), /if \(busy\) confirm\.setAttribute\('aria-busy', 'true'\);/);
  });

  await check('ux-followup: every page outside the signed-in menu (the outside internship evaluator\'s page included) carries the Scholaryx credit line', () => {
    const views = fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html'));
    assert.ok(views.includes('intern-evaluate.html'));
    const missing = views.filter((f) => {
      const html = read(root, 'views', f);
      return !html.includes('id="app-nav"') && !html.includes('Scholaryx · Powered by <strong>ArkadianHaus</strong>');
    });
    assert.deepEqual(missing, []);
  });

  await check('ux-followup: the desktop menu scrolls the open page fully into view and never leaves a menu row cut in half under the notifications button', () => {
    const showCurrent = loadShowCurrent(root);
    const groups = [3, 7, 5, 8, 4];
    const count = groups.reduce((a, b) => a + b, 0);
    const problems = [];
    for (const height of [300, 420]) {
      for (let n = 0; n < count; n += 1) {
        const m = fakeMenu(groups, n, height);
        showCurrent(m.list);
        const s = m.scrollNow();
        const top = m.current.top - s;
        if (top < 0 || top + m.current.height > height) problems.push(`${height}/${n}: the open page is not fully shown`);
        const max = m.list.scrollHeight - height;
        const clean = m.rows.some((r) => r.top <= max && r.top <= m.current.top && m.current.top + m.current.height - r.top <= height);
        const cut = m.rows.find((r) => r.top - s < 0 && r.top + r.height - s > 0);
        if (clean && cut) problems.push(`${height}/${n}: a row is cut at the top`);
      }
    }
    assert.deepEqual(problems, []);
  });
}

module.exports = { uxFollowupChecks, looseChildren };
