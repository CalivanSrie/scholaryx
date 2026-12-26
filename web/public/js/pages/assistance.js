import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { showRefusal } from '../core/field-errors.js';
import { setUpTabs, table, field, caseLink, failed, say } from './office-tabs.js';

const P = 'as';
const CASE_ID = /^[\w-]{1,64}$/;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const needsText = (list) => (list || []).map((n) => t(`assist.need.${n}`)).join(', ');

function requestForm(needs, onDone) {
  const boxes = needs.map((n) => h('input', { type: 'checkbox', value: n }));
  const extra = h('input', { type: 'number', min: '5', max: '240', step: '5', value: '30' });
  const other = h('input', { type: 'text', maxlength: '300' });
  const description = h('textarea', { rows: '4', maxlength: '2000' });
  const from = h('input', { type: 'date', value: today() });
  const to = h('input', { type: 'date' });
  const consent = h('input', { type: 'checkbox' });
  const file = h('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png', multiple: true });
  const error = h('p', { class: 'as-message', role: 'alert', hidden: true });
  const extraPart = field(t('assist.extraMinutes'), extra);
  const otherPart = field(t('assist.otherDetail'), other);
  const needed = (key) => boxes.some((b) => b.value === key && b.checked);
  const sync = () => {
    extraPart.hidden = !needed('extra_time');
    otherPart.hidden = !needed('other');
  };
  boxes.forEach((b) => b.addEventListener('change', sync));
  sync();
  const needBox = h('fieldset', {}, h('legend', {}, t('assist.needs')), h('div', { class: 'as-checks' }, ...boxes.map((b) => h('label', { class: 'as-check' }, b, h('span', {}, t(`assist.need.${b.value}`))))));
  const form = h('form', { class: 'as-form' },
    needBox,
    extraPart, otherPart, field(t('assist.description'), description),
    field(t('assist.validFrom'), from), field(t('assist.validTo'), to), field(t('assist.evidence'), file),
    h('label', { class: 'as-consent' }, consent, h('span', {}, t('assist.consent'))), error,
    h('div', { class: 'as-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('assist.send'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.setAttribute('aria-busy', 'true');
    try {
      const evidenceIds = [];
      for (const f of [...file.files].slice(0, 5)) evidenceIds.push((await uploadFile('/assistance/me/evidence', f, 'student')).evidence.id);
      const picked = boxes.filter((b) => b.checked).map((b) => b.value);
      const body = {
        needs: picked, description: description.value, validFrom: from.value, validTo: to.value, consentShare: consent.checked, evidenceIds,
        ...(picked.includes('extra_time') ? { extraMinutes: Number(extra.value) } : {}), ...(picked.includes('other') ? { otherDetail: other.value } : {}),
      };
      await withProof((proof) => api('/assistance/me/requests', { method: 'POST', body: { ...body, ...proof } }));
      onDone();
    } catch (err) {
      showRefusal({ inputs: { needs: needBox, extraMinutes: extra, otherDetail: other, description, validFrom: from, validTo: to, consentShare: consent, evidenceIds: file }, err, box: error });
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  return form;
}

async function mine(box) {
  const [data, views] = await Promise.all([api('/assistance/me'), api('/assistance/me/views')]);
  const rows = data.requests.map((r) => {
    const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: r.status !== 'pending' }, t('assist.withdraw'));
    withdraw.addEventListener('click', async () => {
      try {
        await api(`/assistance/requests/${encodeURIComponent(r.id)}/withdraw`, { method: 'POST', body: {} });
        mine(box);
      } catch (err) {
        failed(P, err);
      }
    });
    return [formatDate(r.createdAt), needsText(r.needs), `${formatDate(r.validFrom)} – ${formatDate(r.validTo)}`, t(`assist.status.${r.status}`), withdraw];
  });
  box.replaceChildren(
    h('h2', { class: 'as-title' }, t('assist.newTitle')),
    requestForm(data.needs, () => { say(P, t('assist.sent')); mine(box); }),
    h('h2', { class: 'as-title' }, t('assist.myTitle')),
    rows.length ? table(P, [t('assist.col.created'), t('assist.needs'), t('assist.col.valid'), t('assist.col.status'), ''], rows) : h('p', { class: 'empty' }, t('assist.none')),
    ...(rows.length || views.items.length ? [
      h('h2', { class: 'as-title' }, t('assist.viewsTitle')),
      views.items.length ? table(P, [t('assist.col.viewer'), t('assist.col.at'), t('assist.col.what')], views.items.map((v) => [v.viewer.name, formatDateTime(v.at), t(`assist.what.${v.what}`)])) : h('p', { class: 'empty' }, t('assist.noViews')),
    ] : []),
  );
}

async function teaching(box) {
  const data = await api('/assistance/teaching');
  box.replaceChildren(...(data.sections.length ? data.sections.flatMap((s) => [
    h('h2', { class: 'as-title' }, `${s.courseCode} ${s.section}`),
    table(P, [t('assist.col.studentId'), t('assist.col.name'), t('assist.needs'), t('assist.extraMinutes')], s.items.map((i) => [i.student.studentId, i.student.name, needsText(i.needs), i.extraMinutes ? String(i.extraMinutes) : ''])),
  ]) : [h('p', { class: 'empty' }, t('assist.noStudents'))]));
}

async function openRequest(id, reload) {
  const data = await api(`/assistance/requests/${encodeURIComponent(id)}`);
  const r = data.request;
  const reason = h('input', { type: 'text', maxlength: '500' });
  const end = h('button', { type: 'button', class: 'btn btn--outline', hidden: r.status !== 'approved' }, t('assist.end'));
  end.addEventListener('click', async () => {
    try {
      await withProof((proof) => api(`/assistance/requests/${encodeURIComponent(r.id)}/end`, { method: 'POST', body: { reason: reason.value, ...proof } }));
      dialog.close();
      reload();
    } catch (err) {
      failed(P, err);
    }
  });
  const close = h('button', { type: 'button', class: 'btn btn--primary' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet', 'aria-label': t('assist.requestTitle') }, h('div', { class: 'sheet__body' },
    h('h2', { class: 'sheet__title' }, t('assist.requestTitle')),
    h('p', {}, data.student ? `${data.student.studentId} ${data.student.name}` : ''),
    h('p', {}, needsText(r.needs)),
    r.extraMinutes ? h('p', {}, `${t('assist.extraMinutes')}: ${r.extraMinutes}`) : null,
    h('p', {}, r.description || ''),
    r.otherDetail ? h('p', {}, r.otherDetail) : null,
    h('p', {}, r.consentShare ? t('assist.consentYes') : t('assist.consentNo')),
    h('ul', { class: 'as-list' }, ...r.evidenceIds.map((f, i) => h('li', {}, h('a', { href: `/api/assistance/requests/${encodeURIComponent(r.id)}/evidence/${encodeURIComponent(f)}` }, `${t('assist.evidence')} ${i + 1}`)))),
    r.caseId ? caseLink(r.caseId) : null,
    r.status === 'approved' ? field(t('assist.endReason'), reason) : null,
    h('div', { class: 'sheet__actions' }, end, close)));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

async function office(box) {
  const data = await api('/assistance/office');
  const rows = data.items.map((r) => {
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('assist.open'));
    open.addEventListener('click', () => openRequest(r.id, () => office(box)).catch((err) => failed(P, err)));
    return [r.student ? r.student.studentId : '', r.student ? r.student.name : '', formatDate(r.createdAt), t(`assist.status.${r.status}`), open];
  });
  box.replaceChildren(rows.length ? table(P, [t('assist.col.studentId'), t('assist.col.name'), t('assist.col.created'), t('assist.col.status'), ''], rows) : h('p', { class: 'empty' }, t('assist.none')));
}

start(async () => {
  const { me } = await boot({ page: 'assistance', titleKey: 'assist.pageTitle' });
  const a = (me && me.assist) || {};
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) {
    const box = $('#as-view-case');
    box.hidden = false;
    box.replaceChildren(caseLink(caseId));
  }
  const show = setUpTabs(P, 'assistance', [a.own ? 'mine' : '', a.teacher ? 'teaching' : '', a.office ? 'office' : ''], { mine, teaching, office });
  await show();
  window.addEventListener('hashchange', show);
});
