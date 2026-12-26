import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, formatDate, langLabel } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { withProof } from '../components/proof-dialog.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 50;
const KEY = /^[a-z][a-z0-9_.]{2,39}$/;
const MODULE = /^\.\/privacy-office-[a-z-]{2,30}\.js$/;
const KINDS = ['access', 'correction', 'erasure', 'restriction', 'objection', 'portability', 'other'];
const REASONS = ['legal_duty', 'contract', 'unfounded', 'other'];
const AUDIENCES = ['everyone', 'students', 'staff'];
const dayText = (day) => (day ? formatDate(`${day}T12:00:00Z`) : '-');

const say = (text) => tell($('#po-message'), text);

export function poField(label, input, hint = '') {
  const id = `po-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : '');
}

export function poTable(columns, rows, caption = '') {
  return h('div', { class: 'table-scroll po-scroll', tabindex: '0' },
    cardTable(h('table', { class: 'data-table po-table' },
      caption ? h('caption', { class: 'po-caption' }, caption) : '',
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell) => h('td', {}, cell === null || cell === undefined || cell === '' ? '-' : cell))))))));
}

export function poError() {
  return h('p', { class: 'po-warn', role: 'alert', hidden: true });
}

export function showError(box, err) {
  box.textContent = err && err.code === 'invalid_fields' ? t('privacy.office.invalid') : errorText(err);
  box.hidden = false;
}

function pager(offset, total, go) {
  return pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'privacy.office.prev', next: 'privacy.office.next', of: 'privacy.office.pageOf' } });
}

const pairInputs = (value = {}, max = 120, long = false) => ({
  en: long ? h('textarea', { rows: '3', maxlength: String(max) }, value.en || '') : h('input', { type: 'text', maxlength: String(max), value: value.en || '' }),
  th: long ? h('textarea', { rows: '3', maxlength: String(max) }, value.th || '') : h('input', { type: 'text', maxlength: String(max), value: value.th || '' }),
});

function audienceSelect(value = 'everyone') {
  return h('select', {}, ...AUDIENCES.map((a) => h('option', { value: a, selected: a === value }, t(`privacy.audience.${a}`))));
}

async function holdersView(box, p, offset = 0) {
  const data = await api(`/privacy/office/purposes/${encodeURIComponent(p.key)}/holders?limit=${PAGE}&offset=${offset}`);
  const back = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.back'));
  back.addEventListener('click', () => purposesView(box).catch((err) => say(errorText(err))));
  const csv = h('a', { class: 'btn btn--outline btn--sm', href: `/api/privacy/office/purposes/${encodeURIComponent(p.key)}/holders.csv`, download: '' }, t('privacy.office.csv'));
  const rows = data.items.map((r) => [r.studentId || '-', r.name || '-', r.unitName ? pick(r.unitName) : '-', h('time', { datetime: r.at }, formatDate(r.at, { withTime: true }))]);
  box.replaceChildren(
    h('div', { class: 'po-actions' }, back, data.items.length ? csv : ''),
    h('h2', { class: 'po-title' }, t('privacy.office.holdersOf', { name: pick(p.name) })),
    h('p', { class: 'po-hint' }, t('privacy.office.holdersNote')),
    data.items.length ? poTable([t('privacy.office.col.account'), t('privacy.office.col.name'), t('privacy.office.col.unit'), t('privacy.office.col.givenAt')], rows, t('privacy.office.holdersTotal', { n: data.total }))
      : h('p', { class: 'po-empty' }, t('privacy.office.noHolders')),
    pager(offset, data.total, (to) => holdersView(box, p, to).catch((err) => say(errorText(err)))));
}

function purposeForm(box, p = null) {
  const create = !p;
  const key = h('input', { type: 'text', maxlength: '40', value: p ? p.key : '', autocomplete: 'off', spellcheck: 'false', disabled: !create });
  const name = pairInputs(p ? p.name : {}, 120);
  const desc = pairInputs(p ? p.description : {}, 2000, true);
  const audience = audienceSelect(p ? p.audience : 'everyone');
  const status = h('select', {}, ...['active', 'retired'].map((s) => h('option', { value: s, selected: p && p.status === s }, t(`privacy.office.purposeStatus.${s}`))));
  const error = poError();
  const form = h('form', { class: 'po-panel' },
    h('h2', { class: 'po-title' }, create ? t('privacy.office.newPurpose') : t('privacy.office.editPurpose', { key: p.key })),
    poField(t('privacy.office.key'), key, t('privacy.office.keyHint')),
    poField(langLabel(t('privacy.office.nameField'), 'en', { need: 'required' }), name.en), poField(langLabel(t('privacy.office.nameField'), 'th'), name.th),
    poField(langLabel(t('privacy.office.descField'), 'en', { need: 'required' }), desc.en), poField(langLabel(t('privacy.office.descField'), 'th'), desc.th),
    poField(t('privacy.office.audience'), audience),
    create ? '' : poField(t('privacy.office.status'), status, t('privacy.office.retireHint')),
    h('p', { class: 'po-hint' }, t('privacy.office.textVersionHint')),
    error,
    h('div', { class: 'po-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('privacy.office.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    if (create && !KEY.test(key.value.trim())) {
      error.textContent = t('privacy.office.keyHint');
      error.hidden = false;
      return;
    }
    const body = {
      name: { en: name.en.value, th: name.th.value }, description: { en: desc.en.value, th: desc.th.value }, audience: audience.value,
      ...(create ? { key: key.value.trim() } : { version: p.version, status: status.value }),
    };
    try {
      await withProof((proof) => api(create ? '/privacy/office/purposes' : `/privacy/office/purposes/${encodeURIComponent(p.key)}`, { method: create ? 'POST' : 'PUT', body: { ...body, ...proof } }));
      say(t('privacy.office.saved'));
      await purposesView(box);
    } catch (err) {
      showError(error, err);
    }
  });
  return form;
}

async function purposesView(box) {
  const data = await api(`/privacy/office/purposes?limit=200`);
  const rows = data.items.map((p) => {
    const holders = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.holders'));
    holders.addEventListener('click', () => holdersView(box, p).catch((err) => say(errorText(err))));
    const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.edit'));
    edit.addEventListener('click', () => box.replaceChildren(purposeForm(box, p)));
    return [h('span', { class: 'po-ref' }, p.key), pick(p.name), t(`privacy.audience.${p.audience}`), t(`privacy.office.purposeStatus.${p.status}`), String(p.given), String(p.notGiven),
      h('span', { class: 'po-actions' }, holders, edit)];
  });
  const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('privacy.office.newPurpose'));
  add.addEventListener('click', () => box.replaceChildren(purposeForm(box)));
  box.replaceChildren(
    h('p', { class: 'po-hint' }, t('privacy.office.purposesNote')),
    h('div', { class: 'po-actions' }, add),
    data.items.length ? poTable([t('privacy.office.key'), t('privacy.office.col.name'), t('privacy.office.audience'), t('privacy.office.status'), t('privacy.office.col.given'),
      t('privacy.office.col.notGiven'), ''], rows) : h('p', { class: 'empty' }, t('privacy.office.noPurposes')),
    data.system.length ? h('div', { class: 'po-panel' }, h('h2', { class: 'po-title' }, t('privacy.office.systemPurposes')), h('p', { class: 'po-hint' }, t('privacy.office.systemNote')),
      h('ul', { class: 'po-list' }, ...data.system.map((p) => h('li', {}, h('a', { href: p.href }, pick(p.name)), ` · ${t(`privacy.audience.${p.audience}`)}`)))) : '',
  );
}

const requestFilter = { status: 'active', kind: '', offset: 0 };

async function requestDetail(box, id) {
  const data = await api(`/privacy/office/requests/${encodeURIComponent(id)}`);
  const r = data.request;
  const back = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.back'));
  back.addEventListener('click', () => {
    history.replaceState(null, '', '/privacy-office#requests');
    requestsView(box).catch((err) => say(errorText(err)));
  });
  const facts = h('dl', { class: 'po-facts' },
    h('dt', {}, t('privacy.office.col.ref')), h('dd', {}, r.ref),
    h('dt', {}, t('privacy.office.col.kind')), h('dd', {}, t(`privacy.kind.${r.kind}`)),
    h('dt', {}, t('privacy.office.col.requester')), h('dd', {}, r.requester ? `${r.requester.name} (${r.requester.studentId})` : '-'),
    h('dt', {}, t('privacy.office.status')), h('dd', {}, t(`privacy.status.${r.status}`)),
    h('dt', {}, t('privacy.office.col.due')), h('dd', {}, dayText(r.dueOn), r.overdue ? ` · ${t('privacy.office.overdue')}` : ''),
    h('dt', {}, t('privacy.office.col.handledBy')), h('dd', {}, r.handledBy ? r.handledBy.name : '-'));
  const parts = [h('div', { class: 'po-actions' }, back), h('div', { class: 'po-panel' }, facts,
    h('h3', { class: 'po-subtitle' }, t('privacy.office.requestText')), h('p', { class: 'po-text' }, r.text || t('privacy.office.noText')),
    r.answer ? h('h3', { class: 'po-subtitle' }, t('privacy.requests.answerTitle')) : '', r.answer ? h('p', { class: 'po-text' }, r.answer) : '',
    r.refusedReason ? h('p', { class: 'po-hint' }, t(`privacy.reason.${r.refusedReason}`)) : '')];
  const open = r.status === 'open' || r.status === 'in_progress';
  const error = poError();
  if (r.status === 'open') {
    const take = h('button', { type: 'button', class: 'btn btn--outline' }, t('privacy.office.take'));
    take.addEventListener('click', async () => {
      try {
        await withProof((proof) => api(`/privacy/office/requests/${encodeURIComponent(r.id)}/status`, { method: 'POST', body: { version: r.version, status: 'in_progress', ...proof } }));
        await requestDetail(box, r.id);
      } catch (err) {
        showError(error, err);
      }
    });
    parts.push(h('div', { class: 'po-actions' }, take));
  }
  if (open) {
    const answer = h('textarea', { rows: '6', maxlength: '3000' });
    const reason = h('select', {}, h('option', { value: '' }, t('privacy.office.notRefused')), ...REASONS.map((k) => h('option', { value: k }, t(`privacy.reason.${k}`))));
    const form = h('form', { class: 'po-panel' },
      h('h3', { class: 'po-subtitle' }, t('privacy.office.answerTitle')),
      h('p', { class: 'po-hint' }, t('privacy.office.answerNote')),
      poField(t('privacy.office.answer'), answer), poField(t('privacy.office.refuse'), reason),
      h('div', { class: 'po-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('privacy.office.sendAnswer'))));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await withProof((proof) => api(`/privacy/office/requests/${encodeURIComponent(r.id)}/answer`, { method: 'POST', body: { version: r.version, answer: answer.value, ...(reason.value ? { refusedReason: reason.value } : {}), ...proof } }));
        say(t('privacy.office.answered'));
        await requestDetail(box, r.id);
      } catch (err) {
        showError(error, err);
      }
    });
    parts.push(form);
  }
  if (data.exportReady && r.status !== 'withdrawn' && r.status !== 'refused') {
    const prep = h('button', { type: 'button', class: 'btn btn--outline' }, t('privacy.office.prepareExport'));
    prep.addEventListener('click', async () => {
      try {
        await withProof((proof) => api(`/privacy/office/requests/${encodeURIComponent(r.id)}/prepare-export`, { method: 'POST', body: { version: r.version, ...proof } }));
        say(t('privacy.office.exportPrepared'));
      } catch (err) {
        showError(error, err);
      }
    });
    parts.push(h('div', { class: 'po-actions' }, prep), h('p', { class: 'po-hint' }, t('privacy.office.exportNote')));
  }
  parts.push(error);
  box.replaceChildren(...parts);
}

async function requestsView(box) {
  const asked = new URLSearchParams(location.search).get('id');
  if (asked && /^pr_[0-9a-f-]{36}$/.test(asked)) {
    history.replaceState(null, '', '/privacy-office#requests');
    await requestDetail(box, asked);
    return;
  }
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(requestFilter.offset) });
  if (requestFilter.status) qs.set('status', requestFilter.status);
  if (requestFilter.kind) qs.set('kind', requestFilter.kind);
  const data = await api(`/privacy/office/requests?${qs}`);
  const status = h('select', {}, h('option', { value: '' }, t('privacy.office.allStatuses')), h('option', { value: 'active', selected: requestFilter.status === 'active' }, t('privacy.office.activeOnly')),
    ...['open', 'in_progress', 'answered', 'refused', 'withdrawn'].map((s) => h('option', { value: s, selected: requestFilter.status === s }, t(`privacy.status.${s}`))));
  const kind = h('select', {}, h('option', { value: '' }, t('privacy.office.allKinds')), ...KINDS.map((k) => h('option', { value: k, selected: requestFilter.kind === k }, t(`privacy.kind.${k}`))));
  const bar = h('form', { class: 'po-bar' }, poField(t('privacy.office.status'), status), poField(t('privacy.office.col.kind'), kind),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('privacy.office.show')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    Object.assign(requestFilter, { status: status.value, kind: kind.value, offset: 0 });
    requestsView(box).catch((err) => say(errorText(err)));
  });
  const rows = data.items.map((r) => {
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.open'));
    open.addEventListener('click', () => requestDetail(box, r.id).catch((err) => say(errorText(err))));
    return [h('span', { class: 'po-ref' }, r.ref), t(`privacy.kind.${r.kind}`), r.requester ? r.requester.name : '-', t(`privacy.status.${r.status}`),
      h('span', { class: r.overdue ? 'po-overdue' : '' }, dayText(r.dueOn), r.overdue ? ` · ${t('privacy.office.overdue')}` : ''), r.handledBy ? r.handledBy.name : '-', open];
  });
  box.replaceChildren(
    h('p', { class: 'po-hint' }, t('privacy.office.requestsNote')),
    bar,
    data.items.length ? poTable([t('privacy.office.col.ref'), t('privacy.office.col.kind'), t('privacy.office.col.requester'), t('privacy.office.status'), t('privacy.office.col.due'),
      t('privacy.office.col.handledBy'), ''], rows, t('privacy.office.requestsTotal', { n: data.total })) : h('p', { class: 'empty' }, t('privacy.office.noRequests')),
    pager(requestFilter.offset, data.total, (offset) => {
      requestFilter.offset = offset;
      requestsView(box).catch((err) => say(errorText(err)));
    }));
}

async function settingsView(box) {
  const { settings: s } = await api('/privacy/settings');
  const name = pairInputs(s.controller.name, 160);
  const email = h('input', { type: 'email', maxlength: '254', value: s.controller.email, autocomplete: 'off' });
  const phone = h('input', { type: 'tel', maxlength: '16', value: s.controller.phone, autocomplete: 'off', placeholder: '+66…' });
  const country = h('input', { type: 'text', maxlength: '2', value: s.controller.address.country, autocomplete: 'off', placeholder: 'TH' });
  const lines = h('textarea', { rows: '4' }, s.controller.address.lines.join('\n'));
  const dpoName = h('input', { type: 'text', maxlength: '160', value: s.dpo.name });
  const dpoEmail = h('input', { type: 'email', maxlength: '254', value: s.dpo.email, autocomplete: 'off' });
  const days = h('input', { type: 'number', min: '15', max: '90', step: '1', inputmode: 'numeric', value: String(s.requestDays) });
  const error = poError();
  const form = h('form', { method: 'post', class: 'po-panel' },
    h('h2', { class: 'po-title' }, t('privacy.office.controller')),
    poField(langLabel(t('privacy.office.nameField'), 'en', { need: 'required' }), name.en), poField(langLabel(t('privacy.office.nameField'), 'th'), name.th),
    poField(t('privacy.office.country'), country, t('privacy.office.countryHint')),
    poField(t('privacy.office.addressLines'), lines, t('privacy.office.addressHint')),
    poField(t('privacy.office.email'), email), poField(t('privacy.office.phone'), phone, t('privacy.office.phoneHint')),
    h('h2', { class: 'po-title' }, t('privacy.office.dpo')),
    poField(t('privacy.office.dpoName'), dpoName), poField(t('privacy.office.email'), dpoEmail),
    h('h2', { class: 'po-title' }, t('privacy.office.requestsSetting')),
    poField(t('privacy.office.requestDays'), days, t('privacy.office.requestDaysHint')),
    error,
    h('div', { class: 'po-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('privacy.office.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = {
      controller: {
        name: { en: name.en.value, th: name.th.value }, email: email.value.trim(), phone: phone.value.trim(),
        address: { country: country.value.trim().toUpperCase(), lines: lines.value.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 6) },
      },
      dpo: { name: dpoName.value, email: dpoEmail.value.trim() },
      requestDays: Number(days.value),
    };
    try {
      await withProof((proof) => api('/privacy/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(t('privacy.office.saved'));
    } catch (err) {
      showError(error, err);
    }
  });
  box.replaceChildren(form);
}

async function loadExtra(me) {
  const out = {};
  for (const tab of document.querySelectorAll('#po-tabs [role="tab"][data-module]')) {
    const file = tab.dataset.module;
    if (!MODULE.test(file)) continue;
    try {
      const mod = await import(file);
      if (typeof mod.ready === 'function' && typeof mod.render === 'function' && mod.ready(me)) out[tab.dataset.view] = (box) => mod.render(box, me);
    } catch (err) {
      console.error(err);
    }
  }
  return out;
}

start(async () => {
  const { me } = await boot({ page: 'privacy-office', titleKey: 'privacy.navOffice' });
  const p = (me && me.privacy) || {};
  const views = {};
  if (p.office) {
    views.notices = async (box) => (await import('./privacy-office-notices.js')).render(box, me);
    views.purposes = purposesView;
    if (p.requests) views.requests = requestsView;
    if (p.settings) views.settings = settingsView;
  }
  Object.assign(views, await loadExtra(me));
  const names = [...document.querySelectorAll('#po-tabs [role="tab"]')].map((b) => b.dataset.view).filter((v) => views[v]);
  if (!names.length) {
    say(t('privacy.office.noRight'));
    return;
  }
  const holder = $('#po-views');
  const boxes = new Map(names.map((n) => [n, h('section', { class: 'po-view', id: `po-view-${n}`, role: 'tabpanel', hidden: true })]));
  holder.replaceChildren(...boxes.values());
  const current = () => (names.includes(location.hash.slice(1)) ? location.hash.slice(1) : names[0]);
  const show = async () => {
    say('');
    const name = current();
    document.querySelectorAll('#po-tabs [role="tab"]').forEach((tab) => {
      tab.hidden = !names.includes(tab.dataset.view);
      tab.setAttribute('aria-selected', String(tab.dataset.view === name));
      tab.setAttribute('aria-controls', `po-view-${tab.dataset.view}`);
    });
    for (const [n, box] of boxes) box.hidden = n !== name;
    try {
      await views[name](boxes.get(name));
    } catch (err) {
      say(errorText(err));
    }
  };
  document.querySelectorAll('#po-tabs [role="tab"]').forEach((tab) => {
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/privacy-office#${tab.dataset.view}`);
      show();
    });
  });
  await show();
  window.addEventListener('hashchange', show);
});
