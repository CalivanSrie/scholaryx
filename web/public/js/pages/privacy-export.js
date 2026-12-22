import { api } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { errorText } from '../core/errors.js';

const OWN_ERRORS = ['not_ready', 'downloads_used', 'once_a_day', 'export_active'];
const STATUSES = ['queued', 'building', 'ready', 'failed', 'expired'];

export const ready = (me) => Boolean(me && me.dataExport && me.dataExport.use);

function idemKey() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function errorOf(err) {
  if (err && OWN_ERRORS.includes(err.code)) return t(`dataexport.error.${err.code}`);
  return errorText(err);
}

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return t('dataexport.sizeMb', { size: formatNumber(Math.round((n / 1048576) * 10) / 10) });
  return t('dataexport.sizeKb', { size: formatNumber(Math.max(1, Math.round(n / 1024))) });
}

const when = (iso) => (iso ? formatDate(iso, { withTime: true }) : '-');

function field(label, input) {
  const id = `dx-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input);
}

async function fetchZip(id, body) {
  let res;
  try {
    res = await fetch(`/api/data-export/me/${encodeURIComponent(id)}/download`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...appHeaders() }, body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('offline'), { code: 'offline' });
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw Object.assign(new Error('request_failed'), { code: (data && data.error) || 'request_failed', status: res.status, retryAfter: Number(res.headers.get('Retry-After')) || 0 });
  }
  return res.blob();
}

function downloadForm(cur, how, reload) {
  const message = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
  const secret = how === 'signin' ? null : h('input', how === 'code'
    ? { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '12' }
    : { type: 'password', autocomplete: 'current-password', maxlength: '256' });
  const button = h('button', { type: 'submit', class: 'btn btn--primary' }, t('dataexport.download'));
  const form = h('form', { class: 'pv-panel' },
    h('h3', { class: 'pv-title' }, t('dataexport.readyTitle')),
    h('p', { class: 'pv-hint' }, t('dataexport.readyMeta', { size: sizeText(cur.size), date: when(cur.expiresAt), left: formatNumber(cur.downloadsLeft) })),
    secret ? field(t(how === 'code' ? 'dataexport.code' : 'dataexport.password'), secret) : h('p', { class: 'pv-hint' }, t('dataexport.signinHint')),
    message, h('div', { class: 'pv-actions' }, button));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.hidden = true;
    button.setAttribute('aria-busy', 'true');
    try {
      const blob = await fetchZip(cur.id, secret ? { [how === 'code' ? 'code' : 'password']: secret.value } : {});
      if (secret) secret.value = '';
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `scholaryx-my-data-${String(cur.readyAt || '').slice(0, 10) || 'export'}.zip`, hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      await reload();
    } catch (err) {
      button.removeAttribute('aria-busy');
      message.textContent = errorOf(err);
      message.hidden = false;
    }
  });
  return form;
}

function statusPanel(cur, how, reload) {
  if (!cur || !STATUSES.includes(cur.status)) return h('p', { class: 'pv-empty' }, t('dataexport.noneYet'));
  if (cur.status === 'ready' && cur.downloadsLeft > 0) return downloadForm(cur, how, reload);
  const lines = [h('h3', { class: 'pv-title' }, t(`dataexport.status.${cur.status}`))];
  lines.push(h('p', { class: 'pv-hint' }, t('dataexport.askedAt', { date: when(cur.createdAt) })));
  if (cur.byOffice) lines.push(h('p', { class: 'pv-hint' }, t('dataexport.byOffice')));
  if (cur.status === 'queued' || cur.status === 'building') lines.push(h('p', { class: 'pv-hint' }, t('dataexport.wait')));
  if (cur.status === 'failed') lines.push(h('p', { class: 'pv-hint' }, t(cur.error === 'too_large' ? 'dataexport.failedTooLarge' : 'dataexport.failedOther')));
  if (cur.status === 'ready') lines.push(h('p', { class: 'pv-hint' }, t('dataexport.allUsed')));
  return h('div', { class: 'pv-panel', role: 'status' }, ...lines);
}

export async function render(box) {
  const draw = async () => {
    let data;
    try {
      data = await api('/data-export/me');
    } catch (err) {
      box.replaceChildren(h('p', { class: 'pv-warn', role: 'alert' }, errorOf(err)));
      return;
    }
    const cur = data.current;
    const busy = Boolean(cur) && ['queued', 'building'].includes(cur.status);
    const open = Boolean(cur) && cur.status === 'ready' && cur.downloadsLeft > 0;
    const message = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
    const ask = h('button', { type: 'button', class: 'btn btn--primary' }, t('dataexport.prepare'));
    ask.disabled = busy || open || Boolean(data.nextAt);
    let key = idemKey();
    ask.addEventListener('click', async () => {
      ask.setAttribute('aria-busy', 'true');
      message.hidden = true;
      try {
        await api('/data-export/me', { method: 'POST', body: { idemKey: key } });
        key = idemKey();
        await draw();
      } catch (err) {
        ask.removeAttribute('aria-busy');
        message.textContent = errorOf(err);
        message.hidden = false;
      }
    });
    const sections = Array.isArray(data.sections) ? data.sections : [];
    box.replaceChildren(
      h('div', { class: 'pv-panel' },
        h('h2', { class: 'pv-title' }, t('dataexport.title')),
        h('p', { class: 'pv-hint' }, t('dataexport.intro', { days: formatNumber(data.keepDays), times: formatNumber(data.maxDownloads) })),
        h('details', { class: 'pv-more' },
          h('summary', {}, t('dataexport.whatInside')),
          h('ul', { class: 'pv-list' }, ...sections.map((s) => h('li', {}, pick(s.name))))),
        h('details', { class: 'pv-more' },
          h('summary', {}, t('dataexport.whatNot')),
          h('ul', { class: 'pv-list' }, ...['secrets', 'others', 'internal', 'files', 'anonymous'].map((k) => h('li', {}, t(`dataexport.not.${k}`))))),
        data.nextAt && !busy && !open ? h('p', { class: 'pv-hint' }, t('dataexport.nextAt', { date: when(data.nextAt) })) : '',
        message,
        h('div', { class: 'pv-actions' }, ask)),
      statusPanel(cur, data.confirmWith, draw));
  };
  await draw();
}
