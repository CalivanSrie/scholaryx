import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, hasText, langLabel, requiredLanguage, languageName } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const ERRORS = { all_units_only: 'workflow.flows.error.allUnits', sign_in_again: 'proof.signInAgain' };
const FIELD_CODES = ['required', 'unknown_role', 'unknown_permission'];
const errorFor = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const state = { data: null, onChange: () => {} };
const copy = (v) => JSON.parse(JSON.stringify(v));

export async function setUpFlows({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  const drop = () => {
    document.querySelectorAll('#admin-tabs [data-view="flows"]').forEach((el) => el.remove());
    $('#flows').remove();
  };
  const me = await api('/me');
  if (!(me.permissions || []).includes('workflow.manage')) return drop();
  try {
    state.data = await api('/admin/workflow/types');
  } catch {
    return drop();
  }
  if (!state.data.types.length) return drop();
  draw();
  $('#flows').hidden = false;
  return undefined;
}

async function refresh() {
  state.data = await api('/admin/workflow/types');
  draw();
}

const roleName = (id) => {
  const r = state.data.roles.find((x) => x.id === id);
  return r ? pick(r.name) || r.id : id;
};
const permissionName = (key) => {
  const p = state.data.permissions.find((x) => x.key === key);
  return p ? pick(p.name) : key;
};

const CONTEXT_NAMES = { advisor: 'workflow.approver.advisor' };
const contextName = (key) => {
  const name = CONTEXT_NAMES[key] || `workflow.context.${key}`;
  return hasText(name) ? t(name) : '';
};

function approverText(a) {
  if (!a) return t('workflow.approver.none');
  if (a.kind === 'role') return t('workflow.approver.role', { role: roleName(a.roleId) });
  if (a.kind === 'permission') return t('workflow.approver.permission', { name: permissionName(a.permission) });
  if (a.kind === 'context') return contextName(a.key) || t('workflow.approver.context', { key: a.key });
  return t('workflow.approver.advisor');
}

function draw() {
  $('#flow-list').replaceChildren(...state.data.types.map(row));
}

function row(x) {
  const chips = [
    h('span', { class: `status-tag role-chip${x.custom ? ' role-chip--staff' : ''}` }, t(x.custom ? 'workflow.flows.custom' : 'workflow.flows.default')),
  ];
  const steps = h('ol', { class: 'flow-steps' }, x.steps.map((s) => h('li', {},
    h('strong', {}, pick(s.name)),
    h('span', {}, ` · ${s.approvers.map(approverText).join(t('workflow.flows.or'))}`),
    s.slaHours ? h('span', { class: 'flow-steps__note' }, ` · ${t('workflow.flows.slaShort', { hours: s.slaHours })}`) : null,
    s.requireProof ? h('span', { class: 'flow-steps__note' }, ` · ${t('workflow.proofStep')}`) : null,
    s.onlyIf ? h('span', { class: 'flow-steps__note' }, ` · ${t('approvals.flow.onlyIf', { key: contextName(s.onlyIf) || s.onlyIf })}`) : null)));
  const actions = [];
  if (state.data.canEdit) {
    const edit = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('workflow.flows.edit')));
    edit.addEventListener('click', () => openEditor(x));
    actions.push(edit);
  }
  return h('li', { class: 'user-row flow-row' },
    h('div', { class: 'user-row__main' },
      h('p', { class: 'user-row__name' }, pick(x.name), ' ', h('code', { class: 'role-id' }, x.type), ...chips),
      steps,
      x.custom && x.updatedAt ? h('p', { class: 'user-row__meta' }, t('workflow.flows.updated', { who: x.updatedBy || '', at: formatDateTime(x.updatedAt) })) : null),
    actions.length ? h('div', { class: 'user-row__actions' }, actions) : null);
}

const blankApprover = () => ({ kind: 'role', roleId: (state.data.roles.find((r) => r.id === 'registrar') || state.data.roles[0] || {}).id || '', scope: 'case' });

function select(value, options, attrs = {}) {
  return h('select', { class: 'field__input', ...attrs }, options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
}

function approverFields(a, onChange, { allowNone = false, label }) {
  const box = h('div', { class: 'flow-approver' });
  const paint = () => {
    const kinds = [...(allowNone ? [['', t('workflow.approver.none')]] : []), ...state.data.kinds.map((k) => [k, t(`workflow.kind.${k}`)])];
    const kind = select(a ? a.kind : '', kinds, { 'aria-label': label });
    kind.addEventListener('change', () => {
      const k = kind.value;
      a = !k ? null : k === 'role' ? blankApprover() : k === 'permission' ? { kind: k, permission: state.data.permissions[0].key } : k === 'context' ? { kind: k, key: '' } : { kind: 'advisor' };
      onChange(a);
      paint();
    });
    let extra = null;
    if (a && a.kind === 'role') {
      extra = select(a.roleId, state.data.roles.map((r) => [r.id, pick(r.name) || r.id]), { 'aria-label': t('workflow.kind.role') });
      extra.addEventListener('change', () => { a.roleId = extra.value; onChange(a); });
    } else if (a && a.kind === 'permission') {
      extra = select(a.permission, state.data.permissions.map((p) => [p.key, pick(p.name)]), { 'aria-label': t('workflow.kind.permission') });
      extra.addEventListener('change', () => { a.permission = extra.value; onChange(a); });
    } else if (a && a.kind === 'context') {
      extra = h('input', { class: 'field__input', value: a.key || '', maxlength: 40, autocomplete: 'off', spellcheck: 'false', 'aria-label': t('workflow.flows.contextKey'), placeholder: t('workflow.flows.contextKey') });
      extra.addEventListener('input', () => { a.key = extra.value.trim(); onChange(a); });
    }
    box.replaceChildren(...[kind, extra].filter(Boolean));
  };
  paint();
  return box;
}

function freeId(steps) {
  for (let n = steps.length + 1; ; n += 1) if (!steps.some((s) => s.id === `step-${n}`)) return `step-${n}`;
}

function openEditor(x) {
  const steps = copy(x.steps);
  const list = h('ol', { class: 'flow-edit' });
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const errors = new Map();
  const limits = state.data.limits;

  const stepCard = (s, i) => {
    const input = (lang) => {
      const el = h('input', { class: 'field__input', id: `fl-${i}-${lang}`, value: s.name[lang] || '', maxlength: 120, autocomplete: 'off' });
      el.addEventListener('input', () => { s.name[lang] = el.value; });
      return h('div', { class: 'field', 'data-lang': lang }, h('label', { class: 'field__label', for: `fl-${i}-${lang}` }, langLabel(t('langpolish.name'), lang, { need: 'required' })), el);
    };
    const approvers = h('div', { class: 'flow-approvers' }, s.approvers.map((a, j) => {
      const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t('workflow.flows.removeApprover'), disabled: s.approvers.length < 2 }, icon('x'));
      remove.addEventListener('click', () => { s.approvers.splice(j, 1); paint(); });
      return h('div', { class: 'flow-approver-row' }, approverFields(a, (next) => { s.approvers[j] = next; }, { label: t('workflow.flows.approver') }), remove);
    }));
    const addApprover = h('button', { type: 'button', class: 'btn btn--soft btn--sm', disabled: s.approvers.length >= limits.approvers }, t('workflow.flows.addApprover'));
    addApprover.addEventListener('click', () => { s.approvers.push(blankApprover()); paint(); });
    const mode = select(s.mode, state.data.modes.map((m) => [m, t(`workflow.mode.${m}`)]), { id: `fl-${i}-mode` });
    mode.addEventListener('change', () => { s.mode = mode.value; });
    const sla = h('input', { class: 'field__input', id: `fl-${i}-sla`, type: 'number', inputmode: 'numeric', min: '0', max: String(limits.slaHours), step: '1', value: Number.isNaN(s.slaHours) ? '' : String(s.slaHours || 0) });
    sla.addEventListener('input', () => { s.slaHours = sla.validity && sla.validity.badInput ? Number.NaN : Number(sla.value); });
    const parallel = h('input', { type: 'checkbox', checked: s.parallel });
    parallel.addEventListener('change', () => { s.parallel = parallel.checked; });
    const proof = h('input', { type: 'checkbox', checked: Boolean(x.forceProof || s.requireProof), disabled: Boolean(x.forceProof) });
    proof.addEventListener('change', () => { s.requireProof = proof.checked; });
    const move = (by, key, ic) => {
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': t(key), disabled: i + by < 0 || i + by >= steps.length }, icon(ic));
      b.addEventListener('click', () => { steps.splice(i + by, 0, steps.splice(i, 1)[0]); paint(); });
      return b;
    };
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', disabled: steps.length < 2 }, t('workflow.flows.removeStep'));
    remove.addEventListener('click', () => { steps.splice(i, 1); paint(); });
    const error = errors.get(i);
    return h('li', { class: `flow-step${error ? ' flow-step--error' : ''}` },
      h('div', { class: 'flow-step__head' },
        h('h3', { class: 'flow-step__title' }, t('workflow.flows.stepNo', { n: i + 1 })),
        h('div', { class: 'flow-step__tools' }, move(-1, 'workflow.flows.moveUp', 'chevron-left'), move(1, 'workflow.flows.moveDown', 'chevron-right'), remove)),
      error ? h('p', { class: 'form-error', role: 'alert' }, error) : null,
      h('div', { class: 'field-grid' }, input('th'), input('en')),
      h('fieldset', { class: 'field flow-fieldset' },
        h('legend', { class: 'field__label' }, t('workflow.flows.approvers')),
        approvers,
        addApprover),
      h('div', { class: 'field-grid' },
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: `fl-${i}-mode` }, t('workflow.flows.mode')), mode),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: `fl-${i}-sla` }, t('workflow.flows.sla')), sla, h('p', { class: 'field__hint' }, t('workflow.flows.slaHint')))),
      h('fieldset', { class: 'field flow-fieldset' },
        h('legend', { class: 'field__label' }, t('workflow.flows.escalate')),
        approverFields(s.escalateTo, (next) => { s.escalateTo = next; }, { allowNone: true, label: t('workflow.flows.escalate') }),
        h('p', { class: 'field__hint' }, t('workflow.flows.escalateHint'))),
      h('label', { class: 'check' }, parallel, h('span', {}, t('workflow.flows.parallel'))),
      h('label', { class: 'check' }, proof, h('span', {}, t('workflow.flows.requireProof'))),
      x.forceProof ? h('p', { class: 'field__hint' }, t('workflow.flows.proofFixed')) : null);
  };

  const addStep = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('workflow.flows.addStep'));
  addStep.addEventListener('click', () => {
    steps.push({ id: freeId(steps), name: { en: '', th: '' }, approvers: [blankApprover()], mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: false });
    paint();
  });
  const paint = () => {
    list.replaceChildren(...steps.map(stepCard));
    addStep.disabled = steps.length >= limits.steps;
  };

  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('workflow.flows.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const reset = x.custom ? h('button', { type: 'button', class: 'btn btn--danger-soft' }, t('workflow.flows.reset')) : null;
  const form = h('form', { class: 'sheet__body', novalidate: true },
    h('h2', { class: 'sheet__title', id: 'fl-title' }, t('workflow.flows.editTitle', { name: pick(x.name) })),
    h('p', { class: 'sheet__intro' }, t('workflow.flows.editIntro')),
    list,
    addStep,
    h('p', { class: 'field__hint' }, t('workflow.flows.proofHint')),
    formError,
    h('div', { class: 'sheet__actions' }, reset, cancel, save));
  const dialog = h('dialog', { class: 'sheet sheet--flow', 'aria-labelledby': 'fl-title' }, form);

  const slaError = () => t('workflow.flows.error.sla', { max: limits.slaHours });
  const markSteps = () => {
    paint();
    if (!errors.size) return;
    formError.textContent = t('workflow.flows.error.check');
    formError.hidden = false;
  };

  const send = async (body, button) => {
    formError.hidden = true;
    errors.clear();
    (body.steps || []).forEach((s, i) => {
      if (!Number.isInteger(s.slaHours) || s.slaHours < 0 || s.slaHours > limits.slaHours) errors.set(i, slaError());
    });
    if (errors.size) {
      markSteps();
      return;
    }
    button.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api(`/admin/workflow/flows/${encodeURIComponent(x.type)}`, { method: 'POST', body: { ...body, ...proof } }));
      dialog.close();
      toast(t('workflow.flows.saved'));
      await Promise.all([refresh(), state.onChange()]);
    } catch (err) {
      if (err.code === 'cancelled') return;
      const fields = (err.code === 'invalid_fields' && err.data && err.data.fields) || null;
      if (fields) {
        for (const [key, code] of Object.entries(fields)) {
          const m = /^steps\.(\d+)/.exec(key);
          const text = key.endsWith('.slaHours') ? slaError() : t(`workflow.flows.error.${FIELD_CODES.includes(code) ? code : 'invalid'}`, { language: languageName(requiredLanguage()) });
          if (m) errors.set(Number(m[1]), text);
          else {
            formError.textContent = text;
            formError.hidden = false;
          }
        }
        markSteps();
      } else {
        formError.textContent = errorFor(err);
        formError.hidden = false;
      }
    } finally {
      button.removeAttribute('aria-busy');
    }
  };

  cancel.addEventListener('click', () => dialog.close());
  if (reset) {
    reset.addEventListener('click', async () => {
      if (!(await confirmBox(t('workflow.flows.resetConfirm', { name: pick(x.name) }), { danger: true, confirmLabel: t('workflow.flows.reset') }))) return;
      await send({ reset: true }, reset);
    });
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send({ steps }, save);
  });
  dialog.addEventListener('close', () => dialog.remove());
  paint();
  document.body.append(dialog);
  dialog.showModal();
}
