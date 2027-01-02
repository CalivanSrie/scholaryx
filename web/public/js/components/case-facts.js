// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, icon } from '../core/dom.js';
import { t, pick, hasText, getLang } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { format as moneyText } from '../core/money.js';
import { plainDates } from './notifications.js';

const GROUPS = [
  'registration.action.', 'registration.check.', 'fees.channel.', 'fees.correctionReason.', 'fees.planReason.', 'absences.kind.', 'absences.reason.', 'exams.kind.', 'internships.kind.',
  'transfer.decision.', 'thesis.kind.', 'thesis.event.', 'thesis.result.', 'sign.state.', 'approvals.', 'form.',
];
const CODE = /^(?:[a-z]{1,6}_[A-Za-z0-9_-]{12,}|[^\s|]+\|[^\s|]+\|[^\s|]+)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAME_DAY = /(\d{4}-\d{2}-\d{2}) – \1/g;

export const caseTitle = (c) => plainDates(pick(c.title).replace(SAME_DAY, '$1'));

function word(key) {
  if (!GROUPS.some((g) => key.startsWith(g))) return null;
  const text = t(key);
  return h('span', { 'data-i18n': key }, text === key && !hasText(key) ? key.split('.').pop() : text);
}

const dateText = (v) => (v.to ? `${formatDate(v.date)} – ${formatDate(v.to)}` : formatDate(v.date));

function valueNode(v) {
  if (v.href) return h('a', { href: v.href, target: '_blank', rel: 'noopener' }, pick(v.text) || v.href);
  const parts = [v.word ? word(v.word) : null, v.date ? dateText(v) : null, v.text ? pick(v.text) : null, v.currency ? moneyText(v.satang, v.currency, getLang()) : null].filter(Boolean);
  return h('span', {}, parts.flatMap((x, i) => (i ? [' · ', x] : [x])));
}

function factNode(f) {
  const values = f.values.map(valueNode);
  const body = values.length > 1 ? h('ul', { class: 'case-facts__list' }, values.map((x) => h('li', {}, x))) : values[0];
  return f.warn ? h('span', { class: 'case-facts__warn' }, icon('alert', 'icon--sm'), body) : body;
}

export function caseRows(c) {
  if (Array.isArray(c.facts)) return c.facts.map((f) => [pick(f.label), factNode(f)]);
  return (c.details || []).filter((d) => d.value && !CODE.test(d.value)).map((d) => [pick(d.label), DAY.test(d.value) ? formatDate(d.value) : d.value]);
}

export const caseWarnings = (c) => (Array.isArray(c.facts) ? c.facts : []).filter((f) => f.warn)
  .flatMap((f) => f.values.filter((v) => v.word).map((v) => t(v.word)));
