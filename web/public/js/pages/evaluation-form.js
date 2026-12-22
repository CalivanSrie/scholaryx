import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { confirmBox } from '../components/confirm.js';
import { field, say } from './office-tabs.js';
import { enc, evalError, btn } from './evaluation-results.js';

const P = 'evl';

function scaleQuestion(q, n) {
  const name = `q-${q.key}`;
  return h('fieldset', { class: 'evl-question' },
    h('legend', {}, `${n}. ${pick(q.text) || q.key}${q.required ? ' *' : ''}`),
    h('div', { class: 'evl-options' }, ...[1, 2, 3, 4, 5].map((v) => {
      const input = h('input', { type: 'radio', name, value: String(v), ...(q.required ? { required: true } : {}) });
      return h('label', { class: 'evl-option' }, input, `${v} · ${t(`evaluation.scale.${v}`)}`);
    })));
}

export async function formView(box, { roundId, sectionId }, done) {
  const data = await api(`/evaluation/me/${enc(sectionId)}?roundId=${enc(roundId)}`);
  const scale = data.form.questions.filter((q) => q.kind === 'scale');
  const comment = data.allowComments ? data.form.questions.find((q) => q.kind === 'comment') : null;
  const text = comment ? h('textarea', { class: 'evl-comment', rows: '5', maxlength: '1000' }) : null;
  const error = h('p', { class: 'evl-warn', role: 'alert', hidden: true });
  const send = h('button', { type: 'submit', class: 'btn btn--primary' }, t('evaluation.send'));
  const form = h('form', { class: 'evl-form' },
    h('h2', { class: 'evl-title' }, `${data.courseCode} ${pick(data.courseName) || ''} · ${t('evaluation.sectionShort', { n: data.section || '-' })}`.trim()),
    h('p', { class: 'evl-note' }, t('evaluation.anonymousNotice')),
    data.counted ? '' : h('p', { class: 'evl-warn' }, t('evaluation.lateNotice')),
    ...scale.map((q, i) => scaleQuestion(q, i + 1)),
    text ? field(`${pick(comment.text) || t('evaluation.comments')} (${t('evaluation.commentHint')})`, text) : '',
    error,
    h('div', { class: 'evl-actions' }, send, btn(P, t('evaluation.back'), done)));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const answers = {};
    for (const q of scale) {
      const chosen = form.querySelector(`input[name="q-${CSS.escape(q.key)}"]:checked`);
      if (chosen) answers[q.key] = Number(chosen.value);
    }
    if (!(await confirmBox(t('evaluation.confirmSend'), { confirmLabel: t('evaluation.send') }))) return;
    send.setAttribute('aria-busy', 'true');
    try {
      const out = await api(`/evaluation/me/${enc(sectionId)}`, { method: 'POST', body: { roundId, answers, ...(text && text.value.trim() ? { comment: text.value } : {}) } });
      say(P, out.counted ? t('evaluation.sent') : t('evaluation.sentLate'));
      await done();
    } catch (err) {
      error.textContent = evalError(err);
      error.hidden = false;
    } finally {
      send.removeAttribute('aria-busy');
    }
  });
  box.replaceChildren(form);
}
