import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { confirmBox } from '../components/confirm.js';
import { table } from './office-tabs.js';
import { enc, acError, fieldNote, dayText, categoryName, statusBadge, pager, field, check, btn, selectOf, timeText, unitName } from './activities-common.js';

const PAGE = 25;
const CLAIM_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'];
const SCALARS = ['claimMaxMinutes', 'checkinWindowMinutes', 'codeSeconds', 'editDays', 'dailySignUps'];

export async function hoursPanel(box, { userId, say, offset }) {
  const data = await api(`/activities/office/hours/${enc(userId)}?limit=${PAGE}&offset=${offset}`);
  const reload = () => hoursPanel(box, { userId, say, offset });
  const rows = data.items.map((i) => {
    const cells = [
      dayText(i.on), i.kind === 'claim' ? [i.title, i.organiser].filter(Boolean).join(' · ') : `${pick(i.name) || ''} ${i.ref || ''}`.trim(), pick(i.categoryName) || i.category, i.termId || '-', i.time, statusBadge(i.status),
    ];
    if (i.status !== 'counted') {
      cells.push(i.reason || '-');
      return cells;
    }
    const reason = h('input', { type: 'text', maxlength: '200', required: true });
    const form = h('form', { class: 'ac-inline-form', hidden: true }, field(t('activities.hours.reason'), reason), h('div', { class: 'ac-actions' }, h('button', { type: 'submit', class: 'btn btn--danger btn--sm' }, t('activities.hours.revoke'))));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await api(`/activities/office/hours/${enc(i.id)}/revoke`, { method: 'POST', body: { version: i.version, reason: reason.value } });
        toast(t('activities.hours.revoked'));
        await reload();
      } catch (err) {
        say(acError(err));
      }
    });
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.hours.revoke'));
    open.addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (!form.hidden) reason.focus();
    });
    cells.push(h('div', { class: 'ac-inline' }, open, form));
    return cells;
  });
  box.replaceChildren(
    h('h2', { class: 'ac-subtitle' }, t('activities.hours.of', { name: data.student ? `${data.student.name} ${data.student.studentId}`.trim() : '' })),
    h('p', { class: 'ac-total' }, t('activities.hoursTotal', { time: data.totals.time })),
    data.items.length ? table('aco', [t('activities.col.date'), t('activities.col.activity'), t('activities.category'), t('activities.col.term'), t('activities.col.time'), t('activities.statusLabel'), ''], rows) : h('p', { class: 'empty' }, t('activities.noHours')),
    pager('ac', offset, PAGE, data.total, (o) => hoursPanel(box, { userId, say, offset: o }).catch((err) => say(acError(err)))));
  box.scrollIntoView({ block: 'nearest' });
}

export async function claimsView(box, { say, caseId }) {
  const f = { status: '', offset: 0, caseId };
  const load = async () => {
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
    if (f.status) qs.set('status', f.status);
    if (f.caseId) qs.set('case', f.caseId);
    const [data, cats] = await Promise.all([api(`/activities/office/claims?${qs}`), api('/activities?limit=1')]);
    const hoursBox = h('section', { class: 'ac-panel' });
    const status = selectOf(CLAIM_STATUSES.map((v) => ({ value: v, label: t(`activities.status.${v}`) })), f.status, { empty: t('activities.allStatuses') });
    const bar = h('form', { class: 'ac-bar' }, field(t('activities.statusLabel'), status), h('button', { type: 'submit', class: 'btn btn--primary' }, t('activities.filter')));
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      f.status = status.value;
      f.offset = 0;
      f.caseId = '';
      load().catch((err) => say(acError(err)));
    });
    const rows = data.items.map((c) => {
      const files = c.fileIds.map((id, n) => h('a', { href: `/api/activities/office/claims/${enc(c.id)}/files/${enc(id)}`, download: '', rel: 'noopener' }, t('activities.claim.file', { n: n + 1 })));
      const actions = [];
      if (c.status === 'pending' && c.caseId) actions.push(h('a', { class: 'btn btn--primary btn--sm', href: `/inbox?open=${enc(c.caseId)}` }, t('activities.claim.decide')));
      actions.push(btn(t('activities.hours.open'), async () => hoursPanel(hoursBox, { userId: c.student.id, say, offset: 0 }), say));
      return [
        c.student ? `${c.student.name} ${c.student.studentId}`.trim() : '-', h('span', {}, c.title), c.organiser, categoryName(cats.categories, c.category), dayText(c.on), c.time, h('div', { class: 'ac-badges' }, ...files),
        statusBadge(c.status), h('div', { class: 'ac-actions' }, ...actions),
      ];
    });
    box.replaceChildren(
      f.caseId ? h('p', { class: 'ac-note' }, t('activities.claim.caseView')) : '', bar,
      data.items.length ? table('aco', [t('activities.claim.student'), t('activities.claim.title'), t('activities.claim.organiser'), t('activities.category'), t('activities.claim.on'), t('activities.col.time'), t('activities.claim.files'), t('activities.statusLabel'), ''], rows) : h('p', { class: 'empty' }, t('activities.claim.noneOffice')),
      pager('ac', f.offset, PAGE, data.total, (o) => { f.offset = o; return load().catch((err) => say(acError(err))); }), hoursBox);
  };
  await load();
}

export async function reportView(box, { say }) {
  const f = { unitId: '', from: '', to: '' };
  const load = async () => {
    const qs = new URLSearchParams();
    for (const k of ['unitId', 'from', 'to']) if (f[k]) qs.set(k, f[k]);
    const [data, list] = await Promise.all([api(`/activities/office/report?${qs}`), api('/activities/office?limit=1')]);
    const unit = selectOf(list.units.map((u) => ({ value: u.id, label: pick(u.name) || u.id })), f.unitId, { empty: t('activities.report.allUnits') });
    const from = h('input', { type: 'date', value: f.from });
    const to = h('input', { type: 'date', value: f.to });
    const bar = h('form', { class: 'ac-bar' }, field(t('activities.editor.unit'), unit), field(t('activities.fromDate'), from), field(t('activities.report.to'), to), h('button', { type: 'submit', class: 'btn btn--primary' }, t('activities.filter')));
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      Object.assign(f, { unitId: unit.value, from: from.value, to: to.value });
      load().catch((err) => say(acError(err)));
    });
    const rows = data.rows.map((r) => [unitName(list.units, r.unitId) !== '-' ? unitName(list.units, r.unitId) : pick(r.unit), categoryName(list.categories, r.category), String(r.activities), String(r.signUps), String(r.attended), timeText(r.minutes)]);
    box.replaceChildren(h('p', { class: 'ac-hint' }, t('activities.report.hint')), bar,
      rows.length ? table('aco', [t('activities.editor.unit'), t('activities.category'), t('activities.report.activities'), t('activities.report.signUps'), t('activities.report.attended'), t('activities.col.time')], rows) : h('p', { class: 'empty' }, t('activities.report.none')));
  };
  await load();
}

function categoryRow(c, existing) {
  const key = h('input', { type: 'text', maxlength: '30', value: c.key, pattern: '[a-z][a-z0-9_]{1,29}', disabled: existing });
  const en = h('input', { type: 'text', maxlength: '60', value: c.name.en });
  const th = h('input', { type: 'text', maxlength: '60', value: c.name.th });
  const active = h('input', { type: 'checkbox', checked: c.active });
  const row = h('div', { class: 'ac-session' }, field(t('activities.settings.categoryKey'), key), field(langLabel(t('activities.settings.name'), 'en', { need: 'required' }), en), field(langLabel(t('activities.settings.name'), 'th'), th), check(t('activities.settings.active'), active));
  row.read = () => ({ key: key.value.trim(), name: { en: en.value, th: th.value }, active: active.checked });
  if (!existing) {
    const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.editor.removeSession'));
    remove.addEventListener('click', () => row.remove());
    row.append(remove);
    row.removable = true;
  }
  return row;
}

export async function settingsView(box, { say }) {
  const { settings } = await api('/activities/settings');
  const list = h('div', { class: 'ac-view' });
  const rows = [];
  const add = (c, existing) => {
    const row = categoryRow(c, existing);
    rows.push(row);
    list.append(row);
  };
  settings.categories.forEach((c) => add(c, true));
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.settings.addCategory'));
  more.addEventListener('click', () => {
    if (rows.filter((r) => r.isConnected).length < 20) add({ key: '', name: { en: '', th: '' }, active: true }, false);
  });
  const claims = h('input', { type: 'checkbox', checked: settings.claims });
  const inputs = Object.fromEntries(SCALARS.map((k) => [k, h('input', { type: 'number', step: '1', inputmode: 'numeric', value: String(settings[k]) })]));
  const error = h('p', { class: 'ac-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'ac-form' }, h('p', { class: 'ac-hint' }, t('activities.settings.note')),
    h('fieldset', { class: 'ac-fieldset' }, h('legend', {}, t('activities.settings.categories')), list, h('div', { class: 'ac-actions' }, more)),
    check(t('activities.settings.claims'), claims),
    h('div', { class: 'ac-fields' }, ...SCALARS.map((k) => field(t(`activities.settings.${k}`), inputs[k]))),
    error, h('div', { class: 'ac-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('activities.settings.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      const body = { categories: rows.filter((r) => r.isConnected).map((r) => r.read()), claims: claims.checked, ...Object.fromEntries(SCALARS.map((k) => [k, Number(inputs[k].value)])) };
      await withProof((proof) => api('/activities/settings', { method: 'POST', body: { ...body, ...proof } }));
      toast(t('activities.settings.saved'));
    } catch (err) {
      error.textContent = fieldNote(err);
      error.hidden = false;
    }
  });
  const rotate = btn(t('activities.settings.rotate'), async () => {
    if (!(await confirmBox(t('activities.settings.rotateAsk'), { confirmLabel: t('activities.settings.rotate'), danger: true }))) return;
    await withProof((proof) => api('/activities/settings/rotate-key', { method: 'POST', body: proof }));
    toast(t('activities.settings.rotated'));
  }, say, 'btn--danger');
  box.replaceChildren(form, h('section', { class: 'ac-panel' }, h('h2', { class: 'ac-subtitle' }, t('activities.settings.keyTitle')), h('p', { class: 'ac-hint' }, t('activities.settings.keyHint')), h('div', { class: 'ac-actions' }, rotate)));
}
