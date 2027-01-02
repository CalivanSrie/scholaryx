// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';

export const viewOnlyNote = () => h('p', { class: 'ov-alert', role: 'note' }, icon('info'), h('span', {}, t('sitemode.readOnlyAdmin')));

export function holdDialog(dialog) {
  const form = dialog.querySelector('form:not([method="dialog"])');
  if (!form || form.dataset.viewOnly) return;
  form.dataset.viewOnly = '1';
  form.prepend(viewOnlyNote());
  form.querySelectorAll('button[type="submit"], .btn--danger, .btn--danger-soft').forEach((button) => { button.disabled = true; });
}

export function holdDialogs() {
  new MutationObserver((changes) => {
    for (const change of changes) for (const node of change.addedNodes) if (node.tagName === 'DIALOG') holdDialog(node);
  }).observe(document.body, { childList: true });
}

export function lockedNote(box) {
  box.replaceChildren(t('sitemode.error.demo_locked'), ' ', h('a', { class: 'link', href: '/console' }, t('admin.tab.overview')));
  box.hidden = false;
}
