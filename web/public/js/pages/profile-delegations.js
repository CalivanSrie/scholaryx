import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const ERRORS = {
  not_allowed: 'workflow.delegate.error.notAllowed',
  too_many_delegations: 'workflow.delegate.error.tooMany',
  sign_in_again: 'proof.signInAgain',
};
const FIELD_ERRORS = { to: 'workflow.delegate.error.to', startsAt: 'workflow.delegate.error.dates', endsAt: 'workflow.delegate.error.dates' };
const TO_ERRORS = { self: 'workflow.delegate.error.self', not_allowed: 'workflow.delegate.error.unknown', no_shared_duty: 'workflow.delegate.error.noShared' };
const fieldError = (key, code) => t(code === 'too_long' ? 'workflow.delegate.error.tooLong' : (key === 'to' && TO_ERRORS[code]) || FIELD_ERRORS[key]);
const errorFor = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

const dayInput = (offset) => {
  const d = new Date(Date.now() + offset * 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const startOf = (value) => new Date(`${value}T00:00:00`).toISOString();
const endOf = (value) => new Date(`${value}T23:59:59`).toISOString();

export async function setUpDelegations(panel) {
  if (!panel) return;
  let data;
  try {
    data = await api('/me/delegations', { redirectOn401: false });
  } catch {
    panel.remove();
    return;
  }
  if (!data.canDelegate && !data.received.length) {
    panel.remove();
    return;
  }
  render(panel, data);
}

async function reload(panel) {
  try {
    render(panel, await api('/me/delegations'));
  } catch (err) {
    toast(errorFor(err), { tone: 'error' });
  }
}

function line(d, kind, panel) {
  const person = kind === 'given' ? d.to : d.from;
  const dates = `${formatDate(d.startsAt)} – ${formatDate(d.endsAt)}`;
  const end = kind === 'given' ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('workflow.delegate.end')) : null;
  if (end) {
    end.addEventListener('click', async () => {
      if (!(await confirmBox(t('workflow.delegate.endConfirm', { name: person ? person.name : '' }), {
        danger: true, title: t('workflow.delegate.endTitle'), confirmLabel: t('workflow.delegate.end'), cancelLabel: t('workflow.delegate.keep'),
      }))) return;
      end.setAttribute('aria-busy', 'true');
      try {
        await api(`/me/delegations/${encodeURIComponent(d.id)}/delete`, { method: 'POST', body: {} });
        toast(t('workflow.delegate.ended'));
        await reload(panel);
      } catch (err) {
        toast(errorFor(err), { tone: 'error' });
      } finally {
        end.removeAttribute('aria-busy');
      }
    });
  }
  return h('li', { class: 'delegation' },
    h('div', { class: 'delegation__body' },
      h('strong', {}, t(kind === 'given' ? 'workflow.delegate.toName' : 'workflow.delegate.fromName', { name: person ? person.name : '' })),
      h('small', {}, `${dates} · ${t(d.active ? 'workflow.delegate.active' : 'workflow.delegate.upcoming')}`),
      d.note ? h('small', { class: 'delegation__note' }, d.note) : null),
    end);
}

function render(panel, data) {
  const parts = [
    h('h2', { class: 'delegations__title', id: 'delegations-title' }, t('workflow.delegate.title')),
    h('p', { class: 'delegations__intro' }, t('workflow.delegate.intro')),
  ];
  if (data.given.length) parts.push(h('ul', { class: 'delegations__list', 'aria-label': t('workflow.delegate.given') }, data.given.map((d) => line(d, 'given', panel))));
  if (data.received.length) {
    parts.push(h('h3', { class: 'delegations__sub' }, t('workflow.delegate.received')),
      h('ul', { class: 'delegations__list' }, data.received.map((d) => line(d, 'received', panel))));
  }
  if (data.canDelegate) parts.push(form(panel));
  panel.setAttribute('aria-labelledby', 'delegations-title');
  panel.replaceChildren(...parts);
  panel.hidden = false;
}

function form(panel) {
  const input = (id, attrs) => h('input', { class: 'field__input', id, ...attrs });
  const to = input('dg-to', { autocomplete: 'off', spellcheck: 'false', maxlength: 200 });
  const from = input('dg-from', { type: 'date', value: dayInput(0) });
  const until = input('dg-until', { type: 'date', value: dayInput(7) });
  const note = input('dg-note', { maxlength: 300, autocomplete: 'off' });
  const errorOf = (id) => h('p', { class: 'field__error', id: `${id}-error`, hidden: true });
  const field = (id, key, el, hint) => h('div', { class: 'field' },
    h('label', { class: 'field__label', for: id }, t(key)), el, hint ? h('p', { class: 'field__hint' }, t(hint)) : null, errorOf(id));
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('workflow.delegate.save'));
  const el = h('form', { class: 'delegations__form', novalidate: true },
    h('h3', { class: 'delegations__sub' }, t('workflow.delegate.new')),
    field('dg-to', 'workflow.delegate.to', to, 'workflow.delegate.toHint'),
    h('div', { class: 'delegations__dates' }, field('dg-from', 'workflow.delegate.from', from), field('dg-until', 'workflow.delegate.until', until)),
    field('dg-note', 'workflow.delegate.note', note),
    formError,
    save);
  const ids = { to: 'dg-to', startsAt: 'dg-from', endsAt: 'dg-until' };
  el.addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    Object.values(ids).forEach((id) => { el.querySelector(`#${id}-error`).hidden = true; });
    if (!to.value.trim() || !from.value || !until.value) {
      const missing = !to.value.trim() ? 'to' : 'endsAt';
      const box = el.querySelector(`#${ids[missing]}-error`);
      box.textContent = t(FIELD_ERRORS[missing]);
      box.hidden = false;
      return;
    }
    save.setAttribute('aria-busy', 'true');
    try {
      const body = { to: to.value.trim(), startsAt: startOf(from.value), endsAt: endOf(until.value), note: note.value.trim() };
      await withProof((proof) => api('/me/delegations', { method: 'POST', body: { ...body, ...proof } }));
      toast(t('workflow.delegate.saved'));
      await reload(panel);
    } catch (err) {
      if (err.code === 'cancelled') return;
      const fields = (err.code === 'invalid_fields' && err.data && err.data.fields) || null;
      if (fields) {
        for (const [key, code] of Object.entries(fields)) {
          const box = ids[key] ? el.querySelector(`#${ids[key]}-error`) : null;
          if (!box) continue;
          box.textContent = fieldError(key, code);
          box.hidden = false;
        }
        const wrong = Object.keys(ids).find((key) => fields[key]);
        if (wrong) el.querySelector(`#${ids[wrong]}`).focus();
      } else {
        formError.textContent = errorFor(err);
        formError.hidden = false;
      }
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  return el;
}
