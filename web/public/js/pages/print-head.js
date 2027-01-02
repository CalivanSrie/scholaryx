// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { $, h } from '../core/dom.js';
import { t, formatDate } from '../core/i18n.js';
import { facultyText } from '../core/faculty.js';

const now = () => formatDate(new Date().toISOString(), { withTime: true });
let listening = false;

export function printHead(me, { title, term = '' }) {
  const user = (me && me.user) || {};
  const host = $('.app-main > .container');
  if (!host) return;
  let box = $('.print-head');
  if (!box) {
    box = h('div', { class: 'print-head' });
    host.prepend(box);
  }
  const rows = [['name', user.name], ['id', user.studentId], ['faculty', facultyText(user).text], ['term', term], ['printed', now()]].filter(([, value]) => value);
  box.replaceChildren(
    h('h2', { class: 'print-head__title' }, title),
    h('dl', { class: 'print-head__facts' }, rows.map(([key, value]) => h('div', {}, h('dt', {}, t(`printhead.${key}`)), h('dd', { 'data-head': key }, value)))));
  if (listening) return;
  listening = true;
  window.addEventListener('beforeprint', () => {
    const at = $('.print-head [data-head="printed"]');
    if (at) at.textContent = now();
  });
}
