// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const THAI = /[\u0E00-\u0E7F]/;
const TITLE = { en: 'Request to Graduate', th: 'คำร้องขอจบการศึกษา' };

const DOM_STUB = `
export function h(tag, attrs = {}, ...kids) {
  const el = { tag, attrs: { ...(attrs || {}) }, children: [], listeners: {} };
  el.append = (...more) => { for (const k of more.flat()) if (k !== null && k !== undefined && k !== false && k !== '') el.children.push(k); };
  el.addEventListener = (type, fn) => { el.listeners[type] = fn; };
  el.append(...kids);
  return el;
}
export const icon = (name) => ({ tag: 'svg', attrs: { name }, children: [] });
`;

function sandbox(root, lang) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-alt-title-'));
  const put = (to, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.writeFileSync(path.join(dir, to), text);
  };
  put('package.json', '{"type":"module"}');
  const i18n = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'i18n.js'), 'utf8');
  assert.match(i18n, /^let lang = 'en';$/m, 'the page language starts as a plain let');
  put('core/i18n.js', i18n.replace(/^let lang = 'en';$/m, `let lang = ${JSON.stringify(lang)};`));
  put('core/app-shell.js', 'export const appHeaders = () => ({});');
  put('core/dom.js', DOM_STUB);
  put('core/format.js', 'export const formatNumber = (n) => String(n);');
  put('core/features.js', 'export const featureOn = () => true;');
  put('components/request-action.js', 'export const sendRequest = async () => false; export const submitForm = () => {};');
  put('components/doc-card.js', fs.readFileSync(path.join(root, 'public', 'js', 'components', 'doc-card.js'), 'utf8'));
  return { url: (file) => pathToFileURL(path.join(dir, file)).href, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function find(el, cls) {
  if (!el || typeof el !== 'object') return null;
  if (el.attrs && typeof el.attrs.class === 'string' && el.attrs.class.split(' ').includes(cls)) return el;
  for (const kid of el.children || []) {
    const got = find(kid, cls);
    if (got) return got;
  }
  return null;
}

const textOf = (el) => (typeof el === 'string' ? el : (el.children || []).map(textOf).join(''));

async function cardIn(root, lang) {
  const box = sandbox(root, lang);
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const before = globalThis.document;
  globalThis.document = { documentElement: { lang } };
  try {
    const { docCard } = await import(box.url('components/doc-card.js'));
    return docCard({ id: 'graduation-request', kind: 'form', title: TITLE, uses: 3, hasFile: true });
  } finally {
    if (had) globalThis.document = before;
    else delete globalThis.document;
    box.done();
  }
}

async function s13cAltTitleChecks({ check, root }) {
  await check('alt title: on an English page a form card shows only its English title, with no Thai line under it', async () => {
    const card = await cardIn(root, 'en');
    assert.equal(textOf(find(card, 'doc-card__title')), TITLE.en);
    const sub = find(card, 'doc-card__sub');
    assert.equal(sub, null, `no second line on an English page: ${sub ? textOf(sub) : ''}`);
    assert.doesNotMatch(textOf(card), THAI, 'no Thai text on the English card');
  });

  await check('alt title: on a Thai page a form card keeps its English title on the line under the Thai one, marked lang="en"', async () => {
    const card = await cardIn(root, 'th');
    assert.equal(textOf(find(card, 'doc-card__title')), TITLE.th);
    const sub = find(card, 'doc-card__sub');
    assert.ok(sub, 'the English line is there');
    assert.equal(textOf(sub), TITLE.en);
    assert.equal(sub.attrs.lang, 'en');
  });

  await check('alt title: the request status card takes its second line from the same rule and marks its language', async () => {
    const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'status.js'), 'utf8');
    assert.match(src, /secondTitle\(r\.item\.title\)/);
    assert.match(src, /h\('p', \{ class: 'status-card__sub', lang: second\.lang \}, second\.text\)/);
    assert.doesNotMatch(src, /\balternate\(/);
  });

  await check('alt title: the UI standard says English pages show no second-language title line and Thai pages keep the English one', async () => {
    const ui = fs.readFileSync(path.join(root, '..', 'docs', 'UI_STANDARD.md'), 'utf8');
    assert.match(ui, /secondTitle/);
  });
}

module.exports = { s13cAltTitleChecks };
