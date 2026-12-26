import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon, redraw } from '../core/dom.js';
import { tell } from '../core/page-message.js';
import { showRefusal } from '../core/field-errors.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { emptyState } from '../components/states.js';
import { enc, bkError, whenText, statusBadge, resourceName, weekGrid, addDays, weekday, minutes, clock, dayText } from './bookings-calendar.js';
import { pager as pagerBar } from '../components/pager.js';

const PAGE = 20;
const state = { resource: null, data: null, from: '', picked: null, draft: {}, results: 0, mine: 0 };

const week = h('span', { class: 'bk-week', 'aria-live': 'polite' });
const say = (text) => tell($('#bk-message'), text, { bad: true });

function field(label, input, hint = '') {
  const id = `bk-f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'bk-hint' }, hint) : null);
}

function pager(box, total, offset, go) {
  box.replaceChildren(pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'bookings.prev', next: 'bookings.next', of: 'bookings.pageOf' } }));
}

async function search(offset = 0) {
  const kind = $('#bk-kind').value;
  const q = $('#bk-q').value.trim();
  const data = await api(`/bookings/resources?limit=${PAGE}&offset=${offset}${kind ? `&kind=${enc(kind)}` : ''}${q ? `&q=${enc(q)}` : ''}`);
  const list = $('#bk-results');
  list.replaceChildren(...data.items.map((r) => {
    const place = [r.building, r.room].filter(Boolean).join(' ');
    const b = h('button', { type: 'button', class: 'bk-result' },
      h('span', { class: 'bk-result__name' }, icon(r.kind === 'room' ? 'building' : 'grid'), resourceName(r)),
      h('span', { class: 'bk-hint' }, [t(`bookings.kind.${r.kind}`), place, r.capacity ? t('bookings.seats', { n: r.capacity }) : '', r.requiresApproval ? t('bookings.needsApproval') : t('bookings.instant')].filter(Boolean).join(' · ')));
    b.addEventListener('click', () => choose(r.id).catch((err) => say(bkError(err))));
    return h('li', {}, b);
  }));
  if (!data.items.length) list.append(emptyState(t('bookings.noResources')));
  pager($('#bk-results-pager'), data.total, offset, (o) => search(o).catch((err) => say(bkError(err))));
}

function mondayOf(date) {
  return addDays(date, 1 - weekday(date));
}

function firstOpenDay(resource, today) {
  const days = (resource.rules && resource.rules.days) || [];
  if (resource.kind !== 'room' || !days.length) return today;
  for (let n = 0; n < 7; n += 1) if (days.includes(weekday(addDays(today, n)))) return addDays(today, n);
  return today;
}

async function choose(id) {
  state.picked = null;
  state.from = '';
  const first = await api(`/bookings/resources/${enc(id)}/availability`);
  state.from = mondayOf(firstOpenDay(first.resource, first.today));
  state.today = first.today;
  state.resource = first.resource;
  state.draft = {};
  await loadWeek();
  $('#bk-pick').hidden = false;
  $('#bk-pick-title').focus({ preventScroll: false });
}

async function loadWeek() {
  const r = state.resource;
  state.data = await api(`/bookings/resources/${enc(r.id)}/availability?from=${state.from}&to=${addDays(state.from, 6)}`);
  renderPick();
}

function renderPick() {
  const r = state.data.resource;
  const title = $('#bk-pick-title');
  title.tabIndex = -1;
  title.textContent = resourceName(r);
  const rules = r.rules || {};
  const facts = [
    [t('bookings.kind'), t(`bookings.kind.${r.kind}`)],
    [t('bookings.place'), [r.building, r.room].filter(Boolean).join(' ') || '-'],
    ...(r.capacity ? [[t('bookings.capacity'), String(r.capacity)]] : []),
    [t('bookings.approval'), r.requiresApproval ? t('bookings.needsApproval') : t('bookings.instant')],
    r.kind === 'room' ? [t('bookings.hours'), `${rules.opensAt}–${rules.closesAt} · ${t('bookings.lengthRange', { min: rules.minMinutes, max: rules.maxMinutes })}`]
      : [t('bookings.loanDays'), t('bookings.upToDays', { n: rules.maxDays })],
    [t('bookings.bookAhead'), t('bookings.upToDays', { n: rules.leadDays })],
    ...(pick(r.description) ? [[t('bookings.description'), pick(r.description)]] : []),
  ];
  $('#bk-pick-facts').replaceChildren(...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  const nav = $('#bk-week-nav');
  const prev = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': 'prev', disabled: state.from <= mondayOf(state.today) }, icon('chevron-left'), t('bookings.prevWeek'));
  const next = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': 'next' }, t('bookings.nextWeek'), icon('chevron-right'));
  prev.addEventListener('click', () => { state.from = addDays(state.from, -7); loadWeek().catch((err) => say(bkError(err))); });
  next.addEventListener('click', () => { state.from = addDays(state.from, 7); loadWeek().catch((err) => say(bkError(err))); });
  week.textContent = `${dayText(state.from)} – ${dayText(addDays(state.from, 6))}`;
  if (week.parentNode === nav) redraw(nav, () => { nav.firstElementChild.replaceWith(prev); nav.lastElementChild.replaceWith(next); }, '[data-focus="next"]');
  else nav.replaceChildren(prev, week, next);
  $('#bk-grid').replaceChildren(weekGrid({ data: state.data, from: state.from, picked: state.picked, onPick }));
  renderForm();
}

function onPick(date, time) {
  const r = state.data.resource;
  const p = state.picked;
  if (r.kind === 'room') {
    const rules = r.rules || {};
    const least = Math.max(1, Math.ceil((rules.minMinutes || 15) / 15)) * 15;
    if (p && p.first && p.date === date && minutes(time) >= minutes(p.start)) state.picked = { date, start: p.start, end: clock(Math.max(minutes(time) + 15, minutes(p.start) + least)) };
    else {
      const from = Math.min(minutes(time), minutes(rules.closesAt || '18:00') - least);
      state.picked = { date, start: clock(from), end: clock(from + least), first: true };
    }
    for (const k of ['date', 'start', 'end']) delete state.draft[k];
  } else if (p && p.fromDate === p.toDate && date >= p.fromDate) state.picked = { fromDate: p.fromDate, toDate: date };
  else state.picked = { fromDate: date, toDate: date };
  renderPick();
  const focus = document.querySelector('.bk-cell__button[aria-pressed="true"]');
  if (focus) focus.focus();
}

function renderForm() {
  const r = state.data.resource;
  const p = state.picked || {};
  const form = $('#bk-form');
  const inputs = r.kind === 'room'
    ? { date: h('input', { type: 'date', value: p.date || '', min: state.today, required: true }), start: h('input', { type: 'time', step: '900', value: p.start || '', required: true }),
      end: h('input', { type: 'time', step: '900', value: p.end || '', required: true }), attendees: h('input', { type: 'number', min: '1', max: String(r.capacity || 2000), step: '1', inputmode: 'numeric' }) }
    : { fromDate: h('input', { type: 'date', value: p.fromDate || '', min: state.today, required: true }), toDate: h('input', { type: 'date', value: p.toDate || '', min: state.today, required: true }) };
  const purpose = h('textarea', { maxlength: '300', rows: '3', required: true });
  const count = h('span', { class: 'bk-hint', 'aria-live': 'polite' }, '0/300');
  const counted = () => { count.textContent = `${Array.from(purpose.value).length}/300`; };
  purpose.addEventListener('input', counted);
  for (const [k, el] of Object.entries({ ...inputs, purpose })) {
    if (state.draft[k] !== undefined) el.value = state.draft[k];
    el.addEventListener('input', () => { state.draft[k] = el.value; });
  }
  counted();
  const error = h('p', { class: 'bk-warn', role: 'alert', hidden: true });
  form.replaceChildren(
    h('h3', { class: 'bk-subtitle' }, t('bookings.formTitle')),
    h('p', { class: 'bk-hint' }, t(r.kind === 'room' ? 'bookings.pickHintRoom' : 'bookings.pickHintDays')),
    h('div', { class: 'bk-grid-fields' }, ...(r.kind === 'room'
      ? [field(t('bookings.date'), inputs.date), field(t('bookings.start'), inputs.start), field(t('bookings.end'), inputs.end), field(t('bookings.attendees'), inputs.attendees)]
      : [field(t('bookings.fromDate'), inputs.fromDate), field(t('bookings.toDate'), inputs.toDate)])),
    field(t('bookings.purpose'), purpose, t('bookings.purposeHint')), count,
    error,
    h('div', { class: 'bk-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t(r.requiresApproval ? 'bookings.sendRequest' : 'bookings.bookNow'))),
  );
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { resourceId: r.id, purpose: purpose.value };
    for (const [k, el] of Object.entries(inputs)) if (el.value !== '') body[k] = k === 'attendees' ? Number(el.value) : el.value;
    const button = form.querySelector('button[type="submit"]');
    button.setAttribute('aria-busy', 'true');
    try {
      const out = await api('/bookings', { method: 'POST', body });
      toast(t(out.booking.status === 'pending' ? 'bookings.sentForApproval' : 'bookings.booked'), { tone: 'success' });
      state.picked = null;
      state.draft = {};
      await loadWeek();
      await mine();
      goToBooking(out.booking.id);
    } catch (err) {
      const rules = r.rules || {};
      const short = err.data && err.data.fields && err.data.fields.end === 'too_short';
      const length = short ? t('bookings.error.too_short', { min: rules.minMinutes }) : err.code === 'too_long' ? t('bookings.error.too_long_max', { max: rules.maxMinutes }) : '';
      if (length) err.at = 'end';
      showRefusal({ inputs: { ...inputs, purpose }, err, box: error, text: length ? () => length : bkError });
    } finally {
      button.removeAttribute('aria-busy');
    }
  };
}

function bookingCard(b, { highlight = false } = {}) {
  const parts = [
    h('div', { class: 'bk-card__head' }, h('strong', { class: 'bk-card__name' }, resourceName(b.resource)), statusBadge(b)),
    h('p', { class: 'bk-card__when' }, icon('calendar'), whenText(b)),
    h('p', { class: 'bk-card__text' }, b.purpose),
  ];
  if (b.note) parts.push(h('p', { class: 'bk-note' }, `${t('bookings.noteFromOffice')}: ${b.note}`));
  if (['pending', 'approved'].includes(b.status) && Date.now() < Date.parse(b.cancelUntil || b.startsAt)) {
    const cancel = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('bookings.cancel'));
    cancel.addEventListener('click', async () => {
      if (!(await confirmBox(t('bookings.cancelConfirm'), { confirmLabel: t('bookings.cancel'), cancelLabel: t('bookings.keep'), danger: true }))) return;
      cancel.setAttribute('aria-busy', 'true');
      try {
        await api(`/bookings/${enc(b.id)}/cancel`, { method: 'POST', body: { version: b.version } });
        toast(t('bookings.cancelled'), { tone: 'success' });
        await mine();
        if (state.resource) await loadWeek();
        goToBooking(b.id);
      } catch (err) {
        say(bkError(err));
      } finally {
        cancel.removeAttribute('aria-busy');
      }
    });
    parts.push(h('div', { class: 'bk-actions' }, cancel));
  }
  return h('li', { class: `bk-card${highlight ? ' bk-card--focus' : ''}`, id: highlight ? 'bk-focus' : null, tabindex: '-1', 'data-booking': b.id }, ...parts);
}

function goToBooking(id) {
  const card = [...$('#bk-mine-list').children].find((x) => x.dataset.booking === id) || $('#bk-mine-status');
  card.focus();
}

async function mine(offset = 0) {
  const status = $('#bk-mine-status').value;
  const data = await api(`/bookings/me?status=${enc(status)}&limit=${PAGE}&offset=${offset}`);
  const list = $('#bk-mine-list');
  list.replaceChildren(...data.items.map((b) => bookingCard(b)));
  if (!data.items.length) list.append(emptyState(t('bookings.noBookings')));
  pager($('#bk-mine-pager'), data.total, offset, (o) => mine(o).catch((err) => say(bkError(err))));
}

start(async () => {
  const { me } = await boot({ page: 'bookings', titleKey: 'bookings.pageTitle' });
  if (!me || !me.bookings || !me.bookings.book) $('#bk-finder').hidden = true;
  $('#bk-search').addEventListener('submit', (event) => {
    event.preventDefault();
    search().catch((err) => say(bkError(err)));
  });
  $('#bk-mine-status').addEventListener('change', () => mine().catch((err) => say(bkError(err))));
  const id = new URLSearchParams(location.search).get('id');
  if (id) {
    try {
      const { booking } = await api(`/bookings/me/${enc(id)}`);
      $('#bk-mine-one').replaceChildren(h('ul', { class: 'bk-list' }, bookingCard(booking, { highlight: true })));
      $('#bk-focus').focus();
    } catch (err) {
      say(bkError(err));
    }
  }
  if (!$('#bk-finder').hidden) await search();
  await mine();
});
