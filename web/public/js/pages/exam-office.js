import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpTabs, table, field, caseLink, failed, say } from './office-tabs.js';
import { setUpSlots } from './exam-office-slots.js';
import { setUpConflicts, conflictTables } from './exam-office-conflicts.js';

const P = 'xo';
const CASE_ID = /^[\w-]{1,64}$/;
const state = { termId: '', items: [], picked: new Set() };

function batches(box) {
  return (async () => {
    const data = await api(`/exams/office${state.termId ? `?termId=${encodeURIComponent(state.termId)}` : ''}`);
    state.items = data.items;
    const chosen = data.items.filter((s) => state.picked.has(s.id));
    const submit = h('button', { type: 'button', class: 'btn btn--primary', disabled: !chosen.length }, t('exams.submit', { n: chosen.length }));
    const out = h('div', { class: 'xo-view' });
    submit.addEventListener('click', async () => {
      const units = [...new Set(chosen.map((s) => s.unitId))];
      if (units.length !== 1) {
        say(P, t('exams.sameUnit'));
        return;
      }
      try {
        await withProof((proof) => api('/exams/batches', { method: 'POST', body: { termId: data.termId, unitId: units[0], slotIds: chosen.map((s) => s.id), ...proof } }));
        state.picked.clear();
        say(P, t('exams.submitted'));
        batches(box);
      } catch (err) {
        if (err && err.code === 'exam_conflicts' && err.data && err.data.detail) {
          let detail = null;
          try {
            detail = JSON.parse(err.data.detail);
          } catch {
            detail = null;
          }
          if (detail) out.replaceChildren(...conflictTables({ blocking: detail.blocking || [], warnings: [] }, state.items));
        }
        failed(P, err);
      }
    });
    const rows = data.batches.map((b) => {
      const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: !(b.mine && b.status === 'pending') }, t('exams.withdraw'));
      withdraw.addEventListener('click', async () => {
        try {
          await api(`/exams/batches/${encodeURIComponent(b.id)}/withdraw`, { method: 'POST', body: {} });
          batches(box);
        } catch (err) {
          failed(P, err);
        }
      });
      return [formatDateTime(b.createdAt), String(b.slotIds.length), t(`exams.batch.${b.status}`), caseLink(b.caseId), withdraw];
    });
    box.replaceChildren(
      h('p', { class: 'xo-message' }, t('exams.pickHint')),
      h('div', { class: 'xo-actions' }, submit),
      out,
      rows.length ? table(P, [t('exams.col.created'), t('exams.col.count'), t('exams.col.status'), t('exams.col.case'), ''], rows) : h('p', { class: 'empty' }, t('exams.noBatches')),
    );
  })();
}

async function settingsView(box) {
  const data = await api('/exams/settings');
  const inputs = {};
  const rows = ['maxPerDay', 'minGapMinutes', 'noticeDays'].map((k) => {
    inputs[k] = h('input', { type: 'number', step: '1', min: '0', value: String(data.settings[k]) });
    return field(t(`exams.setting.${k}`), inputs[k]);
  });
  const error = h('p', { class: 'xo-message', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'xo-form' }, ...rows, error, h('div', { class: 'xo-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('exams.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, Number(el.value)]));
    try {
      await withProof((proof) => api('/exams/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(P, t('exams.saved'));
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}

start(async () => {
  const { me } = await boot({ page: 'exam-office', titleKey: 'exams.officeTitle' });
  const perms = new Set((me && me.permissions) || []);
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) {
    const box = $('#xo-view-case');
    box.hidden = false;
    box.replaceChildren(h('p', {}, t('exams.caseHint')), caseLink(caseId));
  }
  const manage = perms.has('exams.manage');
  const show = setUpTabs(P, 'exam-office', [manage || perms.has('exams.approve') ? 'slots' : '', 'conflicts', manage ? 'batches' : '', me && me.exams && me.exams.settings ? 'settings' : ''].filter((x, i) => i !== 1 || manage || perms.has('exams.approve')), {
    slots: setUpSlots(state),
    conflicts: setUpConflicts(state),
    batches,
    settings: settingsView,
  });
  await show();
  window.addEventListener('hashchange', show);
});
