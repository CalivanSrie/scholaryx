import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { privacyMe } from './privacy-notice-part.js';

export const ready = (me) => Boolean(me && me.privacy && me.privacy.requests);

const KINDS = ['access', 'correction', 'erasure', 'restriction', 'objection', 'portability', 'other'];
const OPEN = ['open', 'in_progress'];
const dayText = (day) => (day ? formatDate(`${day}T12:00:00Z`) : '-');

function idemKey() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function field(label, input, hint = null) {
  const id = `pv-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : '');
}

function requestCard(r, reload) {
  const parts = [
    h('h3', { class: 'pv-title' }, `${r.ref} · ${t(`privacy.kind.${r.kind}`)}`),
    h('p', { class: 'pv-hint' }, t('privacy.requests.meta', { status: t(`privacy.status.${r.status}`), date: formatDate(r.createdAt), due: dayText(r.dueOn) })),
  ];
  if (r.text) parts.push(h('p', { class: 'pv-hint' }, r.text));
  if (r.status === 'answered' || r.status === 'refused') {
    parts.push(h('p', { class: 'pv-hint' }, h('strong', {}, t(r.status === 'refused' ? 'privacy.requests.refusedTitle' : 'privacy.requests.answerTitle'))));
    if (r.refusedReason) parts.push(h('p', { class: 'pv-hint' }, t(`privacy.reason.${r.refusedReason}`)));
    if (r.answer) parts.push(h('p', { class: 'pv-hint' }, r.answer));
  }
  if (OPEN.includes(r.status)) {
    const message = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
    const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.requests.withdraw'));
    button.addEventListener('click', async () => {
      button.setAttribute('aria-busy', 'true');
      try {
        await api(`/privacy/requests/${encodeURIComponent(r.id)}/withdraw`, { method: 'POST', body: { version: r.version } });
        await reload();
      } catch (err) {
        button.removeAttribute('aria-busy');
        message.textContent = errorText(err);
        message.hidden = false;
      }
    });
    parts.push(message, h('div', { class: 'pv-actions' }, button));
  }
  return h('li', { class: 'pv-panel' }, ...parts);
}

export async function render(box) {
  const draw = async (fresh) => {
    const data = await privacyMe(fresh);
    const mine = Array.isArray(data.requests) ? data.requests : [];
    const days = data.requestDays || 30;
    const access = data.accessDays || days;
    const kind = h('select', {}, ...KINDS.map((k) => h('option', { value: k }, t(`privacy.kind.${k}`))));
    const explain = h('p', { class: 'field__hint', 'aria-live': 'polite' }, t(`privacy.kindHelp.${KINDS[0]}`));
    kind.addEventListener('change', () => { explain.textContent = t(`privacy.kindHelp.${kind.value}`); });
    const text = h('textarea', { rows: '5', maxlength: '3000' });
    const error = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
    const done = h('p', { class: 'pv-hint', role: 'status', hidden: true });
    let key = idemKey();
    const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, t('privacy.requests.send'));
    const form = h('form', { class: 'pv-panel' },
      h('h2', { class: 'pv-title' }, t('privacy.requests.title')),
      h('p', { class: 'pv-hint' }, access < days ? t('privacy.requests.introAccess', { days, access }) : t('privacy.requests.intro', { days })),
      h('p', { class: 'pv-hint' }, t('privacy.requests.noChange')),
      field(t('privacy.requests.kind'), kind), explain,
      field(t('privacy.requests.text'), text, t('privacy.requests.textHint')),
      error, done, h('div', { class: 'pv-actions' }, submit));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      submit.setAttribute('aria-busy', 'true');
      try {
        const out = await api('/privacy/requests', { method: 'POST', body: { kind: kind.value, text: text.value, idemKey: key } });
        key = idemKey();
        await draw(true);
        const note = box.querySelector('[role="status"]');
        if (note) {
          note.textContent = t('privacy.requests.sent', { ref: out.request.ref });
          note.hidden = false;
        }
      } catch (err) {
        submit.removeAttribute('aria-busy');
        error.textContent = errorText(err);
        error.hidden = false;
      }
    });
    box.replaceChildren(form,
      h('h2', { class: 'pv-title' }, t('privacy.requests.mine')),
      mine.length ? h('ul', { class: 'pv-views', role: 'list' }, ...mine.map((r) => requestCard(r, () => draw(true)))) : h('p', { class: 'pv-empty' }, t('privacy.requests.none')));
  };
  await draw(false);
}
