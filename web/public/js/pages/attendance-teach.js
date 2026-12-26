import { api } from '../core/api.js';
import { h, holdFocus } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { qrSvg } from '../core/qr.js';
import { featureOn } from '../core/features.js';
import { confirmBox } from '../components/confirm.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { table, field, say } from './office-tabs.js';
import { attError, levelBadge, shareText } from './attendance-common.js';

const P = 'att';
const MARKS = ['present', 'late', 'absent', 'excused'];
const KEYS = { p: 'present', l: 'late', a: 'absent', e: 'excused' };
const PAGE = 50;
const enc = encodeURIComponent;
const fail = (err) => say(P, attError(err), { bad: true });
const btn = (label, onClick, kind = 'btn--outline') => {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      fail(err);
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
};
const opener = (text, button) => h('div', { class: 'att-open' }, h('span', {}, text), button);
const countsText = (c) => t('attendance.countsText', { present: String(c.present || 0), late: String(c.late || 0), absent: String(c.absent || 0), excused: String(c.excused || 0) });

export async function teachView(box, sectionId = '') {
  if (sectionId) return sectionPanel(box, sectionId);
  const data = await api('/attendance/sections');
  const rows = data.items.map((s) => [
    opener([h('strong', {}, `${s.courseCode} `), pick(s.courseName) || '', ` · ${t('attendance.sectionShort', { n: s.section })}`], btn(t('attendance.openSection'), () => sectionPanel(box, s.sectionId))),
    String(s.students), String(s.held), String(s.warn), String(s.limit), s.openSessionId ? t('attendance.sessionOpenNow') : '-',
  ]);
  const outside = (data.outside || []).map((s) => h('div', { class: 'att-outside' },
    h('h3', { class: 'att-subtitle' }, `${s.courseCode} ${pick(s.courseName) || ''} · ${t('attendance.sectionShort', { n: s.section })}`),
    h('p', { class: 'att-message' }, t('attendance.outside', { unit: pick(s.unit) }))));
  const none = outside.length ? '' : h('div', { class: 'empty', role: 'status' }, h('p', {}, t('attendance.noTeaching')));
  box.replaceChildren(rows.length ? table(P, [t('attendance.col.course'), t('attendance.col.students'), t('attendance.col.held'), t('attendance.level.warn'), t('attendance.level.limit'),
    t('attendance.col.open')], rows) : none, ...outside);
  return undefined;
}

function planForm(view, reload) {
  const input = h('input', { type: 'number', min: '1', max: '200', step: '1', value: String(view.plan.plannedSessions) });
  const useDefault = h('input', { type: 'checkbox', checked: view.plan.default });
  input.addEventListener('input', () => { useDefault.checked = false; });
  const form = h('form', { class: 'att-form att-inline' }, field(t('attendance.planned'), input), h('label', { class: 'att-check' }, useDefault, t('attendance.planDefault')),
    h('div', { class: 'att-actions' }, h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('attendance.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api(`/attendance/sections/${enc(view.section.id)}/plan`, { method: 'PUT', body: { plannedSessions: useDefault.checked ? null : Number(input.value) } });
      say(P, t('attendance.saved'));
      reload();
    } catch (err) {
      fail(err);
    }
  });
  return form;
}

function startForm(view, onOpened) {
  const mode = h('select', {}, h('option', { value: 'qr' }, t('attendance.mode.qr')), h('option', { value: 'manual' }, t('attendance.mode.manual')));
  const date = h('input', { type: 'date' });
  const usual = view.defaults || {};
  const minutes = h('input', { type: 'number', min: '1', max: '180', step: '1', placeholder: String(usual.minutes ?? '') });
  const late = h('input', { type: 'number', min: '0', max: '180', step: '1', placeholder: String(usual.lateAfterMinutes ?? '') });
  const datePart = field(t('attendance.dateLabel'), date);
  const sync = () => { datePart.hidden = mode.value !== 'manual'; };
  mode.addEventListener('change', sync);
  sync();
  const form = h('form', { class: 'att-form att-inline' }, field(t('attendance.modeLabel'), mode), datePart, field(t('attendance.minutes'), minutes), field(t('attendance.lateAfter'), late),
    h('div', { class: 'att-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('attendance.startSession'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { mode: mode.value };
    if (mode.value === 'manual' && date.value) body.date = date.value;
    if (minutes.value) body.minutes = Number(minutes.value);
    if (late.value) body.lateAfterMinutes = Number(late.value);
    const inputs = { minutes, lateAfterMinutes: late, date };
    clearRefusal(inputs);
    try {
      const r = await api(`/attendance/sections/${enc(view.section.id)}/sessions`, { method: 'POST', body });
      say(P, '');
      onOpened(r.session);
    } catch (err) {
      say(P, showRefusal({ inputs, err, text: attError }), { bad: true });
    }
  });
  return form;
}

async function sectionPanel(box, sectionId, offset = 0) {
  const view = await api(`/attendance/sections/${enc(sectionId)}?limit=${PAGE}&offset=${offset}`);
  const reload = () => sectionPanel(box, sectionId, offset);
  const open = view.sessions.find((s) => s.status === 'open');
  const sessions = view.sessions.map((s) => [opener(formatDate(s.date), btn(t('attendance.openSession'), () => sessionPanel(box, s.id, () => sectionPanel(box, sectionId, offset)))),
    t(`attendance.mode.${s.mode}`), t(`attendance.sessionStatus.${s.status}`), countsText(s.counts)]);
  const showLeave = featureOn('absences');
  const students = view.students.map((r) => [r.studentId, r.name, String(r.present), String(r.late), String(r.absent), String(r.excused), shareText({ ...r, planned: view.plan.plannedSessions }), levelBadge(r.level),
    ...(showLeave ? [r.leaveDates.length ? r.leaveDates.map((d) => d.split('/').map(formatDate).join(' – ')).join(', ') : '-'] : [])]);
  const pager = h('div', { class: 'att-actions' },
    offset > 0 ? btn(t('attendance.prev'), () => sectionPanel(box, sectionId, Math.max(0, offset - PAGE))) : '',
    offset + PAGE < view.total ? btn(t('attendance.next'), () => sectionPanel(box, sectionId, offset + PAGE)) : '');
  box.replaceChildren(
    h('div', { class: 'att-bar' }, btn(t('attendance.allSections'), () => { history.replaceState(null, '', '/attendance#teach'); return teachView(box); })),
    h('h2', { class: 'att-title' }, `${view.section.courseCode} ${pick(view.section.courseName) || ''} · ${t('attendance.sectionShort', { n: view.section.section })}`),
    ...(view.readOnly ? [] : [planForm(view, reload), open ? h('p', { class: 'att-hint' }, t('attendance.alreadyOpen')) : startForm(view, (s) => sessionPanel(box, s.id, reload))]),
    h('h3', { class: 'att-subtitle' }, t('attendance.sessions')),
    sessions.length ? table(P, [t('attendance.dateLabel'), t('attendance.modeLabel'), t('attendance.col.status'), t('attendance.col.counts')], sessions) : h('p', { class: 'att-message' }, t('attendance.noSessions')),
    h('h3', { class: 'att-subtitle' }, t('attendance.students')),
    students.length ? table(P, [t('attendance.col.studentId'), t('attendance.col.name'), t('attendance.status.present'), t('attendance.status.late'), t('attendance.status.absent'),
      t('attendance.status.excused'), t('attendance.col.share'), t('attendance.col.level'), ...(showLeave ? [t('attendance.col.leave')] : [])], students) : h('p', { class: 'att-message' }, t('attendance.noStudents')),
    pager,
  );
}

function rollCall(view, onSaved) {
  const closed = view.session.status === 'closed';
  const chosen = new Map(view.marks.map((m) => [m.userId, m.status]));
  let form = null;
  const touched = () => { if (form) form.dispatchEvent(new Event('input', { bubbles: true })); };
  const rows = view.marks.map((m) => {
    const buttons = MARKS.map((k) => h('button', { type: 'button', role: 'radio', class: `att-mark att-mark--${k}`, 'data-status': k, 'aria-checked': String(m.status === k), tabindex: '-1' }, t(`attendance.short.${k}`)));
    const row = h('div', { class: 'att-roll__row', role: 'radiogroup', tabindex: '0', 'aria-label': `${m.studentId} ${m.name}`, 'data-user': m.userId },
      h('span', { class: 'att-roll__who' }, h('strong', {}, m.studentId), ` ${m.name}`, m.changed ? h('span', { class: 'att-changed' }, ` · ${t('attendance.changed')}`) : ''),
      h('span', { class: 'att-roll__marks' }, ...buttons));
    const set = (k) => {
      chosen.set(m.userId, k);
      buttons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.status === k)));
      touched();
    };
    buttons.forEach((b) => b.addEventListener('click', () => set(b.dataset.status)));
    row.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const mark = KEYS[e.key.toLowerCase()] || KEYS[String(e.code || '').replace(/^Key/, '').toLowerCase()];
      if (mark) {
        e.preventDefault();
        set(mark);
        if (row.nextElementSibling) row.nextElementSibling.focus();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const i = MARKS.indexOf(chosen.get(m.userId));
        set(i < 0 ? MARKS[0] : MARKS[(i + (e.key === 'ArrowRight' ? 1 : MARKS.length - 1)) % MARKS.length]);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
        if (next) next.focus();
      }
    });
    return row;
  });
  const reason = h('input', { type: 'text', maxlength: '300' });
  const allPresent = btn(t('attendance.allPresent'), async () => {
    for (const m of view.marks) if (!chosen.get(m.userId)) chosen.set(m.userId, 'present');
    rows.forEach((row) => {
      const k = chosen.get(row.dataset.user);
      row.querySelectorAll('[data-status]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.status === k)));
    });
    touched();
  });
  form = h('form', { class: 'att-form att-roll', method: 'post' }, h('p', { class: 'att-hint' }, t('attendance.keysHint')), h('div', { class: 'att-roll__list' }, ...rows),
    h('div', { class: 'att-roll__bar' },
      closed ? field(t('attendance.reason'), reason) : allPresent,
      h('div', { class: 'att-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('attendance.saveMarks')))));
  const send = async () => {
    const items = view.marks.filter((m) => chosen.get(m.userId) && chosen.get(m.userId) !== m.status)
      .map((m) => ({ userId: m.userId, status: chosen.get(m.userId), version: m.version, ...(closed ? { reason: reason.value } : {}) }));
    if (!items.length) return false;
    const out = await api(`/attendance/sessions/${enc(view.session.id)}/marks`, { method: 'PUT', body: { items: items.slice(0, 200) } });
    const failed = out.results.filter((r) => !r.ok).length;
    form.reset();
    say(P, failed ? t('attendance.someFailed', { count: String(failed) }) : t('attendance.saved'));
    return true;
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      if (await send()) onSaved();
    } catch (err) {
      fail(err);
    }
  });
  form.flush = closed ? async () => false : send;
  form.picked = () => new Set(view.marks.filter((m) => !m.status && chosen.get(m.userId)).map((m) => m.userId));
  return form;
}

async function changesList(view) {
  const data = await api(`/attendance/sessions/${enc(view.session.id)}/changes?limit=200`);
  if (!data.items.length) return h('p', { class: 'att-message' }, t('attendance.noChanges'));
  return table(P, [t('attendance.col.studentId'), t('attendance.col.from'), t('attendance.col.to'), t('attendance.reason'), t('attendance.col.by'), t('attendance.col.at')],
    data.items.map((c) => [c.studentId, c.from ? t(`attendance.status.${c.from}`) : '-', t(`attendance.status.${c.to}`), c.reason, c.by.name, formatDateTime(c.at)]));
}

async function sessionPanel(box, sessionId, back) {
  const view = await api(`/attendance/sessions/${enc(sessionId)}?limit=200`);
  const s = view.session;
  const reload = () => sessionPanel(box, sessionId, back);
  const roll = !view.readOnly && view.correctable ? rollCall(view, reload) : null;
  const flush = async () => { if (roll) await roll.flush(); };
  const post = (what, body) => async () => {
    if (what !== 'cancel') await flush();
    await api(`/attendance/sessions/${enc(s.id)}/${what}`, { method: 'POST', body: body || {} });
    reload();
  };
  const close = async () => {
    const now = await api(`/attendance/sessions/${enc(s.id)}?limit=200`);
    const picked = roll ? roll.picked() : new Set();
    const left = { absent: 0, excused: 0, ...now.closing };
    for (const m of now.marks) if (!m.status && picked.has(m.userId)) left[m.onLeave ? 'excused' : 'absent'] -= 1;
    const words = t(left.excused ? 'attendance.closeConfirmLeave' : 'attendance.closeConfirm', { n: String(left.absent), excused: String(left.excused) });
    if (await confirmBox(words, { title: t('attendance.closeNow'), confirmLabel: t('attendance.closeNow') })) await post('close')();
  };
  const tools = view.readOnly ? [] : [
    ...(s.status === 'open' && s.mode === 'qr' ? [btn(t('attendance.showQr'), () => { showQr(s).then(flush).then(reload).catch(fail); }, 'btn--primary')] : []),
    ...(s.status === 'open' ? [btn(t('attendance.extend', { n: '5' }), post('extend', { minutes: 5 })), btn(t('attendance.extend', { n: '15' }), post('extend', { minutes: 15 })), btn(t('attendance.closeNow'), close)] : []),
    ...(view.cancellable ? [btn(t('attendance.cancelSession'), async () => {
      if (await confirmBox(t('attendance.cancelConfirm', { date: formatDate(s.date) }), { danger: true, confirmLabel: t('attendance.cancelSession') })) await post('cancel')();
    }, 'btn--danger-soft')] : []),
  ];
  const span = `${formatDateTime(s.startsAt)} – ${formatDateTime(s.endsAt)}`;
  const times = s.enteredLater ? t('attendance.enteredLater', { at: formatDateTime(s.startsAt) }) : span;
  box.replaceChildren(
    h('div', { class: 'att-bar' }, btn(t('attendance.back'), async () => { await flush(); return back(); })),
    h('h2', { class: 'att-title' }, `${view.section.courseCode} · ${t('attendance.sectionShort', { n: view.section.section })} · ${formatDate(s.date)}`),
    h('p', { class: 'att-hint' }, `${t(`attendance.mode.${s.mode}`)} · ${t(`attendance.sessionStatus.${s.status}`)} · ${times} · ${countsText(s.counts)}`),
    view.locked ? h('p', { class: 'att-hint att-locked' }, t(`attendance.locked.${view.locked}`, { n: String(view.correctionDays) })) : '',
    h('div', { class: 'att-actions' }, ...tools),
    roll || table(P, [t('attendance.col.studentId'), t('attendance.col.name'), t('attendance.col.status')],
      view.marks.map((m) => [m.studentId, m.name, m.status ? t(`attendance.status.${m.status}`) : '-'])),
    ...(s.status === 'closed' ? [h('h3', { class: 'att-subtitle' }, t('attendance.changesTitle')), await changesList(view)] : []),
  );
}

function showQr(session) {
  let gone = () => {};
  const closed = new Promise((resolve) => { gone = resolve; });
  const picture = h('div', { class: 'att-qr__code' });
  const digits = h('p', { class: 'att-qr__digits', 'aria-live': 'off' });
  const left = h('p', { class: 'att-qr__left', 'aria-live': 'off' });
  const counted = h('p', { class: 'att-qr__counts', 'aria-live': 'off' }, countsText(session.counts || {}));
  const shut = h('button', { type: 'button', class: 'btn btn--outline' }, t('attendance.closeQr'));
  const layer = h('div', { class: 'att-qr', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('attendance.qrTitle') }, picture, digits, left, counted, h('p', { class: 'att-hint' }, t('attendance.qrHint')), shut);
  let expires = 0;
  let timer = 0;
  let stopped = false;
  let loading = false;
  const tick = () => {
    const s = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
    left.textContent = t('attendance.qrLeft', { n: String(s) });
    if (s <= 0) refresh();
  };
  const refresh = async () => {
    if (stopped || document.hidden || loading) return;
    clearInterval(timer);
    loading = true;
    try {
      const c = await api(`/attendance/sessions/${enc(session.id)}/code`);
      if (stopped) return;
      picture.replaceChildren(qrSvg(new URL(c.url, location.origin).href, { label: t('attendance.qrTitle') }));
      digits.textContent = c.code;
      if (c.counts) counted.textContent = countsText(c.counts);
      const remaining = Date.parse(c.expiresAt) - Date.parse(c.now);
      expires = Date.now() + (Number.isFinite(remaining) ? Math.max(1000, remaining) : 15000);
      loading = false;
      timer = setInterval(tick, 1000);
      tick();
    } catch (err) {
      loading = false;
      if (stopped) return;
      left.textContent = attError(err);
      timer = setInterval(refresh, 5000);
    }
  };
  const visibility = () => {
    if (document.hidden) clearInterval(timer);
    else refresh();
  };
  const close = () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('keydown', onKey);
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    layer.remove();
    release();
    gone();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  shut.addEventListener('click', close);
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('keydown', onKey);
  document.body.append(layer);
  const release = holdFocus(layer);
  if (layer.requestFullscreen) layer.requestFullscreen().catch(() => {});
  shut.focus();
  refresh();
  return closed;
}
