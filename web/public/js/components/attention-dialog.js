// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { noticeBody, noticeTitle } from '../pages/privacy-notice-part.js';

const STYLES = '/css/components/dialog.css';
const MAX_ITEMS = 5;
const enc = encodeURIComponent;

function setAside() {
  try {
    const list = JSON.parse(sessionStorage.getItem(`attention:later`) || '[]');
    return new Set(Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function putAside(key) {
  try {
    const keys = setAside();
    keys.add(key);
    sessionStorage.setItem(`attention:later`, JSON.stringify([...keys].slice(-50)));
  } catch {
    return;
  }
}

const keyOf = (item) => `${item.kind}|${item.id}`;

function usable(item) {
  if (!item || typeof item !== 'object') return null;
  const { kind, id, href } = item;
  if (typeof kind !== 'string' || typeof id !== 'string' || !kind || !id) return null;
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//') || /[\s\\]/.test(href)) return null;
  const title = pick(item.title && typeof item.title === 'object' ? item.title : null);
  if (!title) return null;
  return { kind, id, href, title, required: item.required !== false };
}

function paragraphs(text) {
  return String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => h('p', {}, p));
}

const post = (path) => api(path, { method: 'POST', body: {} });

const SOURCES = {
  async privacy_notice(item, shared) {
    if (!shared.privacy) shared.privacy = api('/privacy/me');
    const data = await shared.privacy;
    const list = Array.isArray(data && data.notices) ? data.notices : data && data.notice ? [data.notice] : [];
    const n = list.find((x) => x && x.id === item.id);
    if (!n) return { done: true };
    return {
      kind: t('attention.kind.privacy'),
      title: noticeTitle(n) || item.title,
      body: [noticeBody(n)],
      done: Boolean(n.ackAt),
      ack: () => post(`/privacy/notices/${enc(n.id)}/ack`),
    };
  },
  async announcement_ack(item) {
    const { announcement: a } = await api(`/announcements/${enc(item.id)}`);
    if (!a) return { done: true };
    return {
      kind: t('attention.kind.announcement'),
      title: pick(a.title) || item.title,
      body: paragraphs(pick(a.body)),
      done: Boolean(a.ackAt) || !a.requireAck,
      ack: () => post(`/announcements/${enc(a.id)}/ack`),
    };
  },
};

function stylesReady() {
  if (document.querySelector(`link[rel="stylesheet"][href^="${STYLES}"]`)) return Promise.resolve();
  return new Promise((done) => {
    const link = h('link', { rel: 'stylesheet', href: STYLES });
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    document.head.append(link);
  });
}

async function load(item, shared) {
  const source = Object.hasOwn(SOURCES, item.kind) ? SOURCES[item.kind] : null;
  try {
    return { item, content: source ? await source(item, shared) : null, failure: null };
  } catch (err) {
    return { item, content: null, failure: err };
  }
}

export async function showAttention(me) {
  if (!me || document.querySelector('dialog.sheet--ack')) return null;
  const aside = setAside();
  const wanted = (Array.isArray(me.attention) ? me.attention : []).slice(0, MAX_ITEMS).map(usable).filter((i) => i && !aside.has(keyOf(i)));
  if (!wanted.length) return null;
  const shared = {};
  const [loaded] = await Promise.all([Promise.all(wanted.map((i) => load(i, shared))), stylesReady()]);
  const items = loaded.filter((x) => !(x.content && x.content.done));
  if (!items.length || document.querySelector('dialog.sheet--ack')) return null;
  let readOnly = Boolean(me.demoReadOnly);
  const back = document.activeElement;
  const count = h('p', { class: 'ack__count', id: 'ack-count' });
  const kind = h('p', { class: 'ack__kind' });
  const title = h('h2', { class: 'sheet__title ack__title', id: 'ack-title', tabindex: '-1' });
  title.style.outline = 'none';
  const text = h('div', { class: 'ack__text', id: 'ack-text', tabindex: '0', role: 'region', 'aria-labelledby': 'ack-title' });
  const note = h('p', { class: 'ack__note', hidden: true });
  const error = h('p', { class: 'form-error ack__error', role: 'alert', hidden: true });
  const actions = h('div', { class: 'sheet__actions' });
  const dialog = h('dialog', { class: 'sheet sheet--ack', 'aria-labelledby': 'ack-title', 'aria-describedby': 'ack-count' },
    h('div', { class: 'sheet__body ack' }, h('div', { class: 'ack__head' }, kind, count), title, text, note, error, actions));
  let index = -1;
  let closable = false;
  let finished = false;
  const acked = [];

  const button = (label, cls, onClick) => {
    const b = h('button', { type: 'button', class: `btn ${cls}` }, label);
    b.addEventListener('click', () => onClick(b));
    return b;
  };

  const finish = () => {
    finished = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (back && back !== document.body && back.isConnected && typeof back.focus === 'function') back.focus();
    const here = location.pathname;
    if (acked.some((href) => new URL(href, location.href).pathname === here)) location.reload();
  };

  const draw = (item, content, failure) => {
    count.textContent = t('attention.count', { n: index + 1, total: items.length });
    kind.textContent = content && content.kind ? content.kind : t('attention.label');
    title.textContent = (content && content.title) || item.title;
    text.replaceChildren(...(content ? content.body : []));
    text.hidden = !content;
    error.hidden = true;
    note.hidden = !(content && readOnly) && !failure;
    note.textContent = failure ? errorText(failure) : content && readOnly ? (me.demoReadOnly ? t('sitemode.readOnlyAdmin') : t('sitemode.error.demo_locked')) : '';
    const required = Boolean(content) && !readOnly && item.required;
    closable = !required;
    const list = [];
    const later = () => {
      putAside(keyOf(item));
      open(index + 1);
    };
    if (!content) {
      list.push(button(t('common.close'), 'btn--outline', later));
      const go = h('a', { class: 'btn btn--primary', href: item.href }, t('attention.open'));
      go.addEventListener('click', () => putAside(keyOf(item)));
      list.push(go);
    } else if (readOnly) {
      list.push(button(t('common.close'), 'btn--primary', later));
    } else {
      if (!item.required) list.push(button(t('attention.later'), 'btn--outline', later));
      list.push(button(t('attention.ack'), 'btn--primary', async (b) => {
        b.setAttribute('aria-busy', 'true');
        error.hidden = true;
        try {
          await content.ack();
          acked.push(item.href);
          open(index + 1);
        } catch (err) {
          b.removeAttribute('aria-busy');
          if (err && err.code === 'demo_locked') {
            readOnly = true;
            draw(item, content, failure);
            return;
          }
          error.textContent = errorText(err);
          error.hidden = false;
        }
      }));
    }
    actions.replaceChildren(...list);
    text.scrollTop = 0;
    (content ? title : list[list.length - 1]).focus();
  };

  const open = (next) => {
    index = next;
    if (index >= items.length) {
      finish();
      return;
    }
    if (!dialog.isConnected) document.body.append(dialog);
    if (!dialog.open) dialog.showModal();
    const { item, content, failure } = items[index];
    draw(item, content, failure);
  };

  dialog.addEventListener('cancel', (e) => {
    if (!closable) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (finished) return;
    if (closable) {
      putAside(keyOf(items[index].item));
      open(index + 1);
    } else {
      dialog.showModal();
    }
  });
  open(0);
  return dialog;
}
