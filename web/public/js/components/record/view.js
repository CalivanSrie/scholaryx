import { h } from '../../core/dom.js';
import { t, pick, formatDate } from '../../core/i18n.js';
import { valueText, otherLanguageText, groupTitle, showsRow, pendingFields, lookupsOf } from './format.js';

const BLANK_FROM = 3;

const tag = (text, cls) => h('span', { class: `status-tag rec-tag${cls ? ` rec-tag--${cls}` : ''}` }, text);

export function staticRow(f, text, alt, { waiting = false } = {}) {
  const value = text
    ? h('dd', { class: 'rec-row__value' }, text, alt ? h('span', { class: 'rec-row__alt' }, alt) : null)
    : h('dd', { class: 'rec-row__value rec-row__value--empty' }, h('span', { 'aria-hidden': 'true' }, '–'), h('span', { class: 'visually-hidden' }, t('recpage.notGiven')));
  return h('div', { class: `rec-row${waiting ? ' rec-row--waiting' : ''}` },
    h('dt', { class: 'rec-row__name' },
      pick(f.name),
      f.sensitive || f.income ? tag(t('recpage.sensitiveTag'), 'warn') : null,
      waiting ? tag(t('recpage.waiting'), 'wait') : null),
    value);
}

export async function rowOf(f, data) {
  const value = data.record[f.key];
  const text = await valueText(f, value, { ...lookupsOf(data), values: data.record });
  return { text, alt: otherLanguageText(f, value) };
}

export async function groupSection(group, data, { own, waiting, fold = false, open = true }) {
  const shown = group.fields.filter((f) => showsRow(f, data, own));
  if (!shown.length) return null;
  const rows = [];
  const blank = [];
  for (const f of shown) {
    const { text, alt } = await rowOf(f, data);
    (fold && !text && !waiting.has(f.key) ? blank : rows).push(staticRow(f, text, alt, { waiting: waiting.has(f.key) }));
  }
  if (blank.length < BLANK_FROM) rows.push(...blank.splice(0));
  const id = `rec-group-${group.id}`;
  const title = h('h2', { class: 'rec-group__title', id }, groupTitle(group.id));
  const note = group.id === 'results' && data.resultsAsOf ? h('p', { class: 'rec-group__note' }, t('recpage.resultsAsOf', { date: formatDate(`${data.resultsAsOf}`.length === 10 ? `${data.resultsAsOf}T12:00:00` : data.resultsAsOf) })) : null;
  const list = rows.length ? h('dl', { class: 'rec-rows' }, rows) : null;
  if (fold) {
    const rest = blank.length ? h('details', { class: 'rec-blank' }, h('summary', {}, t('recpage.blankFields', { n: blank.length })), h('dl', { class: 'rec-rows' }, blank)) : null;
    const hasWaiting = shown.some((f) => waiting.has(f.key));
    return h('details', { class: 'rec-group rec-group--fold rv-sec', open: open || hasWaiting },
      h('summary', {}, title),
      h('div', { class: 'rv-sec__body rec-group__body' }, note, list, rest));
  }
  return h('section', { class: 'rec-group', 'aria-labelledby': id }, title, note, list);
}

export async function renderGroups(model, data, { own, fold = false, openFirst = 2 }) {
  const waiting = pendingFields(data);
  const sections = [];
  for (const group of model.groups) {
    const section = await groupSection(group, data, { own, waiting, fold, open: sections.length < openFirst });
    if (section) sections.push(section);
  }
  return sections;
}
