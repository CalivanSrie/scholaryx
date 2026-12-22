import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, say } from './office-tabs.js';
import { attError, levelBadge, shareText } from './attendance-common.js';

const P = 'att';
const PAGE = 50;
const SETTINGS = ['warnPercent', 'limitPercent', 'latesPerAbsence', 'weeksPerTerm', 'defaultMinutes', 'lateAfterMinutes', 'correctionDays'];

export async function officeView(box, level = 'warn', offset = 0) {
  const data = await api(`/attendance/office?level=${level}&limit=${PAGE}&offset=${offset}`);
  const pick = h('select', {}, ...['warn', 'limit'].map((l) => h('option', { value: l, selected: l === level }, t(`attendance.reached.${l}`))));
  pick.addEventListener('change', () => officeView(box, pick.value, 0).catch((err) => say(P, attError(err))));
  const rows = data.items.map((r) => [`${r.studentId} ${r.name}`, `${r.courseCode} ${r.section}`, shareText(r), levelBadge(r.level)]);
  const move = (to) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t(to < offset ? 'attendance.prev' : 'attendance.next'));
    b.addEventListener('click', () => officeView(box, level, to).catch((err) => say(P, attError(err))));
    return b;
  };
  box.replaceChildren(
    h('div', { class: 'att-bar' }, field(t('attendance.col.level'), pick)),
    h('p', { class: 'att-hint' }, t('attendance.officeCounts', { warn: String(data.counts.warn), limit: String(data.counts.limit) })),
    rows.length ? table(P, [t('attendance.col.student'), t('attendance.col.course'), t('attendance.col.share'), t('attendance.col.level')], rows) : h('p', { class: 'att-message' }, t('attendance.noWarnings')),
    h('div', { class: 'att-actions' }, offset > 0 ? move(Math.max(0, offset - PAGE)) : '', offset + PAGE < data.total ? move(offset + PAGE) : ''),
  );
}

export async function settingsView(box) {
  const data = await api('/attendance/settings');
  const inputs = Object.fromEntries(SETTINGS.map((k) => [k, h('input', { type: 'number', step: '1', min: '0', value: String(data.settings[k]) })]));
  const error = h('p', { class: 'att-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'att-form' }, ...SETTINGS.map((k) => field(t(`attendance.setting.${k}`), inputs[k])), h('p', { class: 'att-hint' }, t('attendance.qrStepNote')), error,
    h('div', { class: 'att-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('attendance.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/attendance/settings', { method: 'POST', body: { ...Object.fromEntries(SETTINGS.map((k) => [k, Number(inputs[k].value)])), ...proof } }));
      say(P, t('attendance.saved'));
    } catch (err) {
      error.textContent = attError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}
