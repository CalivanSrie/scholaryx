import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { t, pick, formatDate } from '../../core/i18n.js';
import { errorText } from '../../core/errors.js';
import { recordPhotoOf, recordPhotoSrc } from '../record-photo.js';
import { buildModel, valueText, groupTitle, lookupsOf } from './format.js';
import { loadAllRows, rowsTotalOf } from './logic.js';
import { diffRow } from './review.js';

const CHANGE_ID = /^rc_[A-Za-z0-9_-]{16}$/;
const FIRST_ROWS = 10;

let registry = null;

export function loadRegistry() {
  if (!registry) {
    registry = api('/records/lists').then((r) => ({ ...r, model: buildModel(r.fields) })).catch((err) => {
      registry = null;
      throw err;
    });
  }
  return registry;
}

async function diffList(change, reg) {
  const rows = [];
  const look = lookupsOf(reg);
  const labels = change.labels || {};
  for (const key of change.change.fields) {
    const f = reg.model.byKey.get(key);
    if (!f) continue;
    const before = await valueText(f, change.before[key], { ...look, labels: labels.before || {}, values: change.before });
    const after = await valueText(f, change.after[key], { ...look, labels: labels.after || {}, values: change.after });
    rows.push(diffRow(pick(f.name), before, after));
  }
  return h('ul', { class: 'rec-diff' }, rows);
}

async function rowCard(row, reg) {
  return h('li', { class: 'rec-card' },
    h('h4', { class: 'rec-card__title' }, `${row.student ? row.student.name : ''}${row.student && row.student.studentId ? ` (${row.student.studentId})` : ''}`),
    await diffList(row, reg));
}

async function importRows(id, change, reg) {
  const total = rowsTotalOf(change);
  const shown = [change, ...change.rows].slice(0, FIRST_ROWS);
  const list = h('ul', { class: 'rec-cards' }, await Promise.all(shown.map((row) => rowCard(row, reg))));
  if (total <= FIRST_ROWS) return list;
  const more = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('recpage.showAllRows', { count: total }));
  const failed = h('p', { class: 'form-error', role: 'alert', hidden: true });
  more.addEventListener('click', async () => {
    more.setAttribute('aria-busy', 'true');
    failed.hidden = true;
    try {
      const rest = await loadAllRows(change, (offset) => api(`/records/changes/${encodeURIComponent(id)}?offset=${offset}`));
      const cards = [];
      for (const row of [change, ...rest].slice(FIRST_ROWS)) cards.push(await rowCard(row, reg));
      list.append(...cards);
      more.remove();
    } catch (err) {
      failed.textContent = errorText(err);
      failed.hidden = false;
    } finally {
      more.removeAttribute('aria-busy');
    }
  });
  return h('div', {}, list, more, failed);
}

export async function changeDetail(id) {
  const [reg, change] = await Promise.all([loadRegistry(), api(`/records/changes/${encodeURIComponent(id)}`)]);
  const parts = [
    change.student ? h('p', { class: 'rec-card__meta' }, `${change.student.name}${change.student.studentId ? ` (${change.student.studentId})` : ''}`) : null,
    h('h3', { class: 'rec-card__title' }, groupTitle(change.change.group)),
    change.resultsAsOf ? h('p', { class: 'rec-group__note' }, t('recpage.resultsAsOf', { date: formatDate(`${change.resultsAsOf}`.length === 10 ? `${change.resultsAsOf}T12:00:00` : change.resultsAsOf) })) : null,
    change.rows ? null : await diffList(change, reg),
    change.rows ? h('p', { class: 'rec-group__note' }, t('recpage.importRows', { count: rowsTotalOf(change) })) : null,
    change.rows ? await importRows(id, change, reg) : null,
    change.evidence ? h('p', {}, h('a', { class: 'btn btn--soft btn--sm', href: `/api/records/changes/${encodeURIComponent(id)}/evidence`, target: '_blank', rel: 'noopener' }, t('recpage.openEvidence'))) : null,
  ];
  return h('div', { class: 'rec-detail' }, parts);
}

function figure(photo, label, part = 'photo') {
  const img = h('img', { class: `rec-photo__img${part === 'avatar' ? ' rec-photo__img--round' : ''}`, src: recordPhotoSrc(photo, part), alt: label, width: part === 'avatar' ? 120 : 150, height: part === 'avatar' ? 120 : 200, decoding: 'async' });
  const box = h('figure', { class: 'rec-photo' }, img, h('figcaption', {}, label));
  img.addEventListener('error', () => box.replaceWith(h('figure', { class: 'rec-photo' }, h('div', { class: 'rec-photo__none' }, t('recpage.photoUnavailable')), h('figcaption', {}, label))), { once: true });
  return box;
}

async function photoDetail(c) {
  let current = null;
  let next = null;
  try {
    const photos = await recordPhotoOf(c.subject.id);
    current = photos.current;
    if (photos.pending) next = photos.pending;
  } catch {
    current = null;
  }
  if (!next && !current) return null;
  const old = current ? figure(current, t('recpage.currentPhoto')) : h('figure', { class: 'rec-photo' }, h('div', { class: 'rec-photo__none' }, t('recpage.noPhoto')), h('figcaption', {}, t('recpage.currentPhoto')));
  if (next && next.kind === 'removal') {
    return h('div', { class: 'rec-detail' }, h('div', { class: 'rec-photos__pair' }, old), h('p', { class: 'rec-card__reason' }, t('recpage.removalAsk')));
  }
  return h('div', { class: 'rec-detail' },
    h('div', { class: 'rec-photos__pair' },
      old,
      next ? figure(next, t('recpage.pendingPhoto')) : null,
      next ? figure(next, t('recpage.newAvatar'), 'avatar') : null));
}

export function recordCaseDetail(c) {
  if (!c || typeof c.type !== 'string' || !c.type.startsWith('record.')) return null;
  const box = h('section', { class: 'rec-case', 'aria-labelledby': 'rec-case-title' },
    h('h3', { class: 'case-decide__title', id: 'rec-case-title' }, t('recpage.caseDetail')));
  const body = h('div', { class: 'rec-case__body', 'aria-live': 'polite' }, h('p', { class: 'rec-group__note' }, t('common.loading')));
  box.append(body);
  (async () => {
    try {
      let node;
      if (c.type === 'record.photo') node = await photoDetail(c);
      else {
        const id = (c.details.find((d) => CHANGE_ID.test(d.value)) || {}).value;
        node = id ? await changeDetail(id) : null;
      }
      if (node) body.replaceChildren(node);
      else box.remove();
    } catch (err) {
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorText(err)));
    }
  })();
  return box;
}
