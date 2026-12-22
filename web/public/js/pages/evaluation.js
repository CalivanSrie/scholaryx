import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { formView } from './evaluation-form.js';
import { teachingView, btn, when, evalError } from './evaluation-results.js';

const P = 'evl';
const LOCK = '-LOCK-';

async function list(box, termId = '') {
  const data = await api(`/evaluation/me${termId ? `?termId=${encodeURIComponent(termId)}` : ''}`);
  const term = h('select', {}, ...data.terms.map((x) => h('option', { value: x.id, selected: x.id === data.termId }, pick(x.name) || x.id)));
  term.addEventListener('change', () => list(box, term.value).catch((err) => say(P, evalError(err))));
  const reload = () => list(box, data.termId);
  const rows = data.items.map((i) => [
    `${i.courseCode} ${pick(i.courseName) || ''} · ${t('evaluation.sectionShort', { n: i.section })}`.trim(),
    i.teachers.join(', ') || '-',
    `${when(i.opensAt)} – ${when(i.closesAt)}`,
    h('span', { class: `evl-state evl-state--${i.state}` }, t(`evaluation.state.${i.state}`)),
    i.done ? t('evaluation.done') : i.gradeLocked ? h('span', {}, h('span', { class: 'evl-lock' }, LOCK), ' ', t('evaluation.gradeHidden')) : t('evaluation.notDone'),
    !i.done && (i.state === 'open' || i.state === 'late') ? btn(P, t('evaluation.evaluate'), () => formView(box, i, reload)) : '-',
  ]);
  box.replaceChildren(
    data.terms.length ? h('div', { class: 'evl-bar' }, field(t('evaluation.term'), term)) : '',
    h('p', { class: 'evl-note' }, t('evaluation.anonymousNotice')),
    rows.length ? table(P, [t('evaluation.col.course'), t('evaluation.col.teachers'), t('evaluation.col.window'), t('evaluation.col.state'), t('evaluation.col.done'), ''], rows)
      : h('p', { class: 'evl-message' }, t('evaluation.noneMine')),
  );
}

start(async () => {
  const { me } = await boot({ page: 'evaluation', titleKey: 'evaluation.pageTitle' });
  const e = (me && me.evaluation) || {};
  const params = new URLSearchParams(location.search);
  const show = setUpTabs(P, 'evaluation', [e.own ? 'mine' : '', e.teaching ? 'results' : ''], {
    mine: (box) => list(box),
    results: (box) => teachingView(box, P, { roundId: params.get('round') || '', sectionId: params.get('section') || '' }),
  });
  await show();
  window.addEventListener('hashchange', show);
});
