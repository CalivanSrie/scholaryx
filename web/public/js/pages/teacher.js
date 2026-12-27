// The teacher's own start page (/teacher): requests waiting for their signature, what they teach this term,
// and the latest announcements. Signing itself happens on /sign; the server checks every call.
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, firstName } from '../core/format.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import { renderAvatar } from '../components/avatar.js';
import { renderTimetable } from '../components/timetable-panel.js';
import { featureOn, hideUnless } from '../core/features.js';
import { clampText } from '../components/reveal.js';
import { showFaculty } from '../core/faculty.js';

start(async () => {
  const { me } = await boot({ page: 'teacher', titleKey: 'teacher.pageTitle' });
  // The teaching timetable (tile, menu item and section) only when there is one this term.
  $('#go-teaching').hidden = !(me && me.teaches);
  const grading = Boolean(me && me.grades && me.grades.teaching) && featureOn('grades');
  const advising = Boolean(me && me.advisors && me.advisors.advising) && featureOn('advisors');
  $('#go-grade-entry').hidden = !grading;
  $('#go-advisees').hidden = !advising;
  if (grading) $('#go-sign-docs').hidden = true;
  if (advising) $('#go-teaching').hidden = true;
  const list = $('#tc-waiting');
  const news = $('#ann-list');
  list.replaceChildren(...skeletons(2));
  news.replaceChildren(...skeletons(2));

  hideUnless('announcements', $('#announcements'));
  const timetable = $('#tc-timetable');
  if (featureOn('timetable')) {
    renderTimetable(timetable, { calendar: Boolean(me && me.calendarFeeds && me.calendarFeeds.use) }).then(() => {
      $('#teaching').hidden = timetable.hidden;
    });
  }

  await load();

  async function load() {
    let home;
    let waiting;
    try {
      [home, waiting] = await Promise.all([api('/home'), api('/teacher/requests?state=waiting')]);
    } catch (err) {
      list.replaceChildren(errorState(load, err));
      return;
    }
    renderAvatar($('#avatar'), home.user);
    $('#hello').textContent = t('teacher.hello', { name: firstName(home.user.name) });
    showFaculty($('#hello-sub'), home.user, t('role.teacher'));
    const { counts } = waiting;
    $('#waiting-count').textContent = String(counts.waiting);
    $('#done-count').textContent = String(counts.done);

    list.replaceChildren(...(waiting.requests.length
      ? waiting.requests.slice(0, 5).map((r) => h('li', {},
        h('a', { class: 'tc-item', href: '/sign' },
          h('span', { class: 'tc-item__icon' }, icon('docs')),
          h('span', { class: 'tc-item__text' },
            h('strong', {}, (r.item && pick(r.item.title)) || r.reference),
            h('small', {}, `${(r.student && r.student.name) || ''} · ${r.reference} · ${formatDate(r.updatedAt || r.createdAt)}`)),
          icon('chevron-right'))))
      : [emptyState(t('sign.noneWaiting'))]));

    news.replaceChildren(...(home.announcements.length
      ? home.announcements.map((a) => h('li', { class: `ann ${a.important ? 'ann--important' : ''}` },
        h('div', { class: 'ann__head' },
          h('p', { class: 'ann__title' }, pick(a.title)),
          a.important ? h('span', { class: 'status-tag tag' }, t('home.important')) : null,
          h('time', { class: 'ann__date', datetime: a.publishedAt }, formatDate(a.publishedAt))),
        a.body ? clampText(pick(a.body), { lines: 2, className: 'ann__body' }) : null))
      : [emptyState(t('common.empty'))]));
  }
});
