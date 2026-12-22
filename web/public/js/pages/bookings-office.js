import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { enc, bkError, whenText, statusBadge, resourceName, pager } from './bookings-calendar.js';
import { resourcesView } from './bookings-office-resources.js';

const P = 'bko';
const PAGE = 50;
const STATUSES = ['pending', 'approved', 'checked_out', 'overdue', 'returned', 'rejected', 'cancelled', 'expired'];

export function btn(label, onClick, kind = 'btn--outline') {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      say(P, bkError(err));
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

function clashText(kind) {
  return kind ? h('span', { class: 'status-tag bk-status bk-status--clash' }, icon('alert'), t(`bookings.clash.${kind}`)) : '';
}

function actionsFor(b, reload) {
  const out = [];
  if (b.status === 'approved' && b.kind === 'equipment') out.push(btn(t('bookings.checkout'), async () => { await api(`/bookings/${enc(b.id)}/checkout`, { method: 'POST', body: { version: b.version } }); await reload(); }));
  if (b.status === 'checked_out') out.push(btn(t('bookings.return'), async () => { await api(`/bookings/${enc(b.id)}/return`, { method: 'POST', body: { version: b.version } }); await reload(); }));
  if (['pending', 'approved'].includes(b.status) && Date.now() < Date.parse(b.endsAt)) {
    const box = h('div', { class: 'bk-inline' });
    out.push(btn(t('bookings.cancel'), async () => {
      const note = h('input', { type: 'text', maxlength: '300', required: true });
      const error = h('p', { class: 'bk-warn', role: 'alert', hidden: true });
      const form = h('form', { class: 'bk-inline-form' }, field(t('bookings.cancelNote'), note), error,
        h('div', { class: 'bk-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('bookings.cancelBooking'))));
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
          await api(`/bookings/${enc(b.id)}/cancel`, { method: 'POST', body: { version: b.version, note: note.value } });
          await reload();
        } catch (err) {
          error.textContent = bkError(err);
          error.hidden = false;
        }
      });
      box.replaceChildren(form);
      note.focus();
    }));
    out.push(box);
  }
  if (b.status === 'pending' && b.caseId) out.push(h('a', { class: 'btn btn--primary btn--sm', href: `/inbox?open=${enc(b.caseId)}` }, t('bookings.decide')));
  return out.length ? h('div', { class: 'bk-actions' }, ...out) : '-';
}

async function bookingsView(box, filters = {}) {
  const params = new URLSearchParams(location.search);
  const f = { resourceId: '', status: params.get('status') || '', from: '', to: '', offset: 0, caseId: params.get('case') || '', ...filters };
  const reload = () => bookingsView(box, f);
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  for (const k of ['resourceId', 'status', 'from', 'to']) if (f[k]) qs.set(k, f[k]);
  if (f.caseId) qs.set('case', f.caseId);
  const [data, res] = await Promise.all([api(`/bookings/office/bookings?${qs}`), api('/bookings/office/resources?limit=200')]);
  const resource = h('select', {}, h('option', { value: '' }, t('bookings.allResources')), ...res.items.map((r) => h('option', { value: r.id, selected: r.id === f.resourceId }, resourceName(r))));
  const status = h('select', {}, h('option', { value: '' }, t('bookings.allStatuses')), ...STATUSES.map((s) => h('option', { value: s, selected: s === f.status }, t(`bookings.status.${s}`))));
  const from = h('input', { type: 'date', value: f.from });
  const to = h('input', { type: 'date', value: f.to });
  const bar = h('form', { class: 'bk-bar' }, field(t('bookings.resource'), resource), field(t('bookings.statusLabel'), status), field(t('bookings.fromDate'), from), field(t('bookings.toDate'), to),
    h('button', { type: 'submit', class: 'btn btn--primary' }, t('bookings.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    bookingsView(box, { ...f, resourceId: resource.value, status: status.value, from: from.value, to: to.value, offset: 0, caseId: '' }).catch((err) => say(P, bkError(err)));
  });
  const rows = data.items.map((b) => [
    h('span', {}, whenText(b)), resourceName(b.resource), b.booker ? b.booker.name : '-', h('span', { class: 'bk-cell-text' }, b.purpose),
    h('span', { class: 'bk-badges' }, statusBadge(b), clashText(b.clash)), b.note || '-', actionsFor(b, reload),
  ]);
  box.replaceChildren(
    f.caseId ? h('p', { class: 'bk-note' }, t('bookings.caseView')) : '',
    bar,
    data.items.length ? table(P, [t('bookings.when'), t('bookings.resource'), t('bookings.booker'), t('bookings.purpose'), t('bookings.statusLabel'), t('bookings.note'), ''], rows)
      : h('p', { class: 'empty' }, t('bookings.noBookings')),
    pager(f.offset, PAGE, data.total, (offset) => bookingsView(box, { ...f, offset }).catch((err) => say(P, bkError(err)))),
  );
}

async function settingsView(box) {
  const data = await api('/bookings/settings');
  const keys = ['maxActivePerUser', 'maxLoanDays'];
  const inputs = Object.fromEntries(keys.map((k) => [k, h('input', { type: 'number', step: '1', min: '1', value: String(data.settings[k]), inputmode: 'numeric' })]));
  const error = h('p', { class: 'bk-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'bk-form' }, ...keys.map((k) => field(t(`bookings.setting.${k}`), inputs[k])), error,
    h('div', { class: 'bk-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('bookings.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/bookings/settings', { method: 'POST', body: { ...Object.fromEntries(keys.map((k) => [k, Number(inputs[k].value)])), ...proof } }));
      say(P, t('bookings.saved'));
    } catch (err) {
      error.textContent = bkError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(h('p', { class: 'bk-hint' }, t('bookings.settingsNote')), form);
}

start(async () => {
  const { me } = await boot({ page: 'bookings-office', titleKey: 'bookings.officeTitle' });
  const managing = Boolean(me && me.bookings && me.bookings.managing);
  const root = Boolean(me && me.bookings && me.bookings.root);
  const show = setUpTabs(P, 'bookings-office', [managing ? 'bookings' : '', managing ? 'resources' : '', root ? 'settings' : ''], {
    bookings: (box) => bookingsView(box),
    resources: (box) => resourcesView(box, { say: (text) => say(P, text) }),
    settings: (box) => settingsView(box),
  });
  await show();
  window.addEventListener('hashchange', show);
});
