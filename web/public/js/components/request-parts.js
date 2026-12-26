// Pieces shared by the student's tracking page, the staff page and the teacher's signing page.
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { qrSvg } from '../core/qr.js';
import { sizeText } from './file-dialog.js';

/**
 * Download rows for files of one kind ('student' = sent by the student, 'issued' = from the university).
 * verifiable: issued files of an approved request get a QR code others can use to check them (/verify).
 */
export function fileList(files, kind, { verifiable = false } = {}) {
  const list = (files || []).filter((f) => f.kind === kind);
  if (!list.length) return null;
  return h('div', { class: 'file-list' },
    h('p', { class: 'file-list__title' }, t(kind === 'issued' ? 'files.issued' : 'files.attached')),
    list.map((f) => {
      const row = h('a', { class: `file-row ${kind === 'issued' ? 'file-row--issued' : ''}`, href: `/api/files/${encodeURIComponent(f.id)}`, download: true },
        icon(kind === 'issued' ? 'download' : 'docs'),
        h('span', {}, f.name),
        h('small', {}, sizeText(f.size)));
      if (!(verifiable && kind === 'issued')) return row;
      const qr = h('button', { type: 'button', class: 'btn btn--soft btn--sm file-row__qr' }, icon('qr'), h('span', {}, t('verify.qrButton')));
      qr.addEventListener('click', () => openVerifyDialog(f));
      return h('div', { class: 'file-row-wrap' }, row, qr);
    }),
  );
}

/** QR code + link anyone can use to check this issued document (an employer, a scholarship office). */
export function openVerifyDialog(file) {
  const url = `${location.origin}/verify?code=${encodeURIComponent(file.id)}`;
  const copy = h('button', { type: 'button', class: 'btn btn--outline' }, t('verify.copyLink'));
  const print = h('button', { type: 'button', class: 'btn btn--outline', 'data-print': '' }, icon('print'), h('span', {}, t('verify.print')));
  const close = h('button', { type: 'button', class: 'btn btn--primary' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet sheet--qr', 'aria-labelledby': 'qr-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'qr-title' }, t('verify.qrTitle')),
      h('p', { class: 'sheet__intro' }, t('verify.qrIntro')),
      h('div', { class: 'verify-qr' }, qrSvg(url, { label: t('verify.qrTitle') })),
      h('p', { class: 'verify-qr__name' }, file.name),
      h('p', { class: 'verify-qr__code' }, t('verify.code'), ': ', h('code', {}, file.id)),
      h('div', { class: 'sheet__actions' }, copy, print, close)));
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast(t('verify.copied'));
    } catch {
      toast(url);
    }
  });
  print.addEventListener('click', () => {
    document.body.classList.add('printing-qr');
    window.addEventListener('afterprint', () => document.body.classList.remove('printing-qr'), { once: true });
    window.print();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

const STEP_LABEL = (step) => {
  if (step.type === 'form') return t('form.sentAnswers');
  if (step.type === 'assign') return step.to ? t('staff.assignedTo', { name: step.toName || '' }) : t('staff.unassigned');
  return t(step.resubmitted ? 'status.step.resubmitted' : `status.step.${step.status}`);
};

/** Newest-first history, with who did it and any note. Messages are shown in their own thread instead. */
export function timeline(history) {
  return h('ol', { class: 'timeline' },
    [...(history || [])].filter((s) => s.type !== 'message').reverse().map((step) =>
      h('li', {},
        h('div', {},
          h('span', {}, STEP_LABEL(step)),
          step.byName && step.type !== 'assign' ? h('small', { class: 'timeline__by' }, ` · ${step.byName}`) : null,
          step.note ? h('p', { class: 'timeline__note' }, step.note) : null,
        ),
        h('time', { datetime: step.at }, formatDateTime(step.at)),
      ),
    ),
  );
}

/**
 * The conversation on a request (student ↔ staff), oldest first, and a box to write.
 * @param {{ history: object[], me: 'student'|'staff', canSend: boolean, onSend: (text: string) => Promise<boolean> }} options
 */
export function messageThread({ history, me, canSend, onSend }) {
  const messages = (history || []).filter((e) => e.type === 'message');
  const list = h('ol', { class: 'thread__list', 'aria-live': 'polite' },
    messages.length
      ? messages.map((m) => h('li', { class: `msg ${m.from === me ? 'msg--mine' : ''}` },
        h('p', { class: 'msg__who' }, m.from === me ? t('msg.you') : (m.byName || t(m.from === 'staff' ? 'msg.staff' : 'msg.student')),
          h('time', { datetime: m.at }, ` · ${formatDateTime(m.at)}`)),
        h('p', { class: 'msg__text' }, m.text)))
      : [h('li', { class: 'thread__empty' }, t(me === 'student' ? 'msg.emptyStudent' : 'msg.emptyStaff'))]);
  if (!canSend) return h('div', { class: 'thread' }, h('p', { class: 'details__heading' }, t('msg.title')), list);

  const box = h('textarea', { class: 'field__input field__input--area', rows: 2, maxlength: 2000, 'aria-label': t('msg.write'), placeholder: t('msg.placeholder') });
  const send = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, icon('send'), h('span', {}, t('msg.send')));
  const form = h('form', { class: 'thread__form', 'data-no-guard': '' }, box, send);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text) {
      box.focus();
      return;
    }
    send.setAttribute('aria-busy', 'true');
    try {
      if (await onSend(text)) box.value = '';
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    } finally {
      send.removeAttribute('aria-busy');
    }
  });
  return h('div', { class: 'thread' }, h('p', { class: 'details__heading' }, icon('message'), h('span', {}, t('msg.title'))), list, form);
}

/** How many messages the other side wrote (for a small count on the card). */
export const messagesFrom = (history, from) => (history || []).filter((e) => e.type === 'message' && e.from === from).length;

/** An online form's answers, with the questions as they were asked, and a print button. */
export function formAnswers(form, { title = '', reference = '', student = null } = {}) {
  if (!form || !form.fields || !form.fields.length) return null;
  const value = (f) => {
    const a = form.answers[f.id];
    if (f.type === 'checkbox') return a ? t('form.yes') : t('form.no');
    if (f.type === 'select') return Number.isInteger(a) && f.options[a] ? pick(f.options[a]) : '—';
    if (f.type === 'date' && a) return formatDate(`${a}T00:00:00`);
    return a === undefined || a === '' ? '—' : String(a);
  };
  const print = h('button', { type: 'button', class: 'btn btn--outline btn--sm no-print', 'data-print': '' }, icon('print'), h('span', {}, t('form.print')));
  const sheet = h('section', { class: 'answers' },
    h('div', { class: 'answers__head' },
      h('p', { class: 'details__heading' }, icon('form'), h('span', {}, t('form.answers'))),
      print),
    h('div', { class: 'print-only answers__print-head' },
      h('h2', {}, title),
      h('p', {}, [reference, student ? `${student.name} · ${student.studentId}` : '', formatDateTime(form.at)].filter(Boolean).join(' · '))),
    h('dl', { class: 'answers__list' },
      form.fields.flatMap((f) => [h('dt', {}, pick(f.label)), h('dd', {}, value(f))])));
  print.addEventListener('click', () => {
    sheet.classList.add('printing');
    document.body.classList.add('printing-answers');
    window.addEventListener('afterprint', () => {
      document.body.classList.remove('printing-answers');
      sheet.classList.remove('printing');
    }, { once: true });
    window.print();
  });
  return sheet;
}
