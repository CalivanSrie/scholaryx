// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';

function waitsForServer(res) {
  const top = res && res.grant;
  const given = top && !top.waiting && top.members ? top.members : top;
  return Boolean(given && given.waiting && given.waiting.cases.some((c) => c.server));
}

export const grantDetail = (res) => (waitsForServer(res)
  ? h('details', {}, h('summary', {}, t('reveal.more')), h('p', {}, t('grant.savedFirstMore')))
  : null);

export function sayGrant(res, said) {
  const detail = grantDetail(res);
  toast(detail ? h('span', {}, said.text, detail) : said.text, { tone: said.tone, persist: true });
}
