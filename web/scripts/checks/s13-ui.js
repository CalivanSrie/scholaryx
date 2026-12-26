'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function cssFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return cssFiles(full);
    return d.name.endsWith('.css') ? [full] : [];
  });
}

function rulesOf(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().replace(/\s+/g, ' ');
    if (selector.startsWith('@')) continue;
    const decls = [];
    for (const part of m[2].split(';')) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      decls.push([part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()]);
    }
    out.push({ selector, decls });
  }
  return out;
}

function sheets(root) {
  const dir = path.join(root, 'public', 'css');
  return cssFiles(dir).map((file) => ({ file: path.relative(dir, file), text: fs.readFileSync(file, 'utf8') }));
}

function topLevel(value) {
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

function splitArgs(inner) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function fitsMin(min) {
  const v = min.replace(/\s+/g, ' ').trim();
  if (v === '0' || v === '0px' || v === '0rem') return true;
  if (/^min\(/.test(v)) return splitArgs(v.slice(4, -1)).some((a) => a === '100%' || fitsMin(a));
  if (/^max\(/.test(v)) return splitArgs(v.slice(4, -1)).every((a) => fitsMin(a));
  if (/^calc\(\(100% - [0-9.]+(rem|px)\) \/ [0-9]+\)$/.test(v)) return true;
  return false;
}

function badTracks(value) {
  const bad = [];
  const visit = (track) => {
    if (/^repeat\(/.test(track)) {
      const args = splitArgs(track.slice(7, -1));
      for (const t of topLevel(args.slice(1).join(' '))) visit(t);
      return;
    }
    if (/^minmax\(/.test(track)) {
      const [min, max] = splitArgs(track.slice(7, -1));
      if (/fr$/.test(max) && !fitsMin(min)) bad.push(track);
      return;
    }
    if (/^[0-9.]+fr$/.test(track)) bad.push(track);
  };
  for (const t of topLevel(value)) visit(t);
  return bad;
}

const MOVES = /^(transform|translate|scale|width|height|min-width|min-height|max-width|max-height|inline-size|block-size|padding|padding-[a-z-]+|margin|margin-[a-z-]+|font-size|font-weight|font|letter-spacing|word-spacing|line-height|border-width|border|border-(top|right|bottom|left|block|inline)(-width)?|border-[a-z-]+-width|top|right|bottom|left|inset|inset-[a-z-]+|gap|row-gap|column-gap)$/;
const ACTIVE = /:(hover|focus|focus-visible|focus-within|active)\b/;
const PICKED = /\[aria-(pressed|selected|checked|expanded)(=[^\]]*)?\]|:checked\b/;

function geometryOnHover(list) {
  const found = [];
  for (const { file, text } of list) {
    for (const { selector, decls } of rulesOf(text)) {
      if (!ACTIVE.test(selector)) continue;
      for (const [name, value] of decls) {
        if (!MOVES.test(name)) continue;
        if (/^(transform|translate|scale)$/.test(name) && (value === 'none' || /^rotate\([^)]*\)$/.test(value))) continue;
        if (/^border/.test(name) && !/[0-9]/.test(value.replace(/var\([^)]*\)|rgb\([^)]*\)|#[0-9a-f]+/gi, ''))) continue;
        found.push(`${file}: ${selector} { ${name}: ${value} }`);
      }
    }
  }
  return found;
}

function weightOnPick(list) {
  const found = [];
  for (const { file, text } of list) {
    for (const { selector, decls } of rulesOf(text)) {
      if (!PICKED.test(selector)) continue;
      for (const [name, value] of decls) if (/^(font-weight|font-size|letter-spacing|padding|padding-[a-z-]+|border-width)$/.test(name)) found.push(`${file}: ${selector} { ${name}: ${value} }`);
    }
  }
  return found;
}

const WIDE_ONLY_ROWS = new Set(['.reclists__row']);

function gridMinimums(list) {
  const found = [];
  for (const { file, text } of list) {
    for (const { selector, decls } of rulesOf(text)) {
      if (WIDE_ONLY_ROWS.has(selector)) continue;
      for (const [name, value] of decls) {
        if (name !== 'grid-template-columns' && name !== 'grid-auto-columns') continue;
        for (const t of badTracks(value)) found.push(`${file}: ${selector} (${t})`);
      }
    }
  }
  return found;
}

function pxFonts(list) {
  const found = [];
  for (const { file, text } of list) {
    for (const { selector, decls } of rulesOf(text)) {
      for (const [name, value] of decls) if ((name === 'font-size' || name === 'font') && /\b[0-9.]+px\b/.test(value)) found.push(`${file}: ${selector} { ${name}: ${value} }`);
    }
  }
  return found;
}

const SIZED = /^(width|height|min-width|min-height|max-width|max-height|inline-size|block-size|min-inline-size|max-inline-size|padding|padding-[a-z-]+|margin|margin-[a-z-]+|gap|row-gap|column-gap|grid-gap|top|right|bottom|left|inset|inset-[a-z-]+|font-size|font|line-height|border-radius|border-[a-z-]+-radius|flex|flex-basis|grid-template-columns|grid-template-rows|grid-auto-columns|grid-auto-rows|letter-spacing|text-indent|scroll-padding[a-z-]*|scroll-margin[a-z-]*)$/;

const PX_PINNED = new Set(['.ov-grid gap']);

function pxSizes(list) {
  const found = [];
  for (const { file, text } of list) {
    for (const { selector, decls } of rulesOf(text)) {
      for (const [name, value] of decls) {
        if (!SIZED.test(name) || PX_PINNED.has(`${selector} ${name}`)) continue;
        const big = [...value.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, '').matchAll(/(^|[^0-9.a-z-])(-?[0-9.]+)px\b/gi)].map((m) => Math.abs(Number(m[2]))).filter((n) => n >= 4 && !(n >= 999 && /radius/.test(name)));
        if (big.length) found.push(`${file}: ${selector} { ${name}: ${value} }`);
      }
    }
  }
  return found;
}

function undefinedVars(list, extra) {
  const defined = new Set(extra);
  for (const { text } of list) for (const m of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]);
  const found = [];
  for (const { file, text } of list) {
    for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*\)/g)) if (!defined.has(m[1])) found.push(`${file}: ${m[1]}`);
  }
  return [...new Set(found)];
}

function setByScript(root) {
  const out = new Set();
  const scan = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) scan(full);
      else if (/\.(js|html)$/.test(d.name)) for (const m of fs.readFileSync(full, 'utf8').matchAll(/['"`(\s](--[a-z][a-z0-9-]+)['"`:]/g)) out.add(m[1]);
    }
  };
  for (const dir of [path.join(root, 'public', 'js'), path.join(root, 'views'), path.join(root, 'server')]) if (fs.existsSync(dir)) scan(dir);
  return out;
}

function phoneRules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const m of clean.matchAll(/@media \(max-width: 959\.98px\) \{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) out.push(...rulesOf(m[1]));
  return out;
}

function demoBannerRules(root) {
  return rulesOf(fs.readFileSync(path.join(root, 'public', 'css', 'components', 'demo-banner.css'), 'utf8'));
}

async function s13UiChecks({ check, root }) {
  const list = sheets(root);

  await check('s13 ui: no hover, focus or press rule moves or resizes anything (shadow, colour and outline only), so nothing jumps under the pointer', async () => {
    const found = geometryOnHover(list);
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: a picked chip, tab, radio or toggle keeps its text weight and padding, so its neighbours do not shift when it is picked', async () => {
    const found = weightOnPick(list);
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: every grid column that stretches (fr) may shrink to the width it has: minmax(0, …) or minmax(min(100%, …), …), never a bare fr or a fixed minimum', async () => {
    const found = gridMinimums(list);
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: no font size is set in px (rem follows the reader\'s own text size and zoom)', async () => {
    const found = pxFonts(list);
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: sizes, spacing and corners are in rem (px only for hairlines of 3px or less, shadows and screen-width breakpoints), so they follow the reader\'s text size', async () => {
    const found = pxSizes(list);
    assert.deepEqual(found, [], `${found.length} rule(s):\n${found.join('\n')}`);
  });

  await check('s13 ui: every CSS variable a style reads without a fallback is defined, so no colour or size silently falls back to the default', async () => {
    const found = undefinedVars(list, setByScript(root));
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: no shown button or tab in a page\'s HTML is empty, so its name is in the first paint (no blank tab that fills in later) and screen readers can name it', async () => {
    const views = path.join(root, 'views');
    const found = [];
    for (const file of fs.readdirSync(views).filter((f) => f.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(views, file), 'utf8');
      for (const m of html.matchAll(/<(button|a)\b([^>]*)>\s*<\/\1>/g)) {
        const attrs = m[2];
        if (/\shidden(\s|=|$)/.test(attrs) || /\s(data-i18n|data-i18n-label|aria-label|aria-labelledby)=/.test(attrs)) continue;
        if (m[1] === 'a' && !/\srole="tab"|\sclass="[^"]*\bbtn\b/.test(attrs)) continue;
        found.push(`${file}: <${m[1]}${attrs}>`);
      }
    }
    assert.deepEqual(found, [], found.join('\n'));
  });

  await check('s13 ui: the round notification bell never covers the "needs your attention" items: they open in a modal pop-up above the page (owner decision 13B), and no inline box is left under the bell', async () => {
    const shell = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'shell.css'), 'utf8');
    assert.ok(!rulesOf(shell).some((r) => /(^|[\s,])\.attention\b/.test(r.selector)), 'no inline attention box rule');
    assert.ok(!phoneRules(shell).some((r) => /(^|[\s,])\.attention\b/.test(r.selector)), 'no phone rule for an inline box');
    const popup = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'attention-dialog.js'), 'utf8');
    assert.match(popup, /dialog\.showModal\(\)/, 'the items open in a modal dialog, which sits above the bell');
  });

  await check('s13 ui: the demo banner uses the shared colours and type scale (no colours of its own) and stays in the page flow, so it never covers the page', async () => {
    const rules = demoBannerRules(root);
    const own = rules.flatMap(({ selector, decls }) => decls.filter(([n, v]) => /^(color|background|background-color|border|border-bottom)$/.test(n) && /#[0-9a-f]{3,8}\b/i.test(v)).map(([n, v]) => `${selector} { ${n}: ${v} }`));
    assert.deepEqual(own, [], own.join('\n'));
    const banner = rules.find((r) => r.selector === '.demo-banner');
    assert.ok(banner, 'the banner has a rule');
    const pos = (banner.decls.find(([n]) => n === 'position') || [])[1];
    assert.ok(!/fixed|sticky/.test(pos || ''), `the banner stays in the page flow (position: ${pos})`);
    const tops = rules.filter((r) => r.selector === '.demo-banner').flatMap((r) => r.decls).filter(([n]) => n === 'padding' || n === 'padding-block').map(([, v]) => v);
    assert.ok(tops.length === 2 && tops.every((v) => v.startsWith('calc(env(safe-area-inset-top) + ')), `in the mobile app the banner starts under the clock (${tops.join(' | ')})`);
    const shell = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'shell.css'), 'utf8');
    assert.doesNotMatch(shell, /safe-area-inset-top/, 'below the banner the page head leaves no second gap for the clock');
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'base', 'tokens.css'), 'utf8'), /--top-inset: env\(safe-area-inset-top\);/);
    const text = rules.filter((r) => r.selector.includes('.demo-banner__text')).flatMap((r) => r.decls).filter(([n]) => n === 'font-size').map(([, v]) => v);
    assert.ok(text.length && text.every((v) => /^var\(--fs-/.test(v)), `the banner text uses the type scale (${text.join(', ')})`);
  });
}

module.exports = { s13UiChecks, rulesOf, badTracks, geometryOnHover, weightOnPick, gridMinimums, pxFonts, pxSizes, undefinedVars };
