import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $ } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { errorText, attemptsText } from '../core/errors.js';

const WORDS = { real: 'REAL', reset: 'RESET' };
const ERRORS = {
  invalid_credentials: 'sitemode.page.wrong',
  missing_fields: 'login.error.missing',
  confirm_needed: 'sitemode.error.confirm_needed',
  already_in_mode: 'sitemode.error.already_in_mode',
  demo_not_prepared: 'sitemode.error.demo_not_prepared',
};

start(async () => {
  await boot({ page: 'site-mode', titleKey: 'sitemode.pageTitle', withNav: false });
  renderLangSwitch($('#lang-switch'));
  const form = $('#site-mode-form');
  const error = $('#site-mode-error');
  const submit = $('#site-mode-submit');
  const done = $('#site-mode-done');
  let state;
  try {
    state = await api('/site-mode', { redirectOn401: false });
  } catch (err) {
    showError(errorText(err));
    submit.disabled = true;
    return;
  }
  $('#site-mode-now').textContent = t(state.mode === 'demo' ? 'sitemode.now.demo' : 'sitemode.now.real');
  const real = form.querySelector('input[value="real"]');
  const reset = form.querySelector('input[value="reset"]');
  $('#choice-real').hidden = state.mode !== 'demo';
  $('#choice-reset').hidden = !state.demoPrepared;
  if (state.mode === 'demo') real.checked = true;
  else if (state.demoPrepared) reset.checked = true;
  if (!$('#choice-real').hidden || !$('#choice-reset').hidden) {
    $('#site-mode-actions').hidden = false;
  } else {
    form.querySelectorAll('.field, [data-i18n="sitemode.page.intro"]').forEach((el) => { el.hidden = true; });
    submit.hidden = true;
    $('#site-mode-now').textContent = `${t(state.mode === 'demo' ? 'sitemode.now.demo' : 'sitemode.now.real')} · ${t('sitemode.page.nothing')}`;
    return;
  }
  const chosen = () => (form.querySelector('input[name="action"]:checked') || {}).value || '';
  const label = () => {
    $('#confirm-label').textContent = t('sitemode.confirmType', { word: WORDS[chosen()] || '' });
  };
  form.querySelectorAll('input[name="action"]').forEach((r) => r.addEventListener('change', label));
  label();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const action = chosen();
    const body = {
      task: action,
      identifier: $('#identifier').value.trim(),
      password: $('#password').value,
      code: $('#code').value.trim(),
      confirm: $('#confirm').value.trim().toUpperCase(),
    };
    if (!action || !body.identifier || !body.password || !body.code) return showError(t('login.error.missing'));
    if (body.confirm !== WORDS[action]) return showError(t('sitemode.error.confirm_needed'));
    submit.setAttribute('aria-busy', 'true');
    try {
      await api('/site-mode', { method: 'POST', body, redirectOn401: false });
      $('#password').value = '';
      $('#code').value = '';
      submit.hidden = true;
      done.textContent = t(action === 'real' ? 'sitemode.page.doneReal' : 'sitemode.page.doneReset');
      done.hidden = false;
    } catch (err) {
      $('#password').value = '';
      $('#code').value = '';
      showError(err.code === 'too_many_attempts' ? attemptsText(err) : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });

  function showError(text) {
    error.textContent = text;
    error.hidden = false;
  }
});
