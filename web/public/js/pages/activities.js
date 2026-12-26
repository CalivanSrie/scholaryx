import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { tell } from '../core/page-message.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { emptyState, nothingHere } from '../components/states.js';
import { enc, newKey, acError, dayText, sessionText, categoryName, statusBadge, pager } from './activities-common.js';
import { showCode } from './activities-code.js';
import { showHours, showClaims } from './activities-hours.js';

const PAGE = 20;
const state = { categories: [], today: '', openId: '', mineOffset: 0, resultsOffset: 0 };

const say = (text, how) => tell($('#ac-message'), text, how);

const fail = (err) => say(acError(err), { bad: true });

function signUpLine(mine) {
  if (!mine) return '';
  if (mine.status === 'waitlisted') return t('activities.waitRank', { n: mine.rank || 1 });
  if (mine.status === 'signed_up') return t('activities.signedUp');
  return '';
}

function card(a, open) {
  const sessions = a.sessions.map((s) => h('p', { class: 'ac-card__when' }, icon('calendar'), sessionText(s)));
  const seats = a.capacity ? t('activities.seats', { taken: a.taken, capacity: a.capacity }) : t('activities.noLimit');
  const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.details'));
  b.addEventListener('click', () => open(a.id));
  return h('li', { class: 'ac-card' },
    h('div', { class: 'ac-card__head' }, h('h3', { class: 'ac-card__name' }, pick(a.name) || a.ref), a.mine ? statusBadge(a.mine.status, signUpLine(a.mine)) : null),
    h('p', { class: 'ac-hint' }, [a.ref, categoryName(state.categories, a.category), seats].filter(Boolean).join(' · ')),
    ...sessions.slice(0, 3),
    sessions.length > 3 ? h('p', { class: 'ac-hint' }, t('activities.moreSessions', { n: sessions.length - 3 })) : null,
    h('div', { class: 'ac-actions' }, b));
}

async function search(offset = 0) {
  state.resultsOffset = offset;
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if ($('#ac-category').value) qs.set('category', $('#ac-category').value);
  if ($('#ac-from').value) qs.set('from', $('#ac-from').value);
  const q = $('#ac-q').value.trim();
  if (q) qs.set('q', q);
  const data = await api(`/activities?${qs}`);
  state.categories = data.categories;
  state.today = data.today;
  const select = $('#ac-category');
  if (select.options.length <= 1 && !select.dataset.filled) {
    select.dataset.filled = '1';
    select.replaceChildren(h('option', { value: '' }, t('activities.categoryAll')), ...data.categories.filter((c) => c.active).map((c) => h('option', { value: c.key }, pick(c.name) || c.key)));
  }
  const list = $('#ac-results');
  list.replaceChildren(...data.items.map((a) => card(a, (id) => openDetail(id).catch(fail))));
  if (!data.items.length) list.append(emptyState(t('activities.none')));
  $('#ac-results-pager').replaceChildren(pager('ac', offset, PAGE, data.total, (o) => search(o).catch(fail)));
}

async function reloadAll() {
  await Promise.all([search(state.resultsOffset), mine(state.mineOffset)]);
  if (state.openId) await openDetail(state.openId, { focus: false }).catch(() => {});
}

async function openDetail(id, { focus = true } = {}) {
  const data = await api(`/activities/${enc(id)}`);
  state.openId = id;
  state.categories = data.categories;
  state.today = data.today;
  const a = data.activity;
  const title = $('#ac-detail-title');
  title.textContent = pick(a.name) || a.ref;
  const facts = [
    [t('activities.ref'), a.ref],
    [t('activities.category'), categoryName(data.categories, a.category)],
    [t('activities.sessions'), a.sessions.map(sessionText).join('\n')],
    [t('activities.place'), a.place || '-'],
    [t('activities.audience'), t(`activities.audience.${a.audience}`)],
    [t('activities.places'), a.capacity ? t('activities.seats', { taken: a.taken, capacity: a.capacity }) : t('activities.noLimit')],
    [t('activities.signUpWindow'), a.signUpFrom && a.signUpTo ? `${dayText(a.signUpFrom)} – ${dayText(a.signUpTo)}` : '-'],
    [t('activities.mode'), t(`activities.signUp.${a.signUp}`)],
  ];
  if (pick(a.description)) facts.push([t('activities.description'), pick(a.description)]);
  const dl = $('#ac-detail-facts');
  dl.replaceChildren(...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  if (a.link) dl.append(h('dt', {}, t('activities.link')), h('dd', {}, h('a', { href: a.link, rel: 'noopener noreferrer', target: '_blank' }, a.link)));
  const mineBox = $('#ac-detail-mine');
  const mineLine = signUpLine(data.mine.signUp);
  mineBox.textContent = mineLine;
  mineBox.hidden = !mineLine;
  const actions = $('#ac-detail-actions');
  const row = data.mine.signUp;
  const active = row && row.status !== 'cancelled';
  const started = Date.now() >= Date.parse(a.firstStartsAt);
  if (!active && a.status === 'open' && !started) {
    const b = h('button', { type: 'button', class: 'btn btn--primary' }, a.capacity && a.taken >= a.capacity && a.waitlist ? t('activities.joinWaitlist') : t('activities.signUpButton'));
    const key = newKey();
    b.addEventListener('click', async () => {
      b.setAttribute('aria-busy', 'true');
      try {
        await api(`/activities/${enc(id)}/sign-up`, { method: 'POST', body: { idemKey: key } });
        toast(t('activities.signedUpDone'));
        await reloadAll();
      } catch (err) {
        say(acError(err));
      } finally {
        b.removeAttribute('aria-busy');
      }
    });
    actions.replaceChildren(b);
  } else if (active && !started) {
    const b = h('button', { type: 'button', class: 'btn btn--outline' }, t('activities.cancelSignUp'));
    b.addEventListener('click', async () => {
      if (!(await confirmBox(t('activities.cancelAsk'), { confirmLabel: t('activities.cancelSignUp') }))) return;
      b.setAttribute('aria-busy', 'true');
      try {
        await api(`/activities/${enc(id)}/cancel`, { method: 'POST', body: { version: row.version } });
        toast(t('activities.cancelledDone'));
        await reloadAll();
      } catch (err) {
        say(acError(err));
      } finally {
        b.removeAttribute('aria-busy');
      }
    });
    actions.replaceChildren(b);
  } else {
    actions.replaceChildren();
  }
  $('#ac-detail').hidden = false;
  if (focus) title.focus({ preventScroll: false });
}

async function mine(offset = 0) {
  state.mineOffset = offset;
  const when = $('#ac-mine-when').value;
  const data = await api(`/activities/me?when=${enc(when)}&limit=${PAGE}&offset=${offset}`);
  state.categories = data.categories;
  state.today = data.today;
  const list = $('#ac-mine-list');
  list.replaceChildren(...data.items.map(({ activity: a, signUp, minutes }) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.details'));
    b.addEventListener('click', () => openDetail(a.id).catch(fail));
    return h('li', { class: 'ac-card' },
      h('div', { class: 'ac-card__head' }, h('h3', { class: 'ac-card__name' }, pick(a.name) || a.ref), statusBadge(signUp.status, signUpLine(signUp))),
      h('p', { class: 'ac-hint' }, [a.ref, categoryName(data.categories, a.category)].join(' · ')),
      ...a.sessions.slice(0, 3).map((s) => h('p', { class: 'ac-card__when' }, icon('calendar'), sessionText(s))),
      minutes ? h('p', { class: 'ac-hint' }, t('activities.countedTime', { time: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` })) : null,
      h('div', { class: 'ac-actions' }, b));
  }));
  if (!data.items.length) list.append(emptyState(t('activities.mineNone')));
  $('#ac-mine-pager').replaceChildren(pager('ac', offset, PAGE, data.total, (o) => mine(o).catch(fail)));
}

start(async () => {
  const { me } = await boot({ page: 'activities', titleKey: 'activities.pageTitle' });
  const a = (me && me.activities) || {};
  const browse = Boolean(a.join || a.hours);
  if (!browse && !a.claims) {
    $('.ac-page').replaceChildren(nothingHere());
    return;
  }
  $('#ac-finder').hidden = !browse;
  $('#ac-mine').hidden = !browse;
  $('#ac-code').hidden = !browse;
  $('#ac-hours').hidden = !a.hours;
  $('#ac-claims').hidden = !a.claims;
  if (browse) {
    $('#ac-search').addEventListener('submit', (event) => {
      event.preventDefault();
      search(0).catch(fail);
    });
    $('#ac-mine-when').addEventListener('change', () => mine(0).catch(fail));
    await Promise.all([search(0), mine(0)]).catch(fail);
    showCode({ say });
    const wanted = new URLSearchParams(location.search).get('id');
    if (wanted) await openDetail(wanted).catch(fail);
  }
  if (a.hours) showHours({ say, categories: () => state.categories });
  if (a.claims) showClaims({ say, categories: () => state.categories, today: () => state.today });
});
