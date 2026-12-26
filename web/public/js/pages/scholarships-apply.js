import { api, uploadFile } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick, getLang, hasText, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import * as money from '../core/money.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { confirmBox } from '../components/confirm.js';

export const enc = encodeURIComponent;
const STATEMENT_MAX = 4000;

export function schError(err) {
  const code = err && err.code;
  if (code && hasText(`scholarships.error.${code}`)) return t(`scholarships.error.${code}`);
  return errorText(err);
}

export function amountText(satang, currency) {
  if (!money.isAmount(satang)) return '-';
  try {
    return money.format(satang, currency, getLang());
  } catch {
    return `${money.plain(satang)} ${currency || ''}`.trim();
  }
}

export function momentText(iso) {
  return iso ? formatDate(iso, { month: 'short' }) : '-';
}

export function dayText(date) {
  return date ? formatDate(`${date}T12:00:00Z`, { month: 'short' }) : '-';
}

export function statusBadge(status) {
  return h('span', { class: `status-tag sch-status sch-status--${status}` }, t(`scholarships.status.${status}`));
}

export function field(label, input, hint = '') {
  const id = `sch-f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'sch-hint' }, hint) : null);
}

export function eligibilityText(call) {
  const e = call.eligibility || {};
  const out = [];
  if (e.units && e.units.length) out.push(t('scholarships.elig.units', { units: e.units.map((u) => pick(u.name) || u.id).join(', ') }));
  if (e.admitYears && e.admitYears.length) out.push(t('scholarships.elig.years', { years: e.admitYears.join(', ') }));
  if (e.minGpax !== null && e.minGpax !== undefined) out.push(t('scholarships.elig.gpax', { gpax: Number(e.minGpax).toFixed(2) }));
  if (e.showGpax) out.push(t('scholarships.elig.showGpax'));
  return out.length ? out : [t('scholarships.elig.all')];
}

export function facts(rows) {
  return h('dl', { class: 'sch-facts' }, ...rows.filter((r) => r && r[1] !== null && r[1] !== undefined && r[1] !== '').flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

export function callFacts(call) {
  return facts([
    [t('scholarships.code'), call.code],
    [t('scholarships.sponsor'), call.sponsor],
    [t('scholarships.kindLabel'), t(`scholarships.kind.${call.kind}`)],
    [t('scholarships.amount'), amountText(call.amountSatang, call.currency)],
    [t('scholarships.awards'), String(call.awards)],
    [t('scholarships.dates'), `${dayText(call.opensOn)} – ${dayText(call.closesOn)}`],
    [t('scholarships.term'), call.termId || ''],
  ]);
}

export function openApplyForm(box, { call, app = null, onDone, say }) {
  const idemKey = crypto.randomUUID();
  let current = app;
  const docs = new Map((app ? app.documents : []).map((d) => [d.key, d.fileId]));
  const error = h('p', { class: 'sch-warn', role: 'alert', hidden: true });
  const show = (err) => {
    error.textContent = err ? schError(err) : '';
    error.hidden = !err;
  };
  const parts = [];
  let statement = null;
  if (call.statement) {
    statement = h('textarea', { maxlength: String(STATEMENT_MAX), rows: '6' });
    statement.value = app ? app.statement || '' : '';
    const counter = h('p', { class: 'sch-hint', 'aria-live': 'polite' });
    const count = () => { counter.textContent = t('scholarships.counter', { n: Array.from(statement.value).length, max: STATEMENT_MAX }); };
    statement.addEventListener('input', count);
    count();
    parts.push(field(t('langpolish.optional', { label: t('scholarships.statement') }), statement), counter);
  }
  const rules = UPLOAD_RULES.student;
  for (const d of call.documents || []) {
    const state = h('span', { class: 'sch-hint', 'aria-live': 'polite' }, docs.has(d.key) ? t('scholarships.uploaded') : t('scholarships.notUploaded'));
    const input = h('input', { type: 'file', accept: rules.accept });
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      input.disabled = true;
      state.textContent = t('scholarships.uploading');
      try {
        const out = await uploadFile('/scholarships/uploads', file, 'student');
        docs.set(d.key, out.file.id);
        state.textContent = t('scholarships.uploaded');
      } catch (err) {
        state.textContent = schError(err);
      } finally {
        input.disabled = false;
      }
    });
    parts.push(h('fieldset', { class: 'sch-fieldset' }, h('legend', {}, `${pick(d.name)}${d.required ? ` (${t('scholarships.required')})` : ''}`), input, state));
  }
  if ((call.documents || []).length) parts.push(h('p', { class: 'sch-hint' }, t(rules.rulesKey)));
  let consent = null;
  if (call.eligibility && call.eligibility.showGpax) {
    consent = h('input', { type: 'checkbox' });
    consent.checked = Boolean(app && app.shareGpax);
    parts.push(h('label', { class: 'sch-check' }, consent, t('scholarships.consent')));
  }
  const body = () => ({
    ...(statement ? { statement: statement.value } : {}),
    documents: [...docs].map(([key, fileId]) => ({ key, fileId })),
    ...(consent ? { shareGpax: consent.checked } : {}),
  });
  const save = async () => {
    if (!current) current = (await api('/scholarships/applications', { method: 'POST', body: { callId: call.id, idemKey, ...body() } })).application;
    else current = (await api(`/scholarships/applications/${enc(current.id)}`, { method: 'PUT', body: { version: current.version, ...body() } })).application;
    return current;
  };
  const busy = (b, fn) => async () => {
    b.setAttribute('aria-busy', 'true');
    show(null);
    try {
      await fn();
    } catch (err) {
      show(err);
    } finally {
      b.removeAttribute('aria-busy');
    }
  };
  const saveBtn = h('button', { type: 'button', class: 'btn btn--outline' }, t('scholarships.saveDraft'));
  const sendBtn = h('button', { type: 'button', class: 'btn btn--primary' }, icon('check'), t('scholarships.submit'));
  saveBtn.addEventListener('click', busy(saveBtn, async () => {
    await save();
    say(t('scholarships.draftSaved'));
  }));
  sendBtn.addEventListener('click', busy(sendBtn, async () => {
    const question = [t('scholarships.submitConfirm', { code: call.code }), statement && !statement.value.trim() ? t('scholarships.noStatement') : ''];
    if (!(await confirmBox(question.filter(Boolean).join(' '), { title: t('scholarships.submit'), confirmLabel: t('scholarships.submit') }))) return;
    const a = await save();
    await api(`/scholarships/applications/${enc(a.id)}/submit`, { method: 'POST', body: { version: a.version } });
    say(t('scholarships.sent'));
    await onDone();
  }));
  box.replaceChildren(h('form', { class: 'sch-form', novalidate: true, onsubmit: (e) => e.preventDefault() }, ...parts, error, h('div', { class: 'sch-actions' }, saveBtn, sendBtn)));
}
