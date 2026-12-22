import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { pager as pagerBar } from '../components/pager.js';

const PAGE = 20;
const enc = encodeURIComponent;
const state = { offset: 0, open: null };

function say(text) {
  const box = $('#an-message');
  box.textContent = text || '';
  box.hidden = !text;
}

function stateText(a) {
  if (a.requireAck && !a.ackAt) return t('announcements.state.needsAck');
  if (a.requireAck && a.ackAt) return t('announcements.state.acked', { when: formatDateTime(a.ackAt) });
  return a.readAt ? t('announcements.state.read') : t('announcements.state.unread');
}

function metaText(a) {
  return [
    t('announcements.published', { when: formatDate(a.publishedAt) }),
    a.editedAt ? t('announcements.updated', { when: formatDate(a.editedAt) }) : '',
    a.important ? t('home.important') : '',
    a.requireAck && a.ackBy ? t('announcements.ackByLine', { date: formatDate(a.ackBy) }) : '',
  ].filter(Boolean).join(' · ');
}

function pager(total) {
  $('#an-pager').replaceChildren(pagerBar({ offset: state.offset, size: PAGE, total, keys: { prev: 'announcements.prev', next: 'announcements.next', of: 'announcements.pageOf' },
    go: (to) => { state.offset = to; return list().catch((err) => say(errorText(err))); } }));
}

async function list() {
  const data = await api(`/announcements?limit=${PAGE}&offset=${state.offset}`);
  const box = $('#an-list');
  box.replaceChildren(...data.items.map((a) => {
    const unread = !a.readAt;
    const open = h('button', { type: 'button', class: `an-item${unread ? ' an-item--unread' : ''}` },
      h('span', { class: 'an-item__title' }, icon(a.requireAck && !a.ackAt ? 'alert' : 'megaphone'), pick(a.title)),
      h('span', { class: 'an-hint' }, [metaText(a), stateText(a)].filter(Boolean).join(' · ')));
    open.addEventListener('click', () => show(a.id).catch((err) => say(errorText(err))));
    return h('li', {}, open);
  }));
  if (!data.items.length) box.append(h('li', { class: 'an-hint' }, t('announcements.none')));
  pager(data.total);
}

function bodyOf(text) {
  const value = pick(text) || '';
  return value.split(/\n{2,}/).filter((p) => p.trim()).map((p) => h('p', {}, p));
}

async function show(id) {
  say('');
  const { announcement: a } = await api(`/announcements/${enc(id)}`);
  state.open = a;
  $('#an-detail-title').textContent = pick(a.title);
  $('#an-detail-meta').textContent = metaText(a);
  $('#an-detail-body').replaceChildren(...bodyOf(a.body));
  const ack = $('#an-ack');
  ack.hidden = !a.requireAck;
  $('#an-ack-text').textContent = a.ackAt ? t('announcements.state.acked', { when: formatDateTime(a.ackAt) }) : t('announcements.ackPrompt');
  $('#an-ack-button').hidden = Boolean(a.ackAt);
  $('#an-detail').hidden = false;
  $('#an-detail-title').setAttribute('tabindex', '-1');
  $('#an-detail-title').focus();
  const url = new URL(location.href);
  url.searchParams.set('id', a.id);
  history.replaceState(null, '', url);
  if (!a.readAt) {
    await api(`/announcements/${enc(a.id)}/read`, { method: 'POST', body: {} }).catch(() => null);
    list().catch(() => {});
  }
}

async function acknowledge() {
  const a = state.open;
  if (!a) return;
  const button = $('#an-ack-button');
  button.setAttribute('aria-busy', 'true');
  try {
    const out = await api(`/announcements/${enc(a.id)}/ack`, { method: 'POST', body: {} });
    a.ackAt = out.ackAt;
    $('#an-ack-text').textContent = t('announcements.state.acked', { when: formatDateTime(out.ackAt) });
    button.hidden = true;
    toast(t('announcements.acked'));
    await list();
  } catch (err) {
    say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function close() {
  state.open = null;
  $('#an-detail').hidden = true;
  const url = new URL(location.href);
  url.searchParams.delete('id');
  history.replaceState(null, '', url);
}

start(async () => {
  await boot({ page: 'announcements', titleKey: 'announcements.pageTitle' });
  $('#an-back').addEventListener('click', close);
  $('#an-ack-button').addEventListener('click', () => acknowledge());
  await list().catch((err) => say(errorText(err)));
  const id = new URLSearchParams(location.search).get('id');
  if (id) await show(id).catch((err) => say(errorText(err)));
});
