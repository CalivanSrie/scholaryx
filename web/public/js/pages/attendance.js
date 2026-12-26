import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { setUpTabs, table, field } from './office-tabs.js';
import { teachView } from './attendance-teach.js';
import { officeView, settingsView } from './attendance-office.js';
import { levelBadge, shareText, codeBox } from './attendance-common.js';

const P = 'att';

async function mine(box, termId = '', check = null) {
  const data = await api(`/attendance/me${termId ? `?termId=${encodeURIComponent(termId)}` : ''}`);
  const term = h('select', {}, ...data.terms.map((x) => h('option', { value: x.id, selected: x.id === data.termId }, pick(x.name) || x.id)));
  term.addEventListener('change', () => mine(box, term.value));
  const rows = data.sections.map((s) => [
    h('span', {}, h('strong', {}, `${s.courseCode} `), pick(s.courseName) || '', ` · ${t('attendance.sectionShort', { n: s.section })}`),
    String(s.planned), String(s.present), String(s.late), String(s.absent), String(s.excused), shareText(s), levelBadge(s.level),
  ]);
  const details = data.sections.map((s) => h('details', { class: 'att-details' },
    h('summary', {}, t('attendance.marksOf', { course: `${s.courseCode} ${s.section}` })),
    s.marks.length ? h('ul', { class: 'att-list' }, ...s.marks.map((m) => h('li', {}, `${formatDate(m.date)} · ${t(`attendance.status.${m.status}`)}`,
      m.changed ? h('span', { class: 'att-changed' }, ` · ${t('attendance.changedOn', { date: formatDate(m.changed) })}`) : ''))) : h('p', { class: 'att-message' }, t('attendance.noMarks'))));
  const form = check || codeBox(() => mine(box, data.termId, form));
  box.replaceChildren(
    form,
    h('div', { class: 'att-bar' }, field(t('attendance.term'), term)),
    h('p', { class: 'att-hint' }, t(data.rules.latesPerAbsence ? 'attendance.rulesText' : 'attendance.rulesNoLates', { warn: String(data.rules.warnPercent), limit: String(data.rules.limitPercent), lates: String(data.rules.latesPerAbsence) })),
    rows.length ? table(P, [t('attendance.col.course'), t('attendance.col.planned'), t('attendance.status.present'), t('attendance.status.late'), t('attendance.status.absent'),
      t('attendance.status.excused'), t('attendance.col.share'), t('attendance.col.level')], rows) : h('p', { class: 'att-message' }, t('attendance.noSections')),
    ...details,
  );
}

start(async () => {
  const { me } = await boot({ page: 'attendance', titleKey: 'attendance.pageTitle' });
  const a = (me && me.attendance) || {};
  const show = setUpTabs(P, 'attendance', [a.own ? 'mine' : '', a.teaching || a.outside ? 'teach' : '', a.office ? 'office' : '', a.root ? 'settings' : ''], {
    mine: (box) => mine(box),
    teach: (box) => teachView(box, new URLSearchParams(location.search).get('section') || ''),
    office: (box) => officeView(box),
    settings: (box) => settingsView(box),
  });
  await show();
  window.addEventListener('hashchange', show);
});
