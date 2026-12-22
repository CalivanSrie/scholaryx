// HME — home screen
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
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
  $('#go-sign').hidden = !(me && me.canAskTeacher) || !featureOn('signatures');
  hideUnless('requests', $('#stat-requests'), $('#go-request'), $('#go-files'), $('#go-status'), $('#go-sign'));
  hideUnless('announcements', $('#stat-news'), $('#announcements'));
  $('#shortcuts').hidden = !featureOn('requests');
  $('.home__summary').hidden = $('#stat-requests').hidden && $('#stat-news').hidden;

  const list = $('#ann-list');
  list.replaceChildren(...skeletons(2));
  await load();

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
    if (data.counts) renderSummary(data.counts, data.announcements);
    else renderNews(data.announcements);
    renderAnnouncements(data.announcements);
  }

  function renderGreeting(user) {
    renderAvatar($('#avatar'), user);
    $('#hello').textContent = t('home.hello', { name: firstName(user.name) });
    showFaculty($('#hello-sub'), user, t(`role.${user.role}`));
  }

  function renderSummary(counts, announcements) {
    const total = counts.pending + counts.approved + counts.attention;
    const share = total ? Math.round((counts.pending / total) * 100) : 0;
    const gauge = $('#gauge');
    gauge.classList.toggle('gauge--empty', counts.pending === 0);
    gauge.style.setProperty('--gauge', String(share));
    $('#pending-count').textContent = String(counts.pending);

    renderNews(announcements);
  }

  function renderNews(announcements) {
    const fresh = announcements.filter((a) => Date.now() - new Date(a.publishedAt).getTime() < 7 * 864e5).length;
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
