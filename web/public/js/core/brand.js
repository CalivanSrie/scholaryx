import { api } from './api.js';
import { h } from './dom.js';
import { getLang } from './i18n.js';

let cached = null;

let pending = null;

export function prefetchBranding() {
  if (!pending && !cached) pending = api('/branding', { redirectOn401: false }).catch(() => null);
}

export async function loadBranding() {
  if (!cached && pending) cached = await pending;
  if (!cached) cached = await api('/branding', { redirectOn401: false });
  return cached;
}

export function wordmark(branding) {
  const { lead = branding.appName, tail = '' } = branding.wordmark || {};
  return [h('span', { class: 'wordmark__lead' }, lead), tail ? h('span', { class: 'wordmark__tail' }, tail) : null];
}

export function institutionName(branding) {
  const inst = branding.institution || {};
  return getLang() === 'en' ? inst.name || inst.nameLocal || '' : inst.nameLocal || inst.name || '';
}

/** Fills [data-brand] slots: wordmark, institution, logo. */
export function applyBranding(branding, root = document) {
  root.querySelectorAll('[data-brand="wordmark"]').forEach((el) => {
    el.replaceChildren(...wordmark(branding).filter(Boolean));
    el.setAttribute('aria-label', branding.appName);
  });
  const institution = institutionName(branding);
  if (institution) root.querySelectorAll('[data-brand="institution"]').forEach((el) => { el.textContent = institution; });
  root.querySelectorAll('img[data-brand="logo"]').forEach((el) => {
    el.src = branding.logo;
  });
}
