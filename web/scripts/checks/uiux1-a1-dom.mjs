// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const dashed = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function splitTop(text, mark) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    if ('(['.includes(text[i])) depth += 1;
    else if (')]'.includes(text[i])) depth -= 1;
    else if (text[i] === mark && !depth) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, text.slice(from)].map((x) => x.trim()).filter(Boolean);
}

function matchesOne(el, simple) {
  let rest = simple;
  while (rest) {
    let m;
    if ((m = /^\*/.exec(rest))) { if (!el) return false; }
    else if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) { if (el.localName !== m[0].toLowerCase()) return false; }
    else if ((m = /^#([\w-]+)/.exec(rest))) { if (el.id !== m[1]) return false; }
    else if ((m = /^\.([\w-]+)/.exec(rest))) { if (!el.classList.contains(m[1])) return false; }
    else if ((m = /^\[([\w-]+)(?:([~^$*]?)=["']?([^\]"']*)["']?)?\]/.exec(rest))) {
      const have = el.getAttribute(m[1]);
      if (have === null) return false;
      if (m[3] !== undefined && !({ '': have === m[3], '^': have.startsWith(m[3]), $: have.endsWith(m[3]), '*': have.includes(m[3]), '~': have.split(' ').includes(m[3]) })[m[2] || '']) return false;
    } else if ((m = /^:not\(((?:[^()]|\([^()]*\))*)\)/.exec(rest))) { if (el.matches(m[1])) return false; }
    else if ((m = /^:is\(((?:[^()]|\([^()]*\))*)\)/.exec(rest))) { if (!el.matches(m[1])) return false; }
    else if ((m = /^:checked/.exec(rest))) { if (!el.checked) return false; }
    else if ((m = /^:disabled/.exec(rest))) { if (!el.disabled) return false; }
    else throw new Error(`selector not known here: ${simple}`);
    rest = rest.slice(m[0].length);
  }
  return true;
}

function matchesPath(el, parts) {
  if (!matchesOne(el, parts[parts.length - 1])) return false;
  const before = parts.slice(0, -1);
  if (!before.length) return true;
  if (before[before.length - 1] === '>') return Boolean(el.parentElement) && matchesPath(el.parentElement, before.slice(0, -1));
  for (let up = el.parentElement; up; up = up.parentElement) if (matchesPath(up, before)) return true;
  return false;
}

class FakeTarget {
  constructor() { this.heard = []; }

  addEventListener(type, fn, options) {
    const capture = options === true || Boolean(options && options.capture);
    this.heard.push({ type, fn, capture, once: Boolean(options && options.once) });
  }

  removeEventListener(type, fn) { this.heard = this.heard.filter((x) => x.type !== type || x.fn !== fn); }

  call(event, phase) {
    for (const x of [...this.heard]) {
      if (x.type !== event.type || (phase !== 'target' && x.capture !== (phase === 'capture'))) continue;
      if (x.once) this.heard = this.heard.filter((y) => y !== x);
      event.currentTarget = this;
      event.pending.push(x.fn.call(this, event));
      if (event.stoppedNow) return;
    }
  }

  dispatchEvent(event) {
    event.target = event.target || this;
    const path = [];
    for (let up = this.parentNode; up; up = up.parentNode) path.push(up);
    if (path[path.length - 1] === document) path.push(page);
    const saved = globalThis.event;
    globalThis.event = event;
    for (const up of [...path].reverse()) {
      if (!event.stopped) up.call(event, 'capture');
    }
    if (!event.stopped) this.call(event, 'target');
    if (!event.stopped && typeof this[`on${event.type}`] === 'function') this[`on${event.type}`](event);
    if (event.bubbles) for (const up of path) if (!event.stopped) up.call(event, 'bubble');
    globalThis.event = saved;
    return !event.defaultPrevented;
  }
}

class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, { type, bubbles: false, defaultPrevented: false, stopped: false, stoppedNow: false, pending: [] }, init);
  }

  preventDefault() { this.defaultPrevented = true; }

  stopPropagation() { this.stopped = true; }

  stopImmediatePropagation() { this.stopped = true; this.stoppedNow = true; }
}

class Node extends FakeTarget {
  constructor() { super(); this.parentNode = null; }

  get ownerDocument() { return document; }

  get nodeType() { return this instanceof El ? 1 : 3; }

  get parentElement() { return this.parentNode instanceof El ? this.parentNode : null; }

  get isConnected() {
    let up = this;
    while (up.parentNode) up = up.parentNode;
    return up === document;
  }

  remove() {
    if (!this.parentNode) return;
    if (document.activeElement && this.contains(document.activeElement)) document.activeElement = document.body;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this);
    this.parentNode = null;
  }

  contains(other) {
    for (let up = other; up; up = up.parentNode) if (up === this) return true;
    return false;
  }
}

class Text extends Node {
  constructor(text) { super(); this.data = String(text); }

  get textContent() { return this.data; }

  set textContent(text) { this.data = String(text); }
}

class El extends Node {
  constructor(tag) {
    super();
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.childNodes = [];
    this.live = {};
    this.style = { cssText: '', setProperty() {}, removeProperty() {} };
    this.box = null;
    this.scrolls = 0;
    this.files = [];
    this.dataset = new Proxy({}, {
      get: (_, k) => (typeof k === 'string' ? this.attrs.get(`data-${dashed(k)}`) : undefined),
      set: (_, k, v) => { this.attrs.set(`data-${dashed(k)}`, String(v)); return true; },
      deleteProperty: (_, k) => { this.attrs.delete(`data-${dashed(k)}`); return true; },
      has: (_, k) => this.attrs.has(`data-${dashed(k)}`),
      ownKeys: () => [...this.attrs.keys()].filter((x) => x.startsWith('data-')).map((x) => camel(x.slice(5))),
    });
    const el = this;
    this.classList = {
      list: () => (el.attrs.get('class') || '').split(/\s+/).filter(Boolean),
      [Symbol.iterator]() { return this.list()[Symbol.iterator](); },
      contains(c) { return this.list().includes(c); },
      add(...c) { el.attrs.set('class', [...new Set([...this.list(), ...c])].join(' ')); },
      remove(...c) { el.attrs.set('class', this.list().filter((x) => !c.includes(x)).join(' ')); },
      toggle(c, on = !this.contains(c)) { if (on) this.add(c); else this.remove(c); return on; },
    };
  }

  setAttribute(k, v) { this.attrs.set(k, String(v)); }

  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }

  hasAttribute(k) { return this.attrs.has(k); }

  removeAttribute(k) { this.attrs.delete(k); }

  toggleAttribute(k, on = !this.attrs.has(k)) { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); return on; }

  get children() { return this.childNodes.filter((x) => x instanceof El); }

  get childElementCount() { return this.children.length; }

  get firstElementChild() { return this.children[0] || null; }

  get firstChild() { return this.childNodes[0] || null; }

  get options() { return this.querySelectorAll('option'); }

  get elements() { return this.querySelectorAll('input, select, textarea, button'); }

  get form() { return this.closest('form'); }

  get labels() {
    let top = this;
    while (top.parentNode && top.parentNode !== document) top = top.parentNode;
    return top.querySelectorAll('label').filter((x) => (this.id && x.htmlFor === this.id) || x.contains(this));
  }

  get selectedOptions() { return this.options.filter((o) => o.selected || o.value === this.value); }

  compareDocumentPosition(other) {
    const all = document.querySelectorAll('*');
    return all.indexOf(other) > all.indexOf(this) ? 4 : 2;
  }

  get textContent() { return this.childNodes.map((x) => x.textContent).join(''); }

  set textContent(text) { this.replaceChildren(...(text === '' || text === null || text === undefined ? [] : [new Text(text)])); }

  put(at, items) {
    const nodes = items.map((x) => (x instanceof Node ? x : new Text(x)));
    for (const x of nodes) x.remove();
    this.childNodes.splice(at, 0, ...nodes);
    for (const x of nodes) x.parentNode = this;
  }

  append(...items) { this.put(this.childNodes.length, items); }

  prepend(...items) { this.put(0, items); }

  appendChild(item) { this.append(item); return item; }

  replaceChildren(...items) {
    for (const x of [...this.childNodes]) x.remove();
    this.append(...items);
  }

  after(...items) { this.parentNode.put(this.parentNode.childNodes.indexOf(this) + 1, items); }

  before(...items) { this.parentNode.put(this.parentNode.childNodes.indexOf(this), items); }

  replaceWith(...items) { this.before(...items); this.remove(); }

  get nextElementSibling() { const all = this.parentNode ? this.parentNode.children : []; return all[all.indexOf(this) + 1] || null; }

  matches(selector) { return splitTop(selector, ',').some((one) => matchesPath(this, splitTop(one.replace(/\s*>\s*/g, ' > '), ' '))); }

  closest(selector) {
    for (let up = this; up instanceof El; up = up.parentNode) if (up.matches(selector)) return up;
    return null;
  }

  querySelectorAll(selector) {
    if (selector.includes(':scope >')) {
      const inner = splitTop(selector, ',').map((x) => x.replace(':scope >', '').trim()).join(', ');
      return this.children.filter((x) => x.matches(inner));
    }
    const out = [];
    const walk = (el) => { for (const x of el.children) { if (x.matches(selector)) out.push(x); walk(x); } };
    walk(this);
    return out;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  focus() {
    if (!this.isConnected || this.disabled) return;
    document.activeElement = this;
    this.dispatchEvent(new FakeEvent('focus'));
  }

  blur() { if (document.activeElement === this) document.activeElement = document.body; }

  scrollIntoView() { this.scrolls += 1; }

  getBoundingClientRect() { return this.box || { top: 10, bottom: 30, left: 0, right: 100, width: 100, height: 20 }; }

  getClientRects() { return this.isConnected && !this.closest('[hidden]') ? [this.getBoundingClientRect()] : []; }

  checkValidity() { return true; }

  click() { return press(this); }

  showModal() { this.open = true; }

  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new FakeEvent('close'));
  }

  reset() {}

  typeIn(value) {
    this.value = value;
    this.dispatchEvent(new FakeEvent('input', { bubbles: true }));
    this.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  }
}

for (const name of ['id', 'name', 'href', 'accept', 'rel', 'src', 'title', 'min', 'max', 'htmlFor']) {
  const attr = name === 'htmlFor' ? 'for' : name;
  Object.defineProperty(El.prototype, name, { get() { return this.attrs.get(attr) || ''; }, set(v) { this.attrs.set(attr, String(v)); }, configurable: true });
}
for (const name of ['hidden', 'disabled', 'required', 'multiple', 'inert', 'open', 'selected']) {
  Object.defineProperty(El.prototype, name, { get() { return this.attrs.has(name); }, set(v) { if (v) this.attrs.set(name, ''); else this.attrs.delete(name); }, configurable: true });
}
Object.defineProperty(El.prototype, 'checked', { get() { return 'checked' in this.live ? this.live.checked : this.attrs.has('checked'); }, set(v) { this.live.checked = Boolean(v); } });
Object.defineProperty(El.prototype, 'className', { get() { return this.attrs.get('class') || ''; }, set(v) { this.attrs.set('class', String(v)); } });
Object.defineProperty(El.prototype, 'tabIndex', { get() { return Number(this.attrs.get('tabindex') ?? -1); }, set(v) { this.attrs.set('tabindex', String(v)); } });
Object.defineProperty(El.prototype, 'type', {
  get() { return this.attrs.get('type') || (this.localName === 'button' ? 'submit' : this.localName === 'input' ? 'text' : this.localName); },
  set(v) { this.attrs.set('type', String(v)); },
});
Object.defineProperty(El.prototype, 'defaultValue', { get() { return this.localName === 'textarea' ? this.textContent : this.attrs.get('value') || ''; } });
Object.defineProperty(El.prototype, 'value', {
  get() {
    if ('value' in this.live) return this.live.value;
    if (this.localName === 'select') {
      const picked = this.options.find((o) => o.selected) || this.options[0];
      return picked ? picked.value : '';
    }
    if (this.localName === 'option') return this.attrs.has('value') ? this.attrs.get('value') : this.textContent;
    return this.localName === 'textarea' ? this.textContent : this.attrs.get('value') || '';
  },
  set(v) { this.live.value = v === null || v === undefined ? '' : String(v); },
});

const document = new Node();
Object.assign(document, {
  hidden: false, cookie: '', title: '', readyState: 'complete', visibilityState: 'visible', referrer: '',
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag),
  createTextNode: (text) => new Text(text),
});
document.childNodes = [];
document.put = El.prototype.put;
document.documentElement = new El('html');
document.put(0, [document.documentElement]);
document.head = new El('head');
document.body = new El('body');
document.documentElement.append(document.head, document.body);
document.activeElement = document.body;
document.querySelector = (s) => (document.documentElement.matches(s) ? document.documentElement : document.documentElement.querySelector(s));
document.querySelectorAll = (s) => document.documentElement.querySelectorAll(s);
document.getElementById = (id) => document.documentElement.querySelectorAll('*').find((x) => x.id === id) || null;

const VOID = ['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'use', 'path', 'stop'];

globalThis.putView = (html) => {
  const main = /<body[^>]*>([^]*)<\/body>/.exec(html)[1].replace(/<!--[^]*?-->/g, '');
  document.body.replaceChildren();
  const open = [document.body];
  for (const m of main.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s[^<>]*?)?)(\/?)>|([^<]+)/g)) {
    const top = open[open.length - 1];
    if (m[5] !== undefined) {
      if (m[5].trim()) top.append(m[5].trim());
    } else if (m[1]) open.pop();
    else {
      const el = new El(m[2]);
      for (const a of m[3].matchAll(/([a-zA-Z][\w:-]*)(?:="([^"]*)")?/g)) el.attrs.set(a[1], a[2] || '');
      top.append(el);
      if (!m[4] && !VOID.includes(el.localName)) open.push(el);
    }
  }
  for (const form of document.querySelectorAll('form')) for (const el of form.elements) if (el.name && !(el.name in form)) form[el.name] = el;
};

const page = new FakeTarget();
const lines = new Set();
globalThis.BroadcastChannel = class extends FakeTarget {
  constructor(name) { super(); this.name = name; lines.add(this); }

  postMessage(data) {
    for (const other of lines) if (other !== this && other.name === this.name) setTimeout(() => other.dispatchEvent(new FakeEvent('message', { data })), 0);
  }

  close() { lines.delete(this); }
};
const went = [];
const place = new URL('http://127.0.0.1/home');
const calls = [];
let answering = 0;

Object.assign(globalThis, {
  Node, El, Text, document, went, calls,
  addEventListener: (...a) => page.addEventListener(...a),
  removeEventListener: (...a) => page.removeEventListener(...a),
  dispatchEvent: (e) => page.dispatchEvent(e),
  Event: FakeEvent,
  CustomEvent: FakeEvent,
  innerHeight: 800,
  innerWidth: 1280,
  open: (url) => { went.push(['open', String(url)]); return null; },
  location: {
    get href() { return place.href; }, get pathname() { return place.pathname; }, get origin() { return place.origin; },
    get search() { return place.search; }, set search(v) { place.search = v; }, get hash() { return place.hash; }, set hash(v) { place.hash = v; },
    replace: (url) => went.push(['replace', String(url)]), assign: (url) => went.push(['assign', String(url)]), reload: () => went.push(['reload']),
  },
  history: { length: 1, replaceState: (s, t, url) => { place.href = new URL(url, place.href).href; }, pushState: (s, t, url) => { place.href = new URL(url, place.href).href; } },
  scrollX: 0,
  scrollY: 0,
  scrollTo: () => {},
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  getComputedStyle: () => ({ getPropertyValue: () => '', lineHeight: '20px', fontSize: '16px' }),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  MutationObserver: class { observe() {} disconnect() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  tick: async (ms = 0) => {
    await new Promise((r) => setTimeout(r, ms));
    for (let quiet = 0, i = 0; ms >= 20 && quiet < 12 && i < 400; i += 1) {
      const before = calls.length;
      await new Promise((r) => setTimeout(r, 8));
      quiet = calls.length === before && !answering ? quiet + 1 : 0;
    }
  },
  until: async (done) => { for (let i = 0; i < 400 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5)); },
});
globalThis.window = globalThis;
document.defaultView = globalThis;
globalThis.visit = (url) => { place.href = new URL(url, place.href).href; };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: process.env.SCX_PAGE_AGENT || 'node', language: 'th', onLine: true }, configurable: true, writable: true });

globalThis.kept = [];
for (const name of ['localStorage', 'sessionStorage']) {
  Object.defineProperty(globalThis, name, { value: { getItem: () => null, setItem: (k, v) => kept.push([name, k, String(v)]), removeItem() {} }, configurable: true });
}

globalThis.replies = [];
globalThis.fetch = async (url, init = {}) => {
  const call = { url: String(url), method: init.method || 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body, headers: init.headers || {} };
  calls.push(call);
  const reply = globalThis.replies.find((r) => (r.method || 'GET') === call.method && (r.url instanceof RegExp ? r.url.test(call.url) : r.url === call.url));
  if (!reply) return { ok: false, status: 404, json: async () => ({ error: 'not_found' }), headers: { get: () => null } };
  if (reply.until) await reply.until;
  answering += 1;
  setTimeout(() => { answering -= 1; }, 0);
  if (reply.offline) throw new TypeError('Failed to fetch');
  const status = reply.status || 200;
  const data = typeof reply.data === 'function' ? reply.data(call) : reply.data;
  return { ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data), headers: { get: (k) => (reply.headers || {})[k] || null } };
};

globalThis.press = (button) => {
  const e = new FakeEvent('click', { bubbles: true, button: 0 });
  button.dispatchEvent(e);
  if (!e.defaultPrevented && button.localName === 'button' && button.type === 'submit' && button.form) globalThis.submit(button.form, button);
  return e;
};
globalThis.submit = (form, submitter = form.querySelector('button[type="submit"]')) => {
  const e = new FakeEvent('submit', { bubbles: true, submitter });
  form.dispatchEvent(e);
  return e;
};
