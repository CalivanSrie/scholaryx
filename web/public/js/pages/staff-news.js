import { api } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { t, pick, requiredLanguage, languageName } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { emptyState, errorState } from '../components/states.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { featureOn } from '../core/features.js';
import { withProof } from '../components/proof-dialog.js';
import { pager as pagerBar } from '../components/pager.js';
import { unitLabeller } from './unit-label.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';

const PAGE = 20;
const PEOPLE_PAGE = 50;
const enc = encodeURIComponent;
const LISTS = ['roles', 'unitIds', 'admitYears', 'sectionIds', 'curriculumIds'];
const TEXT_FIELDS = ['titleTh', 'titleEn', 'bodyTh', 'bodyEn'];
const news = {
  editing: null, options: null, kind: 'everyone', picked: emptyPicks(), sectionNames: new Map(), offset: 0, people: null, peopleOffset: 0, seq: 0,
};

function emptyPicks() {
  return Object.fromEntries(LISTS.map((k) => [k, new Set()]));
}

export function newsAllowed(me) {
  const can = Boolean(me && me.permissions && me.permissions.includes('staff.content')) || Boolean(me && me.announcements && me.announcements.post);
  return can && featureOn('announcements');
}

function check(label, checked, onChange, extra = {}) {
  const input = h('input', { type: 'checkbox', ...(checked ? { checked: true } : {}) });
  input.addEventListener('change', () => onChange(input.checked));
  const box = h('label', { class: 'an-check', ...extra }, input, h('span', {}, label));
  return box;
}

function radio(name, value, label, checked, onChange) {
  const input = h('input', { type: 'radio', name, value, ...(checked ? { checked: true } : {}) });
  input.addEventListener('change', () => { if (input.checked) onChange(value); });
  return h('label', { class: 'an-check' }, input, h('span', {}, label));
}

function unitDepths(units) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const depth = (u) => {
    let n = 0;
    let cur = u;
    while (cur && cur.parentId && byId.has(cur.parentId) && n < 10) {
      n += 1;
      cur = byId.get(cur.parentId);
    }
    return n;
  };
  const children = new Map();
  for (const u of units) {
    const p = u.parentId && byId.has(u.parentId) ? u.parentId : '';
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(u);
  }
  const out = [];
  const walk = (p) => {
    for (const u of (children.get(p) || []).sort((a, b) => String(a.code).localeCompare(String(b.code)))) {
      out.push({ unit: u, depth: depth(u) });
      walk(u.id);
    }
  };
  walk('');
  return out;
}

function audienceBody() {
  if (news.kind === 'everyone') return { kind: 'everyone' };
  const out = { kind: 'groups' };
  for (const k of LISTS) out[k] = [...news.picked[k]];
  return out;
}

const countLater = debounce(() => liveCount(), 400);

async function liveCount() {
  const box = $('#news-count');
  if (news.editing) {
    box.textContent = '';
    return;
  }
  const aud = audienceBody();
  if (aud.kind === 'groups' && !LISTS.some((k) => aud[k].length)) {
    box.textContent = t('announcements.pickSomething');
    return;
  }
  const mine = ++news.seq;
  try {
    const { count } = await api('/staff/announcements/audience-count', { method: 'POST', body: { audience: aud } });
    if (mine === news.seq) box.textContent = t('announcements.reach', { count });
  } catch (err) {
    if (mine === news.seq) box.textContent = errorText(err);
  }
}

function changed() {
  countLater();
}

function sectionChips() {
  const list = h('ul', { class: 'an-chips' });
  for (const id of news.picked.sectionIds) {
    const remove = h('button', { type: 'button', 'aria-label': t('announcements.removeSection', { name: news.sectionNames.get(id) || id }) }, '×');
    remove.addEventListener('click', () => {
      news.picked.sectionIds.delete(id);
      renderGroups();
      changed();
    });
    list.append(h('li', { class: 'an-chip' }, h('span', {}, news.sectionNames.get(id) || id), remove));
  }
  return list;
}

function renderGroups() {
  const box = $('#news-groups');
  const o = news.options;
  box.hidden = news.kind !== 'groups';
  if (box.hidden || !o) {
    box.replaceChildren();
    return;
  }
  const toggle = (k, v) => (on) => {
    if (on) news.picked[k].add(v);
    else news.picked[k].delete(v);
    changed();
  };
  const group = (title, hint, ...content) => h('div', { class: 'an-fieldset' }, h('p', { class: 'an-subtitle' }, title), hint ? h('p', { class: 'an-hint' }, hint) : null, ...content);
  const label = unitLabeller(o.units);
  const units = h('div', { class: 'an-units' }, ...unitDepths(o.units).map(({ unit, depth }) => {
    const row = check(label(unit), news.picked.unitIds.has(unit.id), toggle('unitIds', unit.id));
    row.style.setProperty('--depth', String(depth));
    return row;
  }));
  const roles = h('div', { class: 'an-checks' }, ...o.roles.map((r) => check(pick(r.name) || r.id, news.picked.roles.has(r.id), toggle('roles', r.id))));
  const years = h('div', { class: 'an-checks' }, ...o.years.map((y) => check(String(y), news.picked.admitYears.has(y), toggle('admitYears', y))));
  const curricula = o.curricula.length
    ? h('div', { class: 'an-units' }, ...o.curricula.map((c) => check(`${c.code} ${pick(c.name) || ''}`.trim(), news.picked.curriculumIds.has(c.id), toggle('curriculumIds', c.id))))
    : h('p', { class: 'an-hint' }, t('announcements.noCurricula'));
  const searchId = 'news-section-q';
  const search = h('input', { class: 'field__input', id: searchId, type: 'search', maxlength: 40, autocomplete: 'off' });
  const results = h('ul', { class: 'an-chips' });
  const chips = h('div', {}, sectionChips());
  search.addEventListener('input', debounce(async () => {
    const q = search.value.trim();
    results.replaceChildren();
    if (!q) return;
    try {
      const found = await api(`/staff/announcements/audience-options?q=${enc(q)}`);
      results.replaceChildren(...found.sections.map((s) => {
        const name = `${s.courseCode} ${t('announcements.sectionShort', { section: s.section })} · ${s.termId}`;
        const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('check'), name);
        add.addEventListener('click', () => {
          news.sectionNames.set(s.id, name);
          news.picked.sectionIds.add(s.id);
          chips.replaceChildren(sectionChips());
          changed();
        });
        return h('li', {}, add);
      }));
      if (!found.sections.length) results.append(h('li', { class: 'an-hint' }, t('announcements.noSections')));
    } catch (err) {
      results.replaceChildren(h('li', { class: 'an-hint' }, errorText(err)));
    }
  }, 300));
  box.replaceChildren(
    h('p', { class: 'an-hint' }, t('announcements.groupsHint')),
    group(t('announcements.units'), o.everyone ? '' : t('announcements.unitsHint'), units),
    group(t('announcements.sections'), '', h('div', { class: 'field' }, h('label', { class: 'field__label', for: searchId }, t('announcements.sectionSearch')), search), results, chips),
    group(t('announcements.curricula'), '', curricula),
    group(t('announcements.roles'), t('announcements.narrowHint'), roles),
    group(t('announcements.years'), t('announcements.narrowHint'), years),
  );
}

function renderKind() {
  const box = $('#news-kind');
  const o = news.options;
  const items = [];
  if (o && o.everyone) items.push(radio('news-kind', 'everyone', t('announcements.kind.everyone'), news.kind === 'everyone', pickKind));
  items.push(radio('news-kind', 'groups', t('announcements.kind.groups'), news.kind === 'groups', pickKind));
  box.replaceChildren(...items);
}

function showPublicPage() {
  const field = $('#news-public-page-field');
  field.hidden = news.kind !== 'everyone';
  if (field.hidden) $('#news-form').publicPage.checked = false;
}

function pickKind(kind) {
  news.kind = kind;
  showPublicPage();
  renderGroups();
  changed();
}

function lockAudience(locked) {
  $('#news-audience-locked').hidden = !locked;
  $('#news-kind').hidden = locked;
  $('#news-groups').hidden = locked || news.kind !== 'groups';
  $('#news-require-ack').disabled = locked;
}

function lockText(locked) {
  const form = $('#news-form');
  $('#news-text-locked').hidden = !locked;
  for (const name of TEXT_FIELDS) form[name].readOnly = locked;
}

function resetForm() {
  news.editing = null;
  $('#news-form').reset();
  clearRefusal(problemFields(), $('#news-error'));
  lockText(false);
  $('#news-form-title').textContent = t('staff.news.add');
  $('#news-save').textContent = t('staff.news.publish');
  $('#news-cancel').hidden = true;
  $('#news-error').hidden = true;
  $('#news-ack-by-field').hidden = true;
  news.kind = news.options && news.options.everyone ? 'everyone' : 'groups';
  news.picked = emptyPicks();
  showPublicPage();
  lockAudience(false);
  renderKind();
  renderGroups();
  changed();
}

function startEdit(a) {
  const form = $('#news-form');
  news.editing = a;
  form.titleTh.value = (a.title && a.title.th) || '';
  form.titleEn.value = (a.title && a.title.en) || '';
  form.bodyTh.value = (a.body && a.body.th) || '';
  form.bodyEn.value = (a.body && a.body.en) || '';
  form.important.checked = Boolean(a.important);
  form.publicPage.checked = Boolean(a.publicPage);
  form.requireAck.checked = Boolean(a.requireAck);
  form.ackBy.value = a.ackBy || '';
  form.expiresOn.value = a.expiresOn || '';
  $('#news-ack-by-field').hidden = !a.requireAck;
  news.kind = a.audience.kind;
  showPublicPage();
  lockAudience(true);
  clearRefusal(problemFields(), $('#news-error'));
  lockText(a.ackCount > 0);
  $('#news-count').textContent = audienceText(a);
  $('#news-form-title').textContent = t('staff.news.edit');
  $('#news-save').textContent = t('staff.saveChanges');
  $('#news-cancel').hidden = false;
  form[requiredTitle()].focus();
}

function idemKey() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const requiredTitle = () => (requiredLanguage() === 'th' ? 'titleTh' : 'titleEn');

function problemFields() {
  const form = $('#news-form');
  return { title: form[requiredTitle()], ackBy: form.ackBy, expiresOn: form.expiresOn };
}

function showProblem(err) {
  const box = $('#news-error');
  const fields = (err.code === 'invalid_fields' && err.data && err.data.fields) || {};
  showRefusal({ inputs: problemFields(), err, box });
  if (fields.title) box.textContent = t('staff.news.needTitle', { language: languageName(requiredLanguage()) });
  else if (fields.ackBy || fields.expiresOn) box.textContent = t('announcements.datesInvalid');
}

async function submit(event) {
  event.preventDefault();
  const form = $('#news-form');
  clearRefusal(problemFields(), $('#news-error'));
  const body = {
    titleTh: form.titleTh.value, titleEn: form.titleEn.value, bodyTh: form.bodyTh.value, bodyEn: form.bodyEn.value, important: form.important.checked,
  };
  if (news.kind === 'everyone') body.publicPage = form.publicPage.checked;
  const save = $('#news-save');
  save.setAttribute('aria-busy', 'true');
  try {
    if (news.editing) {
      const a = news.editing;
      body.version = a.version;
      body.expiresOn = form.expiresOn.value || null;
      if (a.requireAck) body.ackBy = form.ackBy.value || null;
      await api(`/staff/announcements/${enc(a.id)}`, { method: 'POST', body });
      toast(t('staff.saved'));
    } else {
      body.audience = audienceBody();
      body.requireAck = form.requireAck.checked;
      if (body.requireAck && form.ackBy.value) body.ackBy = form.ackBy.value;
      if (form.expiresOn.value) body.expiresOn = form.expiresOn.value;
      body.idemKey = idemKey();
      const out = await api('/staff/announcements', { method: 'POST', body });
      toast(t(out.announcement.fanout === 'pending' ? 'announcements.sending' : 'staff.news.published'));
    }
    resetForm();
    await loadList();
  } catch (err) {
    showProblem(err);
  } finally {
    save.removeAttribute('aria-busy');
  }
}

function audienceText(a) {
  if (a.audience.kind === 'everyone') return a.requireAck ? t('announcements.toEveryoneAck', { count: a.audienceCount }) : t('announcements.toEveryone');
  const parts = [];
  if (a.audience.unitIds.length) parts.push(t('announcements.countUnits', { count: a.audience.unitIds.length }));
  if (a.audience.sectionIds.length) parts.push(t('announcements.countSections', { count: a.audience.sectionIds.length }));
  if (a.audience.curriculumIds.length) parts.push(t('announcements.countCurricula', { count: a.audience.curriculumIds.length }));
  if (a.audience.roles.length) parts.push(t('announcements.countRoles', { count: a.audience.roles.length }));
  if (a.audience.admitYears.length) parts.push(t('announcements.countYears', { list: a.audience.admitYears.join(', ') }));
  return `${t('announcements.toGroups', { count: a.audienceCount })}: ${parts.join(', ')}`;
}

function statsText(a) {
  const parts = [t('announcements.readCount', { read: a.readCount, total: a.audienceCount })];
  if (a.requireAck) parts.push(t('announcements.ackCount', { acked: a.ackCount, total: a.audienceCount }));
  if (a.requireAck && a.ackBy) parts.push(t('announcements.ackByLine', { date: formatDate(a.ackBy) }));
  if (a.expiresOn) parts.push(t('announcements.expiresLine', { date: formatDate(a.expiresOn) }));
  return parts.join(' · ');
}

function statusTag(a) {
  if (a.status === 'withdrawn') return h('span', { class: 'an-status an-status--withdrawn' }, icon('alert'), t('announcements.status.withdrawn'));
  if (a.fanout === 'pending') return h('span', { class: 'an-status an-status--pending' }, icon('clock'), t('announcements.status.sending'));
  return null;
}

function row(a) {
  const actions = [];
  if (a.canEdit) {
    const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('staff.edit'));
    edit.addEventListener('click', () => startEdit(a));
    actions.push(edit);
  }
  if (a.canPeople && a.status === 'published' && a.fanout !== 'pending') {
    const people = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('users'), t('announcements.whoRead'));
    people.addEventListener('click', () => openPeople(a).catch((err) => toast(errorText(err), { tone: 'error' })));
    actions.push(people);
  }
  const removable = a.audience.kind === 'everyone' && !a.requireAck && !a.readCount;
  if (a.canEdit && removable) {
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('staff.remove'));
    remove.addEventListener('click', async () => {
      if (!(await confirmBox(t('staff.removeConfirm', { name: pick(a.title) }), { danger: true }))) return;
      try {
        await api(`/staff/announcements/${enc(a.id)}/delete`, { method: 'POST', body: { version: a.version } });
        toast(t('staff.removed'));
        await loadList();
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      }
    });
    actions.push(remove);
  } else if (a.canEdit) {
    const withdraw = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('announcements.withdraw'));
    withdraw.addEventListener('click', async () => {
      if (!(await confirmBox(t('announcements.withdrawConfirm', { name: pick(a.title) }), { danger: true, title: t('announcements.withdraw'), confirmLabel: t('announcements.withdraw') }))) return;
      try {
        await api(`/staff/announcements/${enc(a.id)}/withdraw`, { method: 'POST', body: { version: a.version } });
        toast(t('announcements.withdrawn'));
        await loadList();
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      }
    });
    actions.push(withdraw);
  }
  return h('li', { class: 'row-card' },
    h('div', {},
      h('p', { class: 'row-card__title' }, pick(a.title), a.important ? h('span', { class: 'status-tag tag' }, ` ${t('home.important')}`) : null, ' ', statusTag(a)),
      h('p', { class: 'row-card__sub' }, [formatDate(a.publishedAt), a.editedAt ? t('announcements.updated', { when: formatDate(a.editedAt) }) : '', audienceText(a)].filter(Boolean).join(' · ')),
      a.status === 'published' ? h('p', { class: 'row-card__sub' }, statsText(a)) : null,
    ),
    h('div', { class: 'row-card__actions' }, ...actions),
  );
}

function pager(box, total, offset, size, go) {
  box.replaceChildren(pagerBar({ offset, size, total, go, keys: { prev: 'announcements.prev', next: 'announcements.next', of: 'announcements.pageOf' } }));
}

async function loadList() {
  const list = $('#news-list');
  const q = $('#news-q').value.trim();
  const status = $('#news-status').value;
  const mine = $('#news-mine').checked;
  try {
    const data = await api(`/staff/announcements?limit=${PAGE}&offset=${news.offset}${status ? `&status=${enc(status)}` : ''}${q ? `&q=${enc(q)}` : ''}${mine ? '&mine=1' : ''}`);
    list.replaceChildren(...(data.items.length ? data.items.map(row) : [emptyState(t('common.empty'))]));
    pager($('#news-pager'), data.total, news.offset, PAGE, (o) => { news.offset = o; loadList(); });
  } catch (err) {
    list.replaceChildren(errorState(loadList, err));
  }
}

function peopleQuery() {
  const state = $('#news-people-state').value;
  const q = $('#news-people-q').value.trim();
  return `${state ? `&state=${enc(state)}` : ''}${q ? `&q=${enc(q)}` : ''}`;
}

async function loadPeople() {
  const a = news.people;
  if (!a) return;
  const extra = peopleQuery();
  const data = await api(`/staff/announcements/${enc(a.id)}/people?limit=${PEOPLE_PAGE}&offset=${news.peopleOffset}${extra}`);
  $('#news-people-csv').setAttribute('href', `/api/staff/announcements/${enc(a.id)}/people.csv?x=1${extra}`);
  const cell = (label, text) => h('td', { 'data-label': label }, text);
  $('#news-people-rows').replaceChildren(...data.items.map((p) => h('tr', {},
    cell(t('announcements.col.name'), p.name || '–'),
    cell(t('announcements.col.number'), p.studentId || '–'),
    cell(t('announcements.col.unit'), pick(p.unitName) || p.unit || '–'),
    cell(t('announcements.col.read'), p.readAt ? formatDateTime(p.readAt) : t('announcements.people.unread')),
    cell(t('announcements.col.acked'), p.ackAt ? formatDateTime(p.ackAt) : (a.requireAck && p.recipient ? t('announcements.people.unacked') : '–')),
  )));
  if (!data.items.length) $('#news-people-rows').append(h('tr', {}, h('td', { colspan: 5 }, t('common.empty'))));
  pager($('#news-people-pager'), data.total, news.peopleOffset, PEOPLE_PAGE, (o) => { news.peopleOffset = o; loadPeople().catch((err) => toast(errorText(err), { tone: 'error' })); });
}

async function openPeople(a) {
  news.people = a;
  news.peopleOffset = 0;
  $('#news-people-filter').reset();
  $('#news-people-title').textContent = t('announcements.peopleTitle', { title: pick(a.title) });
  $('#news-people-stats').textContent = statsText(a);
  $('#news-people').hidden = false;
  await loadPeople();
  $('#news-people-title').focus();
}

async function openFromAddress() {
  const id = new URLSearchParams(location.search).get('announcement');
  if (!id) return;
  try {
    const data = await api(`/staff/announcements?limit=${PAGE}&mine=1`);
    const a = data.items.find((x) => x.id === id);
    if (a && a.canPeople) await openPeople(a);
  } catch {
    return;
  }
}

const SETTINGS = ['maxAudienceItems', 'ackReminderDays', 'defaultExpiryDays', 'postsPerDay'];

async function settingsBox() {
  let data;
  try {
    data = await api('/announcements/settings');
  } catch {
    return null;
  }
  const inputs = Object.fromEntries(SETTINGS.map((k) => [k, h('input', { class: 'field__input', id: `news-set-${k}`, type: 'number', step: '1', min: '1', inputmode: 'numeric', value: String(data.settings[k]) })]));
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const form = h('form', { class: 'an-fieldset', novalidate: true },
    h('div', { class: 'an-row' }, ...SETTINGS.map((k) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: `news-set-${k}` }, t(`announcements.setting.${k}`)), inputs[k]))),
    error,
    h('div', { class: 'an-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('announcements.saveSettings'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/announcements/settings', { method: 'POST', body: { ...Object.fromEntries(SETTINGS.map((k) => [k, Number(inputs[k].value)])), ...proof } }));
      toast(t('staff.saved'));
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    }
  });
  return h('details', { class: 'an-panel' }, h('summary', { class: 'an-subtitle' }, t('announcements.settingsTitle')), h('p', { class: 'an-hint' }, t('announcements.settingsNote')), form);
}

export async function setUpNews() {
  try {
    news.options = await api('/staff/announcements/audience-options');
  } catch {
    news.options = { roles: [], units: [], sections: [], curricula: [], years: [], everyone: false, max: 20 };
  }
  $('#news-form').addEventListener('submit', submit);
  $('#news-cancel').addEventListener('click', () => resetForm());
  $('#news-require-ack').addEventListener('change', (e) => {
    $('#news-ack-by-field').hidden = !e.target.checked;
    changed();
  });
  $('#news-filter').addEventListener('submit', (e) => {
    e.preventDefault();
    news.offset = 0;
    loadList();
  });
  $('#news-status').addEventListener('change', () => { news.offset = 0; loadList(); });
  $('#news-mine').addEventListener('change', () => { news.offset = 0; loadList(); });
  $('#news-people-filter').addEventListener('submit', (e) => {
    e.preventDefault();
    news.peopleOffset = 0;
    loadPeople().catch((err) => toast(errorText(err), { tone: 'error' }));
  });
  $('#news-people-state').addEventListener('change', () => { news.peopleOffset = 0; loadPeople().catch((err) => toast(errorText(err), { tone: 'error' })); });
  $('#news-people-close').addEventListener('click', () => {
    news.people = null;
    $('#news-people').hidden = true;
  });
  resetForm();
  if (news.options.everyone && document.documentElement.dataset.siteMode !== 'demo') {
    const box = await settingsBox();
    if (box) $('#panel-news').append(box);
  }
  await loadList();
  await openFromAddress();
}
