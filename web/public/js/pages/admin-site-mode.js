import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const WORD = 'DEMO';
const ERRORS = {
  two_factor_needed: 'sitemode.error.two_factor_needed',
  confirm_needed: 'sitemode.error.confirm_needed',
  demo_not_available: 'sitemode.error.demo_not_available',
  already_in_mode: 'sitemode.error.already_in_mode',
  sign_in_again: 'proof.signInAgain',
};

export async function setUpSiteMode({ onChange } = {}) {
  const section = $('#site-mode');
  if (!section) return;
  let data;
  try {
    data = await api('/admin/site-mode', { background: true });
  } catch {
    section.remove();
    return;
  }
  const button = $('#site-mode-switch');
  const input = $('#site-mode-confirm');
  const note = $('#site-mode-note');
  $('#site-mode-now').textContent = t(data.mode === 'demo' ? 'sitemode.now.demo' : 'sitemode.now.real');
  $('#site-mode-facts').replaceChildren(
    h('li', {}, t('sitemode.fact.separate')),
    h('li', {}, t('sitemode.fact.locks')),
    h('li', {}, t('sitemode.fact.back'), ' ', h('code', {}, 'npm run site-mode -- real')),
    h('li', {}, t('sitemode.fact.signOut')),
  );
  $('#site-mode-confirm-label').textContent = t('sitemode.confirmType', { word: WORD });
  const blocked = !data.twoFactor ? 'sitemode.error.two_factor_needed' : !data.demo.available ? 'sitemode.error.demo_not_available' : '';
  note.textContent = blocked ? t(blocked) : '';
  note.hidden = !blocked;
  $('#site-mode-confirm-field').hidden = Boolean(blocked);
  const ready = () => !blocked && input.value.trim().toUpperCase() === WORD;
  input.addEventListener('input', () => { button.disabled = !ready(); });
  button.disabled = true;
  button.hidden = Boolean(blocked);
  button.addEventListener('click', async () => {
    if (!ready()) return;
    if (!(await confirmBox(t('sitemode.confirmText'), { title: t('sitemode.confirmTitle'), confirmLabel: t('sitemode.switch'), danger: true }))) return;
    const error = $('#site-mode-error');
    error.hidden = true;
    button.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api('/admin/site-mode', { method: 'POST', body: { mode: 'demo', confirm: WORD, ...proof } }));
      if (onChange) await Promise.resolve(onChange()).catch(() => {});
      toast(t('sitemode.switching'));
      setTimeout(() => location.assign('/login'), 2500);
    } catch (err) {
      if (err.code === 'cancelled') return;
      error.textContent = ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
      error.hidden = false;
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  section.hidden = false;
}
