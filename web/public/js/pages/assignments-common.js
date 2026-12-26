import { uploadFile } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { say } from './office-tabs.js';

export const P = 'asg';
export const enc = encodeURIComponent;

export function asgError(err) {
  return err && err.code && hasText(`assignments.error.${err.code}`) ? t(`assignments.error.${err.code}`) : errorText(err);
}

export const fail = (err) => say(P, asgError(err), { bad: true });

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

export function statusText(status, late) {
  return h('span', { class: `asg-status asg-status--${status}` }, t(`assignments.subStatus.${status}`), late ? h('span', { class: 'asg-late' }, ` · ${t('assignments.late')}`) : '');
}

export function fileLink(assignmentId, f) {
  return h('a', { class: 'asg-file', href: `/api/assignments/${enc(assignmentId)}/files/${enc(f.id)}`, download: f.name }, icon('docs'), `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`);
}

function partsIn(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function zonedParts(iso, zone) {
  if (!iso) return { date: '', time: '' };
  try {
    return partsIn(Date.parse(iso), zone);
  } catch {
    return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
  }
}

export function zonedIso(date, time, zone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const clock = /^\d{2}:\d{2}$/.test(time || '') ? time : '23:59';
  const guess = Date.parse(`${date}T${clock}:00Z`);
  let ms = guess;
  try {
    for (let i = 0; i < 2; i += 1) {
      const p = partsIn(ms, zone);
      ms -= Date.parse(`${p.date}T${p.time}:00Z`) - guess;
    }
  } catch {
    ms = guess;
  }
  return new Date(ms).toISOString();
}

export function dateTimeField(label, iso, zone) {
  const v = zonedParts(iso, zone);
  const date = h('input', { type: 'date', value: v.date, class: 'field__input' });
  const time = h('input', { type: 'time', value: v.time, class: 'field__input', step: '60' });
  const id = `f-${Math.random().toString(36).slice(2, 10)}`;
  date.id = id;
  const box = h('div', { class: 'field asg-when' }, h('label', { class: 'field__label', for: id }, label), h('div', { class: 'asg-when__row' }, date, time));
  const read = () => {
    if (!date.value) return null;
    return iso && date.value === v.date && time.value === v.time ? iso : zonedIso(date.value, time.value, zone);
  };
  return { box, read, date };
}

export function filePicker({ sectionId, max, onChange, initial = [] }) {
  const list = [...initial];
  const input = h('input', { type: 'file', multiple: max > 1, accept: '.pdf,.docx,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif', class: 'field__input' });
  const id = `f-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  const progress = h('p', { class: 'asg-hint', role: 'status', 'aria-live': 'polite' });
  const shown = h('ul', { class: 'asg-files' });
  const render = () => {
    shown.replaceChildren(...list.map((f) => h('li', {}, h('span', {}, `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`),
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { list.splice(list.indexOf(f), 1); render(); onChange(list); } }, t('assignments.removeFile')))));
    input.disabled = list.length >= max;
  };
  input.addEventListener('change', async () => {
    const chosen = [...input.files].slice(0, Math.max(0, max - list.length));
    for (const [i, file] of chosen.entries()) {
      progress.textContent = t('assignments.uploading', { n: String(i + 1), total: String(chosen.length) });
      try {
        const r = await uploadFile(`/assignments/uploads?sectionId=${enc(sectionId)}`, file, 'submission');
        list.push(r.file);
      } catch (err) {
        progress.textContent = `${file.name}: ${asgError(err)}`;
        input.value = '';
        render();
        onChange(list);
        return;
      }
    }
    progress.textContent = chosen.length ? t('assignments.uploaded') : '';
    input.value = '';
    render();
    onChange(list);
  });
  render();
  const box = h('div', { class: 'field asg-picker' }, h('label', { class: 'field__label', for: id }, t('assignments.files', { max: String(max) })), input,
    h('p', { class: 'asg-hint' }, t('assignments.fileRules')), progress, shown);
  return { box, input, ids: () => list.map((f) => f.id) };
}
