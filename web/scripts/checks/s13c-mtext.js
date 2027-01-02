// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { rulesOf } = require('./s13-ui');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function cssFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return cssFiles(full);
    return d.name.endsWith('.css') ? [full] : [];
  });
}

function ordered(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  let i = 0;
  const push = (media, body) => {
    for (const r of rulesOf(body)) out.push({ ...r, media, at: out.length });
  };
  while (i < clean.length) {
    const open = clean.indexOf('{', i);
    if (open < 0) break;
    const head = clean.slice(i, open).trim();
    let depth = 0;
    let end = open;
    for (; end < clean.length; end++) {
      if (clean[end] === '{') depth++;
      else if (clean[end] === '}' && --depth === 0) break;
    }
    if (head.startsWith('@media') || head.startsWith('@supports')) push(head.replace(/\s+/g, ' '), clean.slice(open + 1, end));
    else if (!head.startsWith('@')) push('', clean.slice(i, end + 1));
    i = end + 1;
  }
  return out;
}

const selectorsOf = (r) => r.selector.split(',').map((s) => s.trim());
const declOf = (r, prop) => {
  const hit = r.decls.filter(([p]) => p === prop);
  return hit.length ? hit[hit.length - 1][1] : undefined;
};

function remOf(value, tokens) {
  const v = String(value || '').trim();
  const token = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (token) return remOf(tokens[token[1]], tokens);
  let m = /^([0-9.]+)rem$/.exec(v);
  if (m) return Number(m[1]);
  m = /^([0-9.]+)px$/.exec(v);
  if (m) return Number(m[1]) / 16;
  if (v === 'smaller' || v === 'small') return 13 / 16;
  if (v === 'x-small' || v === 'xx-small') return 10 / 16;
  return NaN;
}

const phoneish = (media) => media === '' || (media.startsWith('@media') && !/print|min-width|hover: hover|prefers-reduced-motion/.test(media));
const shortWindow = (media) => /max-height|orientation: landscape/.test(media);
const coversNarrow = (media) => /max-width: (59\.99em|959\.98px)/.test(media) && !/min-width|max-height|pointer/.test(media);
const coarse = (media) => /pointer: coarse/.test(media);

const SMALL_ALLOWED = new Map([
  ['.gs-bar__count', 'SVG chart label: drawn in the chart\'s own units and scaled with the chart; the same numbers are in the table under it'],
  ['.gs-bar__letter', 'SVG chart label: drawn in the chart\'s own units and scaled with the chart; the same numbers are in the table under it'],
]);

function smallTextOnPhones(root, tokens) {
  const dir = path.join(root, 'public', 'css');
  const bad = [];
  for (const file of cssFiles(dir)) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    const rules = ordered(fs.readFileSync(file, 'utf8'));
    for (const r of rules) {
      if (!phoneish(r.media) || shortWindow(r.media)) continue;
      const size = declOf(r, 'font-size');
      if (size === undefined || /^var\(--fs-label\)$/.test(size)) continue;
      const v = remOf(size, tokens);
      if (!(v < 0.874)) continue;
      for (const sel of selectorsOf(r)) {
        if (SMALL_ALLOWED.has(sel)) continue;
        const fixed = rules.some((later) => later.at > r.at && coversNarrow(later.media) && selectorsOf(later).includes(sel)
          && (/^var\(--fs-(xs|sm|md|lg|xl|2xl)\)$/.test(declOf(later, 'font-size') || '') || remOf(declOf(later, 'font-size'), tokens) >= 0.874));
        if (!fixed) bad.push(`${rel} ${sel} { font-size: ${size} }`);
      }
    }
  }
  return bad;
}

const TARGETS = [
  ['pages/teacher.css', '.tc-all', 'min-height', 2.75],
  ['pages/privacy-notice.css', '.pn-brand', 'min-height', 2.75],
  ['pages/apply.css', '.ap-card__name', 'min-height', 2.75],
  ['pages/advisor.css', '.adv-card a', 'min-height', 2.75],
  ['pages/feedback.css', '.fbo-topic input[type="text"]', 'min-height', 3],
  ['pages/staff.css', '.job__pick', 'min-height', 2.75],
  ['pages/staff.css', '.job__pick', 'min-width', 2.75],
  ['pages/staff.css', '.req-tools__sort .field__input', 'min-height', 3],
  ['pages/advisees.css', '.adv-link', 'min-height', 2.75],
  ['pages/advisees.css', '.adv-days .adv-check', 'min-width', 2.75],
  ['pages/registration.css', '.rg-term__chip', 'min-height', 2.75],
  ['pages/academics.css', '.ac-row__open', 'min-height', 2.75],
  ['pages/admin.css', '.ov-check', 'min-height', 2.75],
  ['pages/admin.css', '.audit-tools .field__input', 'min-height', 3],
  ['pages/site-edit.css', '.se-slide .field__input', 'min-height', 3],
  ['pages/site-public.css', '.st-search__input', 'height', 3],
  ['pages/site-public.css', '.st-lang a', 'min-height', 2.75],
  ['pages/site-public.css', '.fc-top__back', 'min-height', 2.75],
  ['pages/site-public.css', '.st-foot__contact a', 'min-height', 2.75],
  ['pages/site-contact.css', '.ct-info a', 'min-height', 2.75],
  ['pages/error.css', '.err-foot__lang a', 'min-height', 2.75],
  ['pages/error.css', '.err-foot__lang a', 'min-width', 2.75],
  ['pages/landing.css', '.lp-foot .segmented a', 'min-height', 2.75],
  ['pages/landing.css', '.lp-legal a', 'min-height', 2.75],
  ['components/button.css', '.btn', 'min-width', 2.75],
  ['components/button.css', '.btn--sm', 'min-width', 2.75],
  ['components/button.css', '.icon-btn', 'min-width', 2.75],
  ['components/field.css', 'form[role="search"] > .btn', 'min-height', 3],
  ['base/shell.css', 'summary', 'min-height', 2.75],
];

function targetProblem(root, tokens, [file, sel, prop, want]) {
  const rules = ordered(read(root, 'public', 'css', ...file.split('/')));
  const sizing = (r) => r.decls.some(([p]) => p === prop || (prop === 'min-height' && p === 'height') || (prop === 'height' && p === 'min-height'));
  const base = rules.filter((r) => phoneish(r.media) && !coarse(r.media) && selectorsOf(r).includes(sel) && sizing(r));
  const last = base.length ? base[base.length - 1].at : -1;
  const touch = rules.filter((r) => coarse(r.media) && selectorsOf(r).includes(sel) && declOf(r, prop) !== undefined);
  if (!touch.length) return `${file} ${sel}: no touch-screen ${prop}`;
  const best = touch[touch.length - 1];
  if (!(remOf(declOf(best, prop), tokens) >= want)) return `${file} ${sel}: touch-screen ${prop} ${declOf(best, prop)} under ${want}rem`;
  if (best.at < last) return `${file} ${sel}: the touch-screen ${prop} comes before the rule it should override, which then wins`;
  return null;
}

async function s13cMtextChecks({ check, root }) {
  const tokensCss = read(root, 'public', 'css', 'base', 'tokens.css');
  const tokenRules = ordered(tokensCss);
  const tokens = Object.fromEntries(tokenRules.filter((r) => r.media === '' && selectorsOf(r).includes(':root')).flatMap((r) => r.decls));
  const phoneTokens = { ...tokens, ...Object.fromEntries(tokenRules.filter((r) => coversNarrow(r.media) && selectorsOf(r).includes(':root')).flatMap((r) => r.decls)) };

  await check('s13c mobile text: on screens narrower than 960 px --fs-xs is 14px, and a separate --fs-label (12px) is kept for the bottom-bar labels and count badges only', () => {
    assert.equal(remOf(tokens['--fs-label'], tokens), 0.75, `--fs-label ${tokens['--fs-label']}`);
    const narrow = tokenRules.filter((r) => /max-width: 959\.98px/.test(r.media) && !/min-width/.test(r.media) && selectorsOf(r).includes(':root'));
    const xs = narrow.map((r) => declOf(r, '--fs-xs')).filter(Boolean).pop();
    assert.ok(remOf(xs, tokens) >= 0.875, `--fs-xs on narrow screens is ${xs}`);
    const dir = path.join(root, 'public', 'css');
    const users = [];
    for (const file of cssFiles(dir)) {
      for (const r of ordered(fs.readFileSync(file, 'utf8'))) {
        if (r.decls.some(([p, v]) => !p.startsWith('--') && /var\(--fs-label\)/.test(v))) users.push(...selectorsOf(r));
      }
    }
    assert.ok(users.length, 'something uses --fs-label');
    for (const sel of users) assert.match(sel, /^\.app-nav__link( span)?$|^\.badge$/, `--fs-label is only for the bottom-bar labels and count badges, not ${sel}`);
    const badge = ordered(read(root, 'public', 'css', 'base', 'shell.css')).filter((r) => r.media === '' && selectorsOf(r).includes('.badge') && declOf(r, 'font-size'));
    assert.ok(badge.length && remOf(declOf(badge[badge.length - 1], 'font-size'), tokens) >= 0.75, 'count badges are at least 12px');
  });

  await check('s13c mobile text: no style sheet leaves text under 14px on phones; a fixed small size is followed by a phone rule of at least 14px (short-window rules of the one-screen landing page excepted)', () => {
    assert.deepEqual(smallTextOnPhones(root, phoneTokens), []);
    const shell = ordered(read(root, 'public', 'css', 'base', 'shell.css'));
    const small = shell.filter((r) => coversNarrow(r.media) && selectorsOf(r).includes('small'));
    assert.ok(small.length && /^var\(--fs-(sm|md)\)$/.test(declOf(small[small.length - 1], 'font-size') || ''), 'a plain <small> is at least --fs-sm on phones');
  });

  await check('s13c mobile text: every tap target fixed in this round is at least 44px on touch screens (fields and buttons 48px), and its touch rule comes after the rule it overrides', () => {
    const bad = TARGETS.map((t) => targetProblem(root, tokens, t)).filter(Boolean);
    assert.deepEqual(bad, []);
    const shell = ordered(read(root, 'public', 'css', 'base', 'shell.css'));
    const mark = shell.filter((r) => coarse(r.media) && selectorsOf(r).includes('.topbar__row > a.wordmark')).pop();
    assert.ok(mark, 'the logo link in the home header has a touch rule');
    const pad = remOf(declOf(mark, 'padding-block'), tokens);
    assert.ok(pad * 2 + 1.5 >= 2.75, `the logo link reaches 44px (${declOf(mark, 'padding-block')} above and below)`);
    assert.equal(declOf(mark, 'margin-block'), `calc(-1 * ${declOf(mark, 'padding-block')})`, 'the header does not move');
    const btn = ordered(read(root, 'public', 'css', 'components', 'button.css')).filter((r) => coarse(r.media) && selectorsOf(r).includes('.btn') && declOf(r, 'min-height'));
    assert.ok(remOf(declOf(btn.pop(), 'min-height'), tokens) >= 3, 'buttons stay 3rem tall');
  });

  await check('s13c mobile text: the tick box that picks a request in /inbox sits in a label, so the whole 44px box ticks it', () => {
    const src = read(root, 'public', 'js', 'pages', 'inbox.js');
    assert.match(src, /h\(pickBox \? 'label' : 'span', \{ class: 'job__pick' \}, pickBox\)/, 'inbox.js wraps the pick box in a label');
    assert.doesNotMatch(src, /h\('span', \{ class: 'job__pick' \}, pickBox\)/, 'inbox.js no longer puts the pick box in a plain span');
    const staff = read(root, 'public', 'js', 'pages', 'staff.js');
    assert.match(staff, /h\('label', \{ class: 'job__pick' \}, pick1\)/, '/staff already uses a label');
  });

  await check('s13c mobile text: UI_STANDARD names --fs-label, the 14px --fs-xs on phones and the touch rules for summary, lone links and the rule order', () => {
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    for (const part of ['`--fs-label`', '`--fs-xs` = 14 px', '`<summary>` 2.75rem', 'ต้องมาหลังกฎฐาน', 'ช่องติ๊กต้องอยู่ใน `<label>`']) assert.ok(doc.includes(part), part);
  });
}

module.exports = { s13cMtextChecks, smallTextOnPhones, ordered };
