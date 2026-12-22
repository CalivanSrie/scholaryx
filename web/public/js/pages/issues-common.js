import { uploadFile } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, hasText, pick } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { say } from './office-tabs.js';

export const P = 'iss';
export const enc = encodeURIComponent;
export const OPEN = ['new', 'assigned', 'in_progress', 'waiting'];

const UPLOAD_ERRORS = {
  file_type_not_allowed: 'files.badType', file_name_unsafe: 'files.nameUnsafe', file_unsafe: 'files.unsafe', file_broken: 'files.broken', image_too_large: 'files.imageTooLarge',
  image_unreadable: 'files.imageUnreadable', empty_file: 'files.empty',
};

export function issError(err) {
  if (err && UPLOAD_ERRORS[err.code]) return t(UPLOAD_ERRORS[err.code]);
  return err && err.code && hasText(`issues.error.${err.code}`) ? t(`issues.error.${err.code}`) : errorText(err);
}

export const fail = (err) => say(P, issError(err));

export function btn(label, onClick, kind = 'btn--outline') {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      fail(err);
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export const when = (iso) => (iso ? formatDateTime(iso) : '-');

export function statusBadge(status) {
  return h('span', { class: `iss-status iss-status--${status}` }, t(`issues.status.${status}`));
}

export function priorityBadge(priority) {
  return h('span', { class: `iss-priority iss-priority--${priority}` }, priority === 'urgent' ? icon('alert') : '', t(`issues.priority.${priority}`));
}

export function dueCell(issue) {
  if (!OPEN.includes(issue.status)) return '-';
  return issue.overdue ? h('span', { class: 'iss-overdue' }, icon('alert'), `${t('issues.overdue')} · ${when(issue.dueAt)}`) : when(issue.dueAt);
}

export function nameOf(name) {
  return name && typeof name === 'object' ? pick(name) || '' : String(name || '');
}

export function photoLinks(issueId, photos) {
  if (!photos || !photos.length) return '';
  return h('ul', { class: 'iss-files' }, ...photos.map((f) => h('li', {}, h('a', { class: 'iss-file', href: `/api/issues/${enc(issueId)}/photos/${enc(f.id)}`, download: f.name },
    icon('camera'), `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`))));
}

export function photoPicker({ max, onChange }) {
  const list = [];
  const input = h('input', { type: 'file', multiple: max > 1, accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif', class: 'field__input' });
  const id = `f-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  const progress = h('p', { class: 'iss-hint', role: 'status', 'aria-live': 'polite' });
  const shown = h('ul', { class: 'iss-files' });
  const render = () => {
    shown.replaceChildren(...list.map((f) => h('li', {}, h('span', {}, `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`),
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { list.splice(list.indexOf(f), 1); render(); onChange(list); } }, t('issues.removePhoto')))));
    input.disabled = list.length >= max;
  };
  input.addEventListener('change', async () => {
    const chosen = [...input.files].slice(0, Math.max(0, max - list.length));
    for (const [i, file] of chosen.entries()) {
      progress.textContent = t('issues.uploading', { n: String(i + 1), total: String(chosen.length) });
      try {
        const r = await uploadFile('/issues/uploads', file, 'issuePhoto');
        list.push(r.file);
      } catch (err) {
        progress.textContent = `${file.name}: ${issError(err)}`;
        input.value = '';
        render();
        onChange(list);
        return;
      }
    }
    progress.textContent = chosen.length ? t('issues.uploaded') : '';
    input.value = '';
    render();
    onChange(list);
  });
  render();
  const box = h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, t('issues.photos', { max: String(max) })), input, h('p', { class: 'field__hint' }, t('issues.photoRules')), progress, shown);
  return { box, ids: () => list.map((f) => f.id), reset: () => { list.splice(0); render(); progress.textContent = ''; } };
}

export function eventText(e) {
  const by = e.by.system ? t('issues.bySystem') : e.by.self ? t('issues.byYou') : e.by.name || t('issues.byStaff');
  switch (e.what) {
    case 'created': return t('issues.event.created', { who: by });
    case 'assigned': return e.to ? t('issues.event.assigned', { who: by, to: typeof e.to === 'object' ? t('issues.byStaff') : e.to }) : t('issues.event.unassigned', { who: by });
    case 'status': return t('issues.event.status', { who: by, status: t(`issues.status.${e.to}`) });
    case 'comment': return e.internal ? t('issues.event.internalNote', { who: by }) : t('issues.event.comment', { who: by });
    case 'reassigned': return t('issues.event.reassigned', { who: by, from: nameOf(e.from), to: nameOf(e.to) });
    case 'priority': return t('issues.event.priority', { who: by, from: t(`issues.priority.${e.from}`), to: t(`issues.priority.${e.to}`) });
    case 'rated': return t('issues.event.rated', { who: by, rating: e.to });
    case 'reopened': return t('issues.event.reopened', { who: by });
    default: return by;
  }
}

export function timelineItems(issueId, events) {
  return events.map((e) => h('li', { class: `iss-event${e.internal ? ' iss-event--internal' : ''}` },
    h('p', { class: 'iss-event__head' }, e.internal ? icon('eye-off') : '', h('strong', {}, eventText(e)), h('span', { class: 'iss-event__when' }, ` · ${when(e.at)}`)),
    e.internal ? h('p', { class: 'iss-hint' }, t('issues.internalMark')) : '',
    e.text ? h('p', { class: 'iss-text' }, e.text) : '',
    photoLinks(issueId, e.photos)));
}

export function timeline(issueId, events) {
  return h('ol', { class: 'iss-timeline' }, ...timelineItems(issueId, events));
}
