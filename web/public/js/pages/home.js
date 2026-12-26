// HME — home screen
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, firstName } from '../core/format.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import { renderAvatar } from '../components/avatar.js';
import { featureOn, hideUnless } from '../core/features.js';
import { clampText } from '../components/reveal.js';
import { showFaculty } from '../core/faculty.js';

start(async () => {
  const { me } = await boot({ page: 'home', titleKey: 'home.pageTitle' });
  // "Ask a teacher to sign" only when there is a teacher to ask (an advisor, or a class this term).
  hideUnless('requests', $('#stat-requests'), $('#go-request'), $('#go-files'));
  hideUnless('announcements', $('#stat-news'), $('#announcements'));
  const own = (part) => Boolean(me && me[part] && me[part].own);
  const more = [
    ['#go-sign', Boolean(me && me.canAskTeacher) && featureOn('signatures') && featureOn('requests')],
    ['#go-grades', own('grades') && featureOn('grades')],
    ['#go-assignments', own('assignments') && featureOn('assignments')],
    ['#go-fees', own('fees') && featureOn('fees')],
    ['#go-status', featureOn('requests')],
  ].filter(([, on]) => on).slice(0, featureOn('requests') ? 2 : 4);
  more.forEach(([id]) => { $(id).hidden = false; });
  $('#shortcuts').hidden = !featureOn('requests') && !more.length;
  $('.home__summary').hidden = $('#stat-requests').hidden && $('#stat-news').hidden;

  const list = $('#ann-list');
  list.replaceChildren(...skeletons(2));
  if (own('integrity') && featureOn('integrity')) showStatementAsked();
  await load();

  async function showStatementAsked() {
    const mine = await api('/integrity/me').catch(() => ({ items: [] }));
    const due = mine.items.filter((k) => k.canState).map((k) => k.statementDue).sort()[0];
    if (!due) return;
    $('.home__summary').after(h('a', { class: 'home__ask', href: '/integrity' }, icon('alert'), h('span', {}, t('home.statementAsked', { date: formatDate(due) })), icon('chevron-right')));
  }

  async function load() {
    let data;
    try {
      data = await api('/home');
    } catch (err) {
      list.replaceChildren(errorState(load, err));
      // Not known yet: a dash rather than the page's placeholder "0 pending".
      $('#pending-count').textContent = '–';
      return;
    }
    renderGreeting(data.user);
    if (data.counts) renderSummary(data.counts, data);
    else renderNews(data);
    renderAnnouncements(data.announcements);
  }

  function renderGreeting(user) {
    renderAvatar($('#avatar'), user);
    $('#hello').textContent = t('home.hello', { name: firstName(user.name) });
    showFaculty($('#hello-sub'), user, t(`role.${user.role}`));
  }

  function renderSummary(counts, data) {
    const total = counts.pending + counts.approved + counts.attention;
    const share = total ? Math.round((counts.pending / total) * 100) : 0;
    const gauge = $('#gauge');
    gauge.classList.toggle('gauge--empty', counts.pending === 0);
    gauge.style.setProperty('--gauge', String(share));
    $('#pending-count').textContent = String(counts.pending);
    if (counts.attention && featureOn('requests')) $('.home__summary').after(h('a', { class: 'home__ask', href: '/status?filter=attention' }, icon('alert'), h('span', {}, t('home.needsFix', { count: counts.attention })), icon('chevron-right')));

    renderNews(data);
  }

  function renderNews(data) {
    const fresh = data.unread === undefined ? data.announcements.filter((a) => Date.now() - new Date(a.publishedAt).getTime() < 7 * 864e5).length : data.unread;
    $('#ann-count').textContent = t('home.announcementsSub', { count: fresh });
    $('#ann-dot').hidden = fresh === 0;
  }

  function renderAnnouncements(items) {
    if (!items.length) {
      list.replaceChildren(emptyState(t('common.empty')));
      return;
    }
    list.replaceChildren(
      ...items.map((a) =>
        h('li', { class: `ann ${a.important ? 'ann--important' : ''}` },
          h('div', { class: 'ann__head' },
            h('p', { class: 'ann__title' }, pick(a.title)),
            a.important ? h('span', { class: 'status-tag tag' }, t('home.important')) : null,
            h('time', { class: 'ann__date', datetime: a.publishedAt }, formatDate(a.publishedAt)),
          ),
          a.body ? clampText(pick(a.body), { lines: 2, className: 'ann__body' }) : null,
        ),
      ),
    );
  }
});
