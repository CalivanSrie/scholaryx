import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { confirmSourceHold } from '../components/hold-notice.js';

const ERRORS = { feature_locked: 'features.error.feature_locked', sso_unreachable: 'features.error.sso_unreachable', sign_in_again: 'proof.signInAgain' };
const state = { data: null, wanted: {}, onChange: () => {} };

const byKey = (key) => state.data.features.find((f) => f.key === key);
const nameOf = (key) => (byKey(key) ? pick(byKey(key).name) : key);
const listText = (keys) => keys.map(nameOf).join(', ');

export async function setUpSystems({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  state.data = await api('/admin/features');
  render();
  $('#systems').hidden = false;
  $('#systems-save').addEventListener('click', save);
  return { on: (key) => Boolean(byKey(key) && byKey(key).on) };
}

const switchOf = (f) => (f.key in state.wanted ? state.wanted[f.key] : f.switch);

function effective(key, seen = new Set()) {
  const f = byKey(key);
  if (!f) return false;
  if (f.core) return true;
  if (f.locked || seen.has(key) || !switchOf(f)) return false;
  seen.add(key);
  return f.requires.every((k) => effective(k, seen));
}

function note(f) {
  if (f.core) return h('span', { class: 'systems__chip systems__chip--core' }, t('features.core'));
  if (f.locked) return h('span', { class: 'systems__chip systems__chip--locked' }, t('features.locked'));
  const missing = f.requires.filter((k) => !effective(k));
  if (switchOf(f) && missing.length) return h('span', { class: 'systems__chip' }, t('features.needs', { list: listText(missing) }));
  if (f.needsSetup && !(f.key in state.wanted)) return h('span', { class: 'systems__chip' }, t('features.needsSetup'));
  return null;
}

function row(f) {
  const id = `sys-${f.key}`;
  const fixed = state.data.canSwitchSignIn === false && (state.data.signInSystems || []).includes(f.key);
  const control = f.core || fixed ? null : h('label', { class: 'switch systems__switch' },
    h('input', {
      type: 'checkbox', id, checked: switchOf(f), disabled: f.locked, 'aria-describedby': `${id}-text`,
      onchange: (e) => {
        if (e.target.checked === f.switch) delete state.wanted[f.key];
        else state.wanted[f.key] = e.target.checked;
        render();
        document.getElementById(id).focus();
      },
    }),
    h('span', { class: 'switch__track', 'aria-hidden': 'true' }),
    h('span', { class: 'visually-hidden' }, pick(f.name)));
  return h('li', { class: `systems__row${effective(f.key) ? '' : ' systems__row--off'}` },
    h('div', { class: 'systems__text', id: `${id}-text` },
      h('p', { class: 'systems__name' }, pick(f.name)),
      h('p', { class: 'systems__desc' }, pick(f.description)),
      note(f)),
    control);
}

function render() {
  const groups = state.data.groups
    .map((g) => ({ g, list: state.data.features.filter((f) => f.group === g) }))
    .filter((x) => x.list.length);
  $('#systems-list').replaceChildren(...groups.map(({ g, list }) => h('section', { class: 'systems__group', 'aria-labelledby': `sys-group-${g}` },
    h('h3', { class: 'systems__group-title', id: `sys-group-${g}` }, t(`features.group.${g}`)),
    h('ul', { class: 'systems__list' }, list.map(row)))));
  const pending = Object.keys(state.wanted).length > 0;
  $('#systems-save').disabled = !pending;
  $('#systems-save').closest('.save-bar').classList.toggle('save-bar--pending', pending);
}

async function save() {
  const changes = { ...state.wanted };
  if (!Object.keys(changes).length) {
    toast(t('features.noChanges'));
    return;
  }
  const followers = state.data.features
    .filter((f) => !f.core && f.on && !(f.key in changes) && !effective(f.key))
    .map((f) => f.key);
  if (followers.length && !(await confirmBox(t('features.follow', { list: listText(followers) }), {
    title: t('features.followTitle'), confirmLabel: t('features.followConfirm'), danger: true,
  }))) return;
  if ((changes.sso === true || changes.dirSync === true) && !(await confirmSourceHold())) return;
  const button = $('#systems-save');
  const error = $('#systems-error');
  error.hidden = true;
  button.setAttribute('aria-busy', 'true');
  try {
    state.data = await withProof((proof) => api('/admin/features', { method: 'POST', body: { changes, ...proof } }));
    state.wanted = {};
    render();
    await state.onChange();
    toast(t('features.saved'));
    setTimeout(() => location.reload(), 1200);
  } catch (err) {
    if (err.code === 'cancelled') return;
    const text = ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
    error.textContent = err.code === 'sso_unreachable' && err.data && err.data.detail ? `${text} ${err.data.detail}` : text;
    error.hidden = false;
  } finally {
    button.removeAttribute('aria-busy');
  }
}
