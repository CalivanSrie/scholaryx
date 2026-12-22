// LGN — sign-in screen
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $ } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText, attemptsText } from '../core/errors.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { passkeySupported, signInWithPasskey, passkeyErrorKey } from '../core/passkey.js';
import { showCodeStep } from '../components/two-factor-step.js';
import { renderDemoTry } from '../components/demo-try.js';

const ERRORS = {
  invalid_credentials: 'login.error.invalid',
  account_disabled: 'login.error.disabled',
  demo_password_live: 'login.error.demoPassword',
  missing_fields: 'login.error.missing',
};

/** Too many wrong passwords says how long to wait; offline and other limits come from errorText. */
const loginErrorText = (err) => (err.code === 'too_many_attempts' ? attemptsText(err) : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

start(async () => {
  const { branding } = await boot({ page: 'login', titleKey: 'login.pageTitle', withNav: false });
  renderLangSwitch($('#lang-switch'));

  const form = $('#login-form');
  const errorBox = $('#login-error');
  const submit = $('#login-submit');

  // Show or hide the password
  const toggle = $('#toggle-password');
  const password = $('#password');
  toggle.setAttribute('aria-label', t('login.showPassword'));
  toggle.addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-label', t(show ? 'login.hidePassword' : 'login.showPassword'));
    toggle.querySelector('use').setAttribute('href', `/assets/icons.svg#${show ? 'eye-off' : 'eye'}`);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const identifier = form.identifier.value.trim();
    if (!identifier || !password.value) {
      showError('login.error.missing');
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    submit.textContent = t('login.submitting');
    try {
      const res = await api('/auth/login', { method: 'POST', body: { identifier, password: password.value }, redirectOn401: false });
      // Two-step sign-in on: the password was right, now the code from the app.
      if (res.twoFactor) return codeStep(res);
      goHome(res.home);
    } catch (err) {
      showText(loginErrorText(err));
      submit.removeAttribute('aria-busy');
      submit.textContent = t('login.submit');
    }
  });

  function codeStep(res) {
    const tryBox = $('#demo-try');
    if (tryBox) tryBox.hidden = true;
    showCodeStep(form, { onDone: (home) => goHome(home), demoPass: res.demoPass === true });
  }

  function showError(key) {
    showText(t(key));
  }

  function showText(text) {
    errorBox.textContent = text;
    errorBox.hidden = false;
  }

  // One button: the device picks fingerprint, face or PIN.
  const passkeyBtn = $('#btn-passkey');
  const passkeyLabel = $('#passkey-label');
  passkeyBtn.addEventListener('click', async () => {
    errorBox.hidden = true;
    if (!branding.auth.passkey) return toast(t('login.biometricOff'));
    if (!passkeySupported()) return showError('passkey.unsupported');
    passkeyBtn.setAttribute('aria-busy', 'true');
    passkeyLabel.textContent = t('passkey.waiting');
    try {
      await signInWithPasskey();
      goHome();
    } catch (err) {
      showError(passkeyErrorKey(err));
    } finally {
      passkeyBtn.removeAttribute('aria-busy');
      passkeyLabel.textContent = t('login.passkey');
    }
  });

  $('#btn-university').addEventListener('click', () => {
    if (branding.auth.sso) location.assign('/api/auth/sso');
    else toast(t('login.universityOff'));
  });

  // Only show the options the institution has turned on in the back office.
  passkeyBtn.hidden = !branding.auth.passkey;
  $('#btn-university').hidden = branding.auth.sso !== true; // shown only when the admin has it fully set up
  $('#login-or').hidden = !branding.auth.passkey && !branding.auth.sso;
  $('#forgot-row').hidden = !branding.auth.passwordReset;
  renderDemoTry(branding, { onError: showText, onDone: goHome, onTwoFactor: codeStep });

  const params = new URLSearchParams(location.search);
  // Back from the university sign-in, which wants the code too.
  if (params.get('step') === '2fa') {
    history.replaceState(null, '', '/login');
    showCodeStep(form, { onDone: () => goHome() });
  }
  // Signed out for not being used for a while.
  if (params.get('reason') === 'idle') {
    showError('login.idle');
    history.replaceState(null, '', '/login');
  }
  // Just set a new password from the emailed link.
  if (params.get('reason') === 'reset') {
    toast(t('forgot.done'));
    history.replaceState(null, '', '/login');
  }

  // Coming back from the university sign-in page with a problem: explain it, then tidy the address.
  const ssoResult = params.get('sso');
  if (ssoResult) {
    const known = ['off', 'failed', 'expired', 'cancelled', 'no_account', 'domain_not_allowed', 'account_disabled', 'account_conflict', 'privileged_account'];
    showError(`sso.error.${known.includes(ssoResult) ? ssoResult : 'failed'}`);
    history.replaceState(null, '', '/login');
  }
});

/** Each role has its own start page (student /home, teacher /teacher, staff /staff, admin /console). */
async function goHome(home) {
  let to = home;
  if (!to) to = await api('/me', { redirectOn401: false }).then((me) => me.home).catch(() => '');
  location.replace(to || '/home');
}
