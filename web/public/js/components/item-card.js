// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { docCard } from './doc-card.js';

export function itemCard(item, options) {
  const card = docCard(item, options);
  const send = card.querySelector('.doc-card__actions button');
  if (!send || (!item.open && !item.page)) return card;
  const to = item.open ? { href: `/status?open=${encodeURIComponent(item.open)}`, icon: 'clock', label: 'hub.viewStatus' } : { href: item.page, icon: 'chevron-right', label: 'hub.openPage' };
  send.replaceWith(h('a', { class: 'btn btn--primary btn--sm', href: to.href }, icon(to.icon), h('span', {}, t(to.label))));
  card.querySelector('.doc-card__body').append(h('p', { class: 'doc-card__sub' }, t(item.open ? 'hub.already' : 'hub.pageHint')));
  return card;
}
