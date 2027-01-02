// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h } from './dom.js';
import { getLang } from './i18n.js';

const THAI_SCRIPT = /[\u0E00-\u0E7F]/;
const filled = (v) => typeof v === 'string' && v.trim() !== '';

export function facultyText(person) {
  const page = getLang();
  if (!person) return { text: '', lang: '' };
  const names = person.facultyName && typeof person.facultyName === 'object' ? { ...person.facultyName } : null;
  if (names && filled(names.th) && filled(names.en) && names.th.trim() === names.en.trim()) {
    if (THAI_SCRIPT.test(names.en)) names.en = '';
    else names.th = '';
  }
  if (names) {
    const order = [page, ...['en', 'th'].filter((code) => code !== page), ...Object.keys(names)];
    const code = order.find((c) => filled(names[c]));
    if (code) return { text: names[code].trim(), lang: code === page ? '' : code };
  }
  const own = filled(person.faculty) ? person.faculty.trim() : '';
  if (!own) return { text: '', lang: '' };
  const written = THAI_SCRIPT.test(own) ? 'th' : 'en';
  return { text: own, lang: written === page ? '' : written };
}

export function facultyNode(person, tag = 'span', props = {}) {
  const { text, lang } = facultyText(person);
  return text ? h(tag, { ...props, lang: lang || null }, text) : null;
}

export function facultyLine(parts, person, joiner = ' · ') {
  const node = facultyNode(person);
  const list = [...parts.filter(Boolean), ...(node ? [node] : [])];
  return list.flatMap((part, i) => (i ? [joiner, part] : [part]));
}

export function showFaculty(el, person, fallback = '') {
  const { text, lang } = facultyText(person);
  el.textContent = text || fallback;
  if (text && lang) el.setAttribute('lang', lang);
  else el.removeAttribute('lang');
  return Boolean(text);
}
