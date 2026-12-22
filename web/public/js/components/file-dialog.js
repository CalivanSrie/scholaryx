// A pop-up that asks for files (and optionally a message), used when submitting or re-sending a request.
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { errorText } from '../core/errors.js';

const MAX_FILES = 5;

/**
 * @param {{ title: string, intro?: string, requireFile?: boolean, withMessage?: boolean, purpose?: string,
 *           single?: boolean, confirmLabel: string,
 *           onConfirm: (files: File[], message: string, setBusy: Function) => Promise<boolean> }} options
 * purpose: what the files are for ('student', 'issued', 'form'), which sets the accepted types.
 * onConfirm returns true to close the pop-up.
 */
export function openFileDialog({ title, intro = '', requireFile = false, withMessage = false, purpose = 'student', single = false, extra = null, extraFirst = false, precheck = null, confirmLabel, onConfirm }) {
  const rules = UPLOAD_RULES[purpose];
  const rulesKey = rules.rulesKey;
  const input = h('input', { type: 'file', class: 'file-pick__input', id: 'file-pick', accept: rules.accept, multiple: !single });
  const chosen = h('ul', { class: 'file-pick__list', 'aria-live': 'polite' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const message = withMessage
    ? h('textarea', { class: 'field__input field__input--area', id: 'file-message', rows: 3, maxlength: 1000, placeholder: t('files.messagePlaceholder') })
    : null;
  const confirm = h('button', { type: 'submit', class: 'btn btn--primary' }, confirmLabel);
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('files.cancel'));

  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' },
    h('form', { method: 'dialog', class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'sheet-title' }, title),
      intro ? h('p', { class: 'sheet__intro' }, intro) : null,
      // An online form: its questions first; files are then only supporting documents.
      extraFirst ? extra : null,
      extraFirst && !requireFile ? h('p', { class: 'field__label sheet__sub' }, t('files.optional')) : null,
      h('label', { class: 'file-pick', for: 'file-pick' },
        icon('folder', 'icon--lg'),
        h('span', {}, h('strong', {}, t('files.choose')), h('small', {}, t(rulesKey))),
      ),
      input,
      chosen,
      message ? h('label', { class: 'field__label', for: 'file-message' }, t('files.message')) : null,
      message,
      extraFirst ? null : extra,
      error,
      h('div', { class: 'sheet__actions' }, cancel, confirm),
    ),
  );

  const picked = () => [...input.files];
  input.addEventListener('change', () => {
    error.hidden = true;
    chosen.replaceChildren(...picked().map((f) => h('li', {}, icon('docs'), h('span', {}, f.name), h('small', {}, sizeText(f.size)))));
  });
  cancel.addEventListener('click', () => dialog.close());
  // Escape while sending would hide the answer (a form error, "file too big") along with the window.
  dialog.addEventListener('cancel', (event) => { if (confirm.getAttribute('aria-busy') === 'true') event.preventDefault(); });
  dialog.addEventListener('close', () => {
    input.value = ''; // let go of the chosen originals
    dialog.remove();
  });

  const setBusy = (busy) => {
    if (busy) confirm.setAttribute('aria-busy', 'true');
    else confirm.removeAttribute('aria-busy');
  };

  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const files = picked();
    const ready = precheck ? precheck() : true;
    const problem = requireFile && !files.length ? 'files.needOne'
      : files.length > MAX_FILES ? 'files.tooMany'
      // Photos are made smaller before sending, so only other files are measured here.
      : files.some((f) => !f.type.startsWith('image/') && f.size > rules.maxBytes) ? 'files.tooBig'
      : '';
    error.hidden = !problem;
    if (problem) error.textContent = t(problem);
    if (problem || !ready) return;
    setBusy(true);
    try {
      if (await onConfirm(files, message ? message.value.trim() : '', setBusy)) dialog.close();
    } finally {
      setBusy(false);
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function sizeText(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const UPLOAD_ERRORS = {
  file_type_not_allowed: 'files.badType',
  file_name_unsafe: 'files.nameUnsafe',
  file_too_large: 'files.tooBig',
  file_unsafe: 'files.unsafe',
  file_locked: 'files.passwordLocked',
  file_broken: 'files.broken',
  image_too_large: 'files.imageTooLarge',
  image_unreadable: 'files.imageUnreadable',
  image_not_square: 'files.imageUnreadable',
  too_many_files: 'files.tooMany',
  upload_quota_full: 'files.quotaFull',
  empty_file: 'files.empty',
  request_locked: 'files.locked',
};

/** Message for an upload problem (wrong type, too big, unsafe, too many…); the rest (offline, limits, storage) from errorText. */
export function uploadErrorText(err) {
  const key = err && UPLOAD_ERRORS[err.code];
  return key ? t(key) : errorText(err);
}
