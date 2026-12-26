import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate, formatNumber } from '../core/format.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, say } from './office-tabs.js';
import { P, PAGE, advError, unitText, flagCell, pager } from './advisees-student.js';

const ADVISOR_FILTERS = ['', 'any', 'none', 'unconfirmed'];
const NUMBERS = { lowGpax: ['0', '4', '0.01'], maxBookedPerStudent: ['1', '10', '1'], slotMinutes: ['10', '120', '5'], noteEditDays: ['0', '60', '1'] };
const LEVELS = ['warn', 'limit', 'off'];

async function studentsPart(box, state = {}) {
  const query = { q: '', advisor: '', flagged: false, offset: 0, ...state };
  const params = new URLSearchParams({ limit: String(PAGE), offset: String(query.offset) });
  if (query.q) params.set('q', query.q);
  if (query.advisor) params.set('advisor', query.advisor);
  if (query.flagged) params.set('flagged', '1');
  const data = await api(`/advisors/office?${params}`);
  const again = (next) => studentsPart(box, { ...query, ...next }).catch((err) => say(P, advError(err)));
  const showFlags = data.counts.flagged !== undefined;
  const c = data.counts;
  const stats = [t('advisors.count.students', { n: formatNumber(c.students) }), t('advisors.count.withAdvisor', { n: formatNumber(c.withAdvisor) }), t('advisors.count.unconfirmed', { n: formatNumber(c.unconfirmed) })];
  if (showFlags) stats.push(t('advisors.count.flagged', { n: formatNumber(c.flagged) }));
  const q = h('input', { type: 'search', value: query.q, maxlength: '80', autocomplete: 'off' });
  const advisor = h('select', {}, ...ADVISOR_FILTERS.map((a) => h('option', { value: a, selected: a === query.advisor }, t(`advisors.advisorFilter.${a || 'all'}`))));
  const flagged = h('input', { type: 'checkbox' });
  flagged.checked = query.flagged;
  const bar = h('form', { class: 'adv-bar', role: 'search' }, field(t('advisors.search'), q), field(t('advisors.advisorLabel'), advisor),
    h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('advisors.find')),
    showFlags ? h('label', { class: 'adv-check' }, flagged, t('advisors.onlyFlagged')) : '');
  const read = () => ({ q: q.value.trim(), advisor: advisor.value, flagged: showFlags && flagged.checked, offset: 0 });
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    again(read());
  });
  advisor.addEventListener('change', () => again(read()));
  flagged.addEventListener('change', () => again(read()));
  const rows = data.items.map((s) => [`${s.studentId} ${s.name}`.trim(), unitText(s.unit) || '-',
    s.advisor ? `${s.advisor.name}${s.confirmed ? '' : ` (${t('advisors.notConfirmed')})`}` : t('advisors.noAdvisorShort'), ...(showFlags ? [flagCell(s.flags)] : [])]);
  box.replaceChildren(
    h('ul', { class: 'adv-stats' }, ...stats.map((s) => h('li', {}, s))),
    bar,
    rows.length ? table(P, [t('advisors.col.student'), t('advisors.col.unit'), t('advisors.col.advisor'), ...(showFlags ? [t('advisors.col.flags')] : [])], rows) : h('p', { class: 'adv-hint' }, t('advisors.noMatch')),
    pager(query.offset, data.total, (to) => again({ offset: to })));
}

async function loadsPart(box, session, offset = 0) {
  const data = await api(`/advisors/office/advisors?limit=${PAGE}&offset=${offset}`);
  const showFlags = data.items.some((r) => r.flagged !== undefined);
  const rows = data.items.map((r) => [r.name || '-', formatNumber(r.advisees), ...(showFlags ? [formatNumber(r.flagged)] : []), formatNumber(r.meetings),
    ...(session.notes ? [r.lastNoteOn ? formatDate(r.lastNoteOn) : '-'] : [])]);
  box.replaceChildren(
    rows.length ? table(P, [t('advisors.col.advisor'), t('advisors.col.advisees'), ...(showFlags ? [t('advisors.col.flagged')] : []), t('advisors.col.meetings'),
      ...(session.notes ? [t('advisors.col.lastNote')] : [])], rows) : h('p', { class: 'adv-hint' }, t('advisors.noAdvisors')),
    pager(offset, data.total, (to) => loadsPart(box, session, to).catch((err) => say(P, advError(err)))));
}

async function settingsPart(box) {
  const data = await api('/advisors/settings');
  const s = data.settings;
  const inputs = Object.fromEntries(Object.entries(NUMBERS).map(([k, [min, max, step]]) => [k, h('input', { type: 'number', min, max, step, inputmode: 'decimal', required: true, value: String(s[k]) })]));
  const level = h('select', {}, ...LEVELS.map((l) => h('option', { value: l, selected: l === s.absenceLevel }, t(`advisors.absenceLevel.${l}`))));
  const error = h('p', { class: 'adv-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'adv-form' },
    field(t('advisors.setting.lowGpax'), inputs.lowGpax), h('p', { class: 'adv-hint' }, t('advisors.setting.lowGpaxHint')),
    field(t('advisors.setting.absenceLevel'), level),
    field(t('advisors.setting.maxBookedPerStudent'), inputs.maxBookedPerStudent),
    field(t('advisors.setting.slotMinutes'), inputs.slotMinutes),
    field(t('advisors.setting.noteEditDays'), inputs.noteEditDays),
    error, h('div', { class: 'adv-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('advisors.saveSettings'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { ...Object.fromEntries(Object.keys(NUMBERS).map((k) => [k, Number(inputs[k].value)])), absenceLevel: level.value };
    try {
      await withProof((proof) => api('/advisors/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(P, t('advisors.settingsSaved'));
    } catch (err) {
      error.textContent = advError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}

export async function officeView(box, session) {
  const students = h('section', { class: 'adv-section' });
  const loads = h('section', { class: 'adv-section' });
  const parts = [h('h2', { class: 'adv-title' }, t('advisors.officeStudents')), students, h('h2', { class: 'adv-title' }, t('advisors.officeAdvisors')), h('p', { class: 'adv-hint' }, t('advisors.loadsHint')), loads];
  const settings = h('section', { class: 'adv-section' });
  const showSettings = session.root && document.documentElement.dataset.siteMode !== 'demo';
  if (showSettings) parts.push(h('h2', { class: 'adv-title' }, t('advisors.settingsTitle')), settings);
  box.replaceChildren(...parts);
  await Promise.all([studentsPart(students), loadsPart(loads, session), showSettings ? settingsPart(settings) : null]);
}
