import { h } from '../core/dom.js';
import { t, hasText, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';

const WORDS = {
  code_wrong: 'apply.error.code_wrong',
  bad_email: 'apply.error.bad_email',
  form_expired: 'apply.error.form_expired',
  too_fast: 'apply.error.too_fast',
  apply_signed_out: 'apply.error.apply_signed_out',
  unauthorized: 'apply.error.apply_signed_out',
  consent_needed: 'apply.error.consent_needed',
  documents_missing: 'apply.error.documents_missing',
  details_missing: 'apply.error.details_missing',
  choices_missing: 'apply.error.choices_missing',
  details_locked: 'apply.error.details_locked',
  too_many_files: 'apply.error.too_many_files',
  round_closed: 'apply.error.round_closed',
  already_applied: 'apply.error.already_applied',
  idempotency_mismatch: 'apply.error.idempotency_mismatch',
  bad_idem_key: 'apply.error.idempotency_mismatch',
  unknown_field: 'apply.error.unknown_field',
  invalid_details: 'apply.error.invalid_details',
  bad_details: 'apply.error.bad_details',
  bad_document: 'apply.error.bad_document',
  too_many_choices: 'apply.error.too_many_choices',
  bad_choices: 'apply.error.bad_choices',
  application_changed: 'apply.error.application_changed',
  seats_full: 'apply.error.seats_full',
  confirm_closed: 'apply.error.confirm_closed',
  not_offered: 'apply.error.not_offered',
};

export function applyError(err) {
  const key = err && WORDS[err.code];
  return key && hasText(key) ? t(key) : errorText(err);
}

export function statusText(status) {
  return hasText(`apply.status.${status}`) ? t(`apply.status.${status}`) : String(status || '');
}

export const when = (iso) => (iso ? formatDate(iso, { withTime: true }) : '');

export const panel = (...children) => h('section', { class: 'ap-panel' }, ...children);

export const warn = (text) => h('p', { class: 'ap-warn', role: 'alert' }, text);

export const hint = (text) => h('p', { class: 'ap-hint' }, text);

export function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return t('apply.sizeMb', { n: (n / 1024 / 1024).toFixed(1) });
  return t('apply.sizeKb', { n: Math.max(1, Math.round(n / 1024)) });
}
