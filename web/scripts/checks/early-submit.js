// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const formOf = (attrs) => ({
  sent: 0,
  hasAttribute: (n) => n in attrs,
  getAttribute: (n) => attrs[n] ?? null,
  requestSubmit() { this.sent += 1; },
});

async function openLoader(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-early-submit-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'lazy.js'), path.join(dir, 'lazy.js'));
  const holders = [];
  const lasts = [];
  const byName = {};
  const reloads = [];
  const button = { disabled: true, holdersWhenEnabled: -1 };
  const submitButton = {
    get disabled() { return button.disabled; },
    set disabled(v) { button.disabled = v; button.holdersWhenEnabled = holders.length; },
  };
  const stage = {
    window: { requestIdleCallback: () => 0 },
    requestIdleCallback: () => 0,
    addEventListener: (type, fn, options) => { if (type === 'submit' && !options) lasts.push(fn); },
    removeEventListener: () => {},
    location: { reload: () => reloads.push(1) },
    console: { ...console, error: () => {} },
    document: {
      readyState: 'complete',
      head: { append: () => {} },
      createElement: () => ({}),
      querySelector: () => null,
      querySelectorAll: (q) => (q === 'button[data-wait-loader]' ? [submitButton] : []),
      documentElement: { dataset: {}, hasAttribute: () => false },
      addEventListener: (type, fn, capture) => { if (type === 'submit' && capture === true) holders.push(fn); else byName[type] = fn; },
    },
  };
  const saved = Object.fromEntries(Object.keys(stage).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(stage)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const close = () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const submit = (form, page = () => {}) => {
    let stopped = false;
    const event = { target: form, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation: () => { stopped = true; } };
    holders.forEach((fn) => fn(event));
    if (!stopped) page(event);
    if (!stopped) lasts.forEach((fn) => fn(event));
    return event.defaultPrevented ? 'kept' : 'sent by the browser';
  };
  try {
    await import(`${pathToFileURL(path.join(dir, 'lazy.js')).href}?page=login`);
  } catch (err) {
    close();
    throw err;
  }
  const press = (button) => {
    let stopped = false;
    const event = { target: { closest: (q) => (/^button\[type="button"\]\[data-wait-loader\]$/.test(q) ? button : null) }, preventDefault: () => {}, stopPropagation: () => { stopped = true; } };
    if (byName.click) byName.click(event);
    return stopped ? 'kept' : 'passed on';
  };
  const failed = async () => {
    for (let i = 0; stage.document.documentElement.dataset.pageReady !== '1' && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(stage.document.documentElement.dataset.pageReady, '1', 'the missing page script was noticed');
  };
  return { button, submit, press, reloads, failed, ready: () => byName['scx:ready'](), close };
}

async function earlySubmitChecks({ check, root }) {
  await check('sign-in page: the button works only once the page can hold the form, so an early press never ends on a "405" page', async () => {
    const html = fs.readFileSync(path.join(root, 'views', 'login.html'), 'utf8');
    const tag = /<button[^>]*id="login-submit"[^>]*>/.exec(html)[0];
    assert.match(tag, / disabled(?= |>)/, 'off until the loader runs');
    assert.match(tag, / data-wait-loader(?= |>)/);
    const page = await openLoader(root);
    try {
      assert.equal(page.button.disabled, false, 'the loader switches it on');
      assert.equal(page.button.holdersWhenEnabled, 1, 'only after it can hold the form');
      const form = formOf({ method: 'post' });
      assert.equal(page.submit(form), 'kept');
      page.ready();
      assert.equal(form.sent, 1, 'the held form is sent once the page is ready');
    } finally {
      page.close();
    }
  });

  await check('sign-in page: the button for the sample accounts pressed before the page is ready answers once the page is ready, one time; when the script fails the page opens again', async () => {
    const html = fs.readFileSync(path.join(root, 'views', 'login.html'), 'utf8');
    const tag = /<button[^>]*id="demo-try-open"[^>]*>/.exec(html)[0];
    assert.ok(/ type="button"/.test(tag) && / data-wait-loader/.test(tag), tag);
    const buttonOf = () => ({ clicks: 0, busy: false, setAttribute(n) { if (n === 'aria-busy') this.busy = true; }, removeAttribute(n) { if (n === 'aria-busy') this.busy = false; }, click() { this.clicks += 1; } });
    const page = await openLoader(root);
    try {
      const button = buttonOf();
      assert.equal(page.press(button), 'kept');
      assert.equal(page.press(button), 'kept');
      assert.equal(button.busy, true, 'it shows that it was pressed');
      assert.equal(button.clicks, 0);
      page.ready();
      assert.deepEqual([button.clicks, button.busy], [1, false]);
      assert.equal(page.press(button), 'passed on');
      assert.equal(page.press(null), 'passed on');
    } finally {
      page.close();
    }
    const broken = await openLoader(root);
    try {
      assert.equal(broken.press(buttonOf()), 'kept');
      await broken.failed();
      for (let i = 0; !broken.reloads.length && i < 100; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(broken.reloads.length, 1);
    } finally {
      broken.close();
    }
  });

  await check('forms: when the script of a page fails, its form opens the page again and is not sent by the browser', async () => {
    const page = await openLoader(root);
    try {
      const form = formOf({ method: 'post' });
      assert.equal(page.submit(form), 'kept');
      await page.failed();
      for (let i = 0; !page.reloads.length && i < 100; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(page.reloads.length, 1, 'the held form opens the page again');
      assert.equal(page.submit(form), 'kept');
      assert.equal(page.reloads.length, 2);
    } finally {
      page.close();
    }
  });

  await check('forms: a page that could not start keeps its form too; handled, searching and plain web forms are left alone', async () => {
    const page = await openLoader(root);
    try {
      page.ready();
      assert.equal(page.submit(formOf({ method: 'post' })), 'kept');
      assert.equal(page.reloads.length, 1);
      assert.equal(page.submit(formOf({ method: 'post' }), (e) => e.preventDefault()), 'kept');
      assert.equal(page.submit(formOf({})), 'sent by the browser');
      assert.equal(page.submit(formOf({ method: 'post', action: '/contact' })), 'sent by the browser');
      assert.equal(page.reloads.length, 1);
    } finally {
      page.close();
    }
  });
}

module.exports = { earlySubmitChecks };
