// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, icon } from './dom.js';
import { t } from './i18n.js';

const STYLES = '/css/components/dialog.css';
const ANY_PHOTO = 'image/*';
const passing = new WeakSet();

function withStyles() {
  if (document.querySelector('link[rel="stylesheet"][href^="/css/components/dialog.css"]')) return Promise.resolve();
  return new Promise((done) => {
    const link = h('link', { rel: 'stylesheet', href: STYLES });
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    document.head.append(link);
  });
}

function forCamera(input) {
  const accept = input.accept;
  input.accept = ANY_PHOTO;
  setTimeout(() => { input.accept = accept; }, 0);
}

function keepEarlier(input) {
  const earlier = input.multiple ? [...input.files] : [];
  if (!earlier.length) return;
  const stop = () => {
    input.removeEventListener('change', join, true);
    input.removeEventListener('cancel', stop, true);
  };
  const join = () => {
    stop();
    const all = new DataTransfer();
    for (const file of [...earlier, ...input.files]) all.items.add(file);
    input.files = all.files;
  };
  input.addEventListener('change', join, true);
  input.addEventListener('cancel', stop, true);
}

function open(input, camera) {
  passing.add(input);
  if (camera) {
    keepEarlier(input);
    input.setAttribute('capture', 'environment');
    forCamera(input);
  }
  input.click();
  passing.delete(input);
  if (camera) setTimeout(() => input.removeAttribute('capture'), 0);
}

async function ask(input) {
  await withStyles();
  const choice = (name, key, camera) => h('button', {
    type: 'button',
    class: `btn ${camera ? 'btn--primary' : 'btn--outline'} btn--block`,
    onclick: () => {
      dialog.close();
      open(input, camera);
    },
  }, icon(name), t(key));
  const dialog = h('dialog', { class: 'sheet', id: 'photo-source', 'aria-labelledby': 'photo-source-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'photo-source-title' }, t('files.sourceTitle')),
      choice('camera', 'recphoto.camera', true),
      choice('folder', 'files.sourcePhone', false),
      h('div', { class: 'sheet__actions' }, h('button', { type: 'button', class: 'btn btn--soft', onclick: () => dialog.close() }, t('files.cancel')))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function onClick(event) {
  const input = event.target;
  if (!input || !input.matches || !input.matches('input[type="file"]') || input.disabled || passing.has(input) || !/image\//.test(input.accept)) return;
  if (input.hasAttribute('capture')) {
    forCamera(input);
    return;
  }
  event.preventDefault();
  ask(input);
}

export async function setUpPhotos() {
  const cap = window.Capacitor;
  const shell = ((cap && cap.PluginHeaders) || []).find((p) => p && p.name === 'ScxShell');
  if (!shell || !(shell.methods || []).some((m) => m && m.name === 'canTakePhotos')) return;
  const answer = await cap.nativePromise('ScxShell', 'canTakePhotos', {}).catch(() => null);
  if (answer && answer.yes) document.addEventListener('click', onClick, true);
}
