import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from './proof-dialog.js';

export const DOCGEN_ERRORS = {
  approval_unavailable: 'approvals.error.unavailable',
  already_revoked: 'docgen.error.alreadyRevoked',
  document_unreadable: 'docgen.error.unreadable',
  too_many_pages: 'docgen.error.tooManyPages',
  too_many_rows: 'docgen.error.tooManyRows',
  admin_only: 'docgen.error.notAllowed',
  sign_in_again: 'proof.signInAgain',
};

export const docgenError = (err) => (err && DOCGEN_ERRORS[err.code] ? t(DOCGEN_ERRORS[err.code]) : errorText(err));

export const pdfHref = (doc) => `/api/docgen/documents/${encodeURIComponent(doc.id)}/pdf`;

export function downloadPdf(doc) {
  const a = h('a', { href: pdfHref(doc), download: `${doc.templateKey}-${doc.code}.pdf`, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
}

function askReason(doc) {
  return new Promise((resolve) => {
    const id = `revoke-${doc.id}`;
    const input = h('textarea', { class: 'field__input field__input--area doc-revoke__reason', id: `${id}-reason`, maxlength: 500, rows: 3, required: true });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true }, t('docgen.revoke.needReason'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('docgen.revoke.cancel'));
    const ok = h('button', { type: 'submit', class: 'btn btn--danger' }, t('docgen.revoke.confirm'));
    let answer = null;
    const form = h('form', { method: 'dialog', class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: `${id}-title` }, t('docgen.revoke.title', { code: doc.code })),
      h('p', { class: 'sheet__intro' }, t('docgen.revoke.intro')),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: `${id}-reason` }, t('docgen.revoke.reason')), input),
      error,
      h('div', { class: 'sheet__actions' }, cancel, ok));
    const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': `${id}-title` }, form);
    form.addEventListener('submit', (e) => {
      const reason = input.value.trim();
      if (!reason) {
        e.preventDefault();
        error.hidden = false;
        input.focus();
        return;
      }
      answer = reason;
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

async function revoke(doc, onChange) {
  const reason = await askReason(doc);
  if (!reason) return;
  try {
    await withProof((proof) => api(`/docgen/documents/${encodeURIComponent(doc.id)}/revoke`, { method: 'POST', body: { reason, ...proof } }));
    toast(t('docgen.revoke.done'));
    await onChange();
  } catch (err) {
    if (err.code === 'cancelled') return;
    toast(docgenError(err), { tone: 'error' });
  }
}

export function docRow(doc, { staff = false, onChange = () => {} } = {}) {
  const revoked = Boolean(doc.revokedAt);
  const status = h('span', { class: `doc-row__status ${revoked ? 'doc-row__status--off' : 'doc-row__status--ok'}` },
    icon(revoked ? 'x' : 'check'), h('span', {}, revoked ? t('docgen.list.revoked', { date: formatDate(doc.revokedAt) }) : t('docgen.list.valid')));
  const date = formatDate(doc.issuedAt);
  const lines = staff
    ? [
      h('p', { class: 'doc-row__who' }, `${doc.subject.name} · ${doc.subject.studentId}`),
      h('p', { class: 'doc-row__meta' }, `${t('docgen.list.issuedBy', { date, name: doc.issuedBy || '–' })} · ${doc.code}`),
      revoked && doc.revokeReason ? h('p', { class: 'doc-row__meta' }, t('docgen.list.reason', { reason: doc.revokeReason })) : null,
    ]
    : [h('p', { class: 'doc-row__meta' }, t('docgen.mine.issued', { date, code: doc.code }))];
  const actions = [];
  if (staff || !revoked) {
    actions.push(h('a', { class: 'btn btn--outline btn--sm', href: pdfHref(doc), download: `${doc.templateKey}-${doc.code}.pdf` },
      icon('download'), h('span', {}, t('docgen.list.download'))));
  }
  if (staff && doc.canRevoke) {
    actions.push(h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => revoke(doc, onChange) }, t('docgen.list.revoke')));
  }
  return h('li', { class: `doc-row${revoked ? ' doc-row--off' : ''}` },
    h('div', { class: 'doc-row__text' },
      h('p', { class: 'doc-row__title' }, pick(doc.title)),
      ...lines.filter(Boolean),
      status),
    actions.length ? h('div', { class: 'doc-row__actions' }, ...actions) : null);
}
