import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { field } from './office-tabs.js';

const LEVEL_ICON = { ok: 'check', warn: 'alert', limit: 'x' };

export function attError(err) {
  return err && err.code && hasText(`attendance.error.${err.code}`) ? t(`attendance.error.${err.code}`) : errorText(err);
}

export function levelBadge(level) {
  return h('span', { class: `att-level att-level--${level}` }, icon(LEVEL_ICON[level] || 'info'), t(`attendance.level.${level}`));
}

export function shareText(r) {
  return t('attendance.shareOf', { percent: String(r.percent), absences: String(r.absences), planned: String(r.planned) });
}

export function codeBox(onDone) {
  const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: '6', required: true, class: 'att-code-input' });
  const out = h('p', { class: 'att-message', role: 'status', 'aria-live': 'polite', hidden: true });
  const form = h('form', { class: 'att-form att-checkin' }, h('h2', { class: 'att-title' }, t('attendance.checkInTitle')), h('p', { class: 'att-hint' }, t('attendance.codeHint')),
    field(t('attendance.codeLabel'), input), h('div', { class: 'att-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('attendance.checkIn'))), out);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    out.hidden = false;
    const submit = form.querySelector('button[type="submit"]');
    submit.setAttribute('aria-busy', 'true');
    try {
      const r = await api('/attendance/check-in', { method: 'POST', body: { code: input.value.trim() } });
      out.textContent = t('attendance.checkedIn', { course: `${r.courseCode} ${r.section}`, status: t(`attendance.status.${r.status}`), date: formatDate(r.date) });
      input.value = '';
      if (onDone) onDone();
    } catch (err) {
      out.textContent = attError(err);
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  return form;
}
