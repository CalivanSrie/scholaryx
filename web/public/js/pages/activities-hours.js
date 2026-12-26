import { api, uploadFile, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { featureOn } from '../core/features.js';
import { $, h } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { emptyState } from '../components/states.js';
import { table } from './office-tabs.js';
import { enc, newKey, acError, dayText, categoryName, statusBadge, pager, field, btn } from './activities-common.js';

const PAGE = 25;

function totalsBox(totals, categories) {
  const byCategory = totals.byCategory.map((c) => h('li', {}, `${pick(c.name) || categoryName(categories, c.category)}: ${c.time}`));
  const byTerm = totals.byTerm.map((x) => h('li', {}, `${x.termId || t('activities.noTerm')}: ${x.time}`));
  return [
    h('div', {}, h('h3', { class: 'ac-subtitle' }, t('activities.byCategory')), byCategory.length ? h('ul', {}, ...byCategory) : h('p', { class: 'ac-hint' }, t('activities.noHours'))),
    h('div', {}, h('h3', { class: 'ac-subtitle' }, t('activities.byTerm')), byTerm.length ? h('ul', {}, ...byTerm) : h('p', { class: 'ac-hint' }, t('activities.noHours'))),
  ];
}

async function downloadPdf(button, say) {
  button.setAttribute('aria-busy', 'true');
  try {
    const res = await fetch(`/api/activities/me/hours/pdf?lang=${encodeURIComponent(getLang())}`, { credentials: 'same-origin', headers: appHeaders() });
    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: t('activities.hoursFileName'), hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (err) {
    say(acError(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

export function showHours({ say, categories }) {
  let offset = 0;
  const select = $('#ac-hours-category');
  const load = async (to = 0) => {
    offset = to;
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (select.value) qs.set('category', select.value);
    const data = await api(`/activities/me/hours?${qs}`);
    if (!select.dataset.filled) {
      select.dataset.filled = '1';
      select.replaceChildren(h('option', { value: '' }, t('activities.categoryAll')), ...categories().filter((c) => c.active).map((c) => h('option', { value: c.key }, pick(c.name) || c.key)));
    }
    const counted = Boolean(select.value || data.items.length || data.totals.byCategory.length || data.totals.byTerm.length);
    $('#ac-hours-total').textContent = t('activities.hoursTotal', { time: data.totals.time });
    $('#ac-hours-total').hidden = !counted;
    $('#ac-hours-tools').hidden = !counted;
    $('#ac-hours-totals').hidden = !counted;
    $('#ac-hours-totals').replaceChildren(...totalsBox(data.totals, categories()));
    const rows = data.items.map((i) => [
      dayText(i.on), i.kind === 'claim' ? [i.title, i.organiser].filter(Boolean).join(' · ') : `${pick(i.name) || ''} ${i.ref || ''}`.trim(), pick(i.categoryName) || i.category, i.termId || '-', i.time]);
    $('#ac-hours-table').replaceChildren(data.items.length
      ? table('ac', [t('activities.col.date'), t('activities.col.activity'), t('activities.category'), t('activities.col.term'), t('activities.col.time')], rows)
      : h('p', { class: 'empty' }, t('activities.noHours')));
    $('#ac-hours-pager').replaceChildren(pager('ac', offset, PAGE, data.total, (o) => load(o).catch((err) => say(acError(err)))));
  };
  select.addEventListener('change', () => load(0).catch((err) => say(acError(err))));
  const pdf = $('#ac-hours-pdf');
  pdf.hidden = !featureOn('docgen');
  pdf.addEventListener('click', () => downloadPdf(pdf, say));
  load(0).catch((err) => say(acError(err)));
}

export function showClaims({ say, categories, today }) {
  const form = $('#ac-claim-form');
  const list = $('#ac-claims-list');
  let offset = 0;
  let key = newKey();
  let uploaded = [];
  const build = () => {
    uploaded = [];
    const category = h('select', { required: true }, ...categories().filter((c) => c.active).map((c) => h('option', { value: c.key }, pick(c.name) || c.key)));
    const title = h('input', { type: 'text', maxlength: '160', required: true });
    const organiser = h('input', { type: 'text', maxlength: '160', required: true });
    const on = h('input', { type: 'date', required: true, max: today() || undefined });
    const hoursIn = h('input', { type: 'number', min: '0', max: '99', step: '1', inputmode: 'numeric', value: '1' });
    const minutesIn = h('input', { type: 'number', min: '0', max: '59', step: '5', inputmode: 'numeric', value: '0' });
    const files = h('input', { type: 'file', accept: '.pdf,application/pdf,image/*', multiple: true });
    const error = h('p', { class: 'ac-warn', role: 'alert', hidden: true });
    form.replaceChildren(
      h('div', { class: 'ac-fields' }, field(t('activities.category'), category), field(t('activities.claim.title'), title), field(t('activities.claim.organiser'), organiser)),
      h('div', { class: 'ac-fields' }, field(t('activities.claim.on'), on), field(t('activities.claim.hours'), hoursIn), field(t('activities.claim.minutes'), minutesIn),
        field(t('activities.claim.files'), files, t('activities.claim.filesHint'))),
      error,
      h('div', { class: 'ac-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('activities.claim.send'))));
    form.onsubmit = async (event) => {
      event.preventDefault();
      error.hidden = true;
      const submit = form.querySelector('button[type="submit"]');
      submit.setAttribute('aria-busy', 'true');
      try {
        const chosen = [...files.files].slice(0, 3);
        const minutes = (Number(hoursIn.value) || 0) * 60 + (Number(minutesIn.value) || 0);
        const fields = {};
        if (!chosen.length) fields.fileIds = 'invalid';
        if (!title.value.trim()) fields.title = 'required';
        if (!organiser.value.trim()) fields.organiser = 'required';
        if (!on.value) fields.on = 'invalid';
        if (minutes < 15) fields.minutes = 'invalid';
        if (Object.keys(fields).length) throw new ApiError(400, 'invalid_fields', { fields });
        const signature = chosen.map((f) => `${f.name}|${f.size}|${f.lastModified}`).join(',');
        if (!uploaded.length || uploaded.signature !== signature) {
          const ids = [];
          for (const f of chosen) ids.push((await uploadFile('/activities/uploads', f, 'student')).file.id);
          uploaded = ids;
          uploaded.signature = signature;
        }
        const fileIds = uploaded;
        await api('/activities/claims', { method: 'POST', body: { category: category.value, title: title.value, organiser: organiser.value, on: on.value, minutes, fileIds, idemKey: key } });
        key = newKey();
        toast(t('activities.claim.sent'));
        build();
        await load(0);
      } catch (err) {
        if (err && err.data && err.data.fields && err.data.fields.fileIds) uploaded = [];
        const fields = err && err.data && err.data.fields ? Object.keys(err.data.fields).join(', ') : '';
        error.textContent = fields ? `${acError(err)} (${fields})` : acError(err);
        error.hidden = false;
      } finally {
        submit.removeAttribute('aria-busy');
      }
    };
  };
  const load = async (to = 0) => {
    offset = to;
    const data = await api(`/activities/me/claims?limit=${PAGE}&offset=${offset}`);
    list.replaceChildren(...data.items.map((c) => h('li', { class: 'ac-card' },
      h('div', { class: 'ac-card__head' }, h('h3', { class: 'ac-card__name' }, c.title), statusBadge(c.status)),
      h('p', { class: 'ac-hint' }, [c.organiser, dayText(c.on), categoryName(categories(), c.category), c.time].join(' · ')),
      c.status === 'pending' ? h('div', { class: 'ac-actions' }, btn(t('activities.claim.withdraw'), async () => {
        if (!(await confirmBox(t('activities.claim.withdrawAsk'), { confirmLabel: t('activities.claim.withdraw') }))) return;
        await api(`/activities/claims/${enc(c.id)}/withdraw`, { method: 'POST', body: { version: c.version } });
        await load(offset);
      }, say)) : null)));
    if (!data.items.length) list.append(emptyState(t('activities.claim.none')));
    $('#ac-claims-pager').replaceChildren(pager('ac', offset, PAGE, data.total, (o) => load(o).catch((err) => say(acError(err)))));
  };
  build();
  load(0).catch((err) => say(acError(err)));
}
