// LGN — sign-in screen
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, iconHref } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText, attemptsText } from '../core/errors.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { passkeySupported, signInWithPasskey, offerPasskey, passkeyErrorKey } from '../core/passkey.js';
import { showCodeStep } from '../components/two-factor-step.js';
import { demoTry } from '../components/demo-try.js';
import { inApp, offerServerChange } from '../core/app-shell.js';
import { backTo } from '../core/session-end.js';

const ERRORS = {
  invalid_credentials: 'login.error.invalid',
  account_disabled: 'login.error.disabled',
  demo_password_live: 'login.error.demoPassword',
  missing_fields: 'login.error.missing',
  app_sign_in_expired: 'sso.error.expired',
};

/** Too many wrong passwords says how long to wait; offline and other limits come from errorText. */
const loginErrorText = (err) => (err.code === 'too_many_attempts' ? attemptsText(err) : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const passkeyText = (err) => (err.code === 'sample_busy' ? errorText(err) : t(passkeyErrorKey(err)));

let next = backTo(new URLSearchParams(location.search).get('next'));
const sessionOver = ['idle', 'ended'].includes(new URLSearchParams(location.search).get('reason'));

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
    toggle.querySelector('use').setAttribute('href', iconHref(`${show ? 'eye-off' : 'eye'}`));
  });

  const asSomeoneElse = (go) => (value) => {
    if (sessionOver) next = '';
    return go(value);
  };
  const tryDemo = demoTry(branding, { onDone: asSomeoneElse(goHome), onTwoFactor: asSomeoneElse(codeStep) });
  $('#demo-empty-hint').hidden = !tryDemo;
  if (tryDemo) $('#demo-try-open').addEventListener('click', tryDemo);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const identifier = form.identifier.value.trim();
    if (tryDemo && !identifier && !password.value) {
      tryDemo();
      return;
    }
    const empty = [[form.identifier, identifier], [password, password.value]].filter(([, value]) => !value).map(([input]) => input);
    if (empty.length) {
      showError('login.error.missing', empty);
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
      showText(loginErrorText(err), err.code === 'invalid_credentials' ? [password, form.identifier] : []);
      submit.removeAttribute('aria-busy');
      submit.textContent = t('login.submit');
    }
  });

  function codeStep(res) {
    showCodeStep(form, { onDone: (home) => goHome(home), demoPass: res.demoPass === true });
  }

  function showError(key, wrong) {
    showText(t(key), wrong);
  }

  function showText(text, wrong = []) {
    errorBox.textContent = text;
    errorBox.hidden = false;
    unmark();
    for (const input of wrong) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'login-error');
    }
    if (wrong.length) wrong[0].focus();
  }

  function unmark() {
    for (const input of [form.identifier, password]) {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  }
  form.addEventListener('input', unmark);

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
      showText(passkeyText(err));
    } finally {
      passkeyBtn.removeAttribute('aria-busy');
      passkeyLabel.textContent = t('login.passkey');
    }
  });
  if (branding.auth.passkey && !inApp) offerPasskey({ onDone: () => goHome(), onError: (err) => showText(passkeyText(err)) });

  const appSignIn = branding.auth.ssoApp ? await import('../core/app-sign-in.js') : null;
  const goOutside = appSignIn && appSignIn.starter();
  $('#btn-university').addEventListener('click', () => {
    errorBox.hidden = true;
    if (goOutside) goOutside(next).catch(() => showError('sso.error.failed'));
    else if (branding.auth.sso) location.assign('/api/auth/sso');
    else toast(t('login.universityOff'));
  });

  // Only show the options the institution has turned on in the back office.
  passkeyBtn.hidden = !branding.auth.passkey;
  $('#btn-university').hidden = branding.auth.sso !== true && !goOutside;
  $('#login-or').hidden = !branding.auth.passkey && !branding.auth.sso && !goOutside;
  $('#forgot-row').hidden = !branding.auth.passwordReset;
  offerServerChange($('#server-row'), $('#change-server'));

  const params = new URLSearchParams(location.search);
  // Back from the university sign-in, which wants the code too.
  if (params.get('step') === '2fa') {
    history.replaceState(null, '', '/login');
    showCodeStep(form, { onDone: () => goHome() });
  }
  // Signed out for not being used for a while.
  if (params.get('reason') === 'idle' || params.get('reason') === 'ended') {
    showError(params.get('reason') === 'idle' ? 'login.idle' : 'login.ended');
    history.replaceState(null, '', next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  }
  // Just set a new password from the emailed link.
  if (params.get('reason') === 'reset' || params.get('reason') === 'invited') {
    toast(t(params.get('reason') === 'reset' ? 'forgot.done' : 'invite.done'));
    history.replaceState(null, '', '/login');
  }

  // Coming back from the university sign-in page with a problem: explain it, then tidy the address.
  const ssoResult = params.get('sso');
  if (ssoResult) {
    const known = ['off', 'failed', 'expired', 'cancelled', 'no_account', 'domain_not_allowed', 'account_disabled', 'account_conflict', 'privileged_account'];
    showError(`sso.error.${known.includes(ssoResult) ? ssoResult : 'failed'}`);
  }
  const appCode = params.get('signed-in');
  const leftForApp = location.hash.slice(1);
  if (ssoResult || appCode || params.has('app')) history.replaceState(null, '', '/login');
  if (appCode && goOutside) {
    submit.setAttribute('aria-busy', 'true');
    submit.textContent = t('login.submitting');
    appSignIn.finish(appCode).then((res) => {
      next = backTo(res.next);
      return res.twoFactor ? codeStep(res) : goHome(res.home);
    }).catch((err) => {
      showText(loginErrorText(err));
      submit.removeAttribute('aria-busy');
      submit.textContent = t('login.submit');
    });
  }
  if (params.get('app') === '1' && appSignIn && !inApp) {
    if (!ssoResult && appSignIn.isCode(leftForApp)) appSignIn.showWayBack(form, branding.auth.ssoApp, leftForApp);
    else {
      if (!ssoResult) showError('sso.error.expired');
      errorBox.after(...appSignIn.wayBack(branding.auth.ssoApp));
    }
  }
});

/** Each role has its own start page (student /home, teacher /teacher, staff /staff, admin /console). */
async function goHome(home) {
  let to = next || home;
  if (!to) to = await api('/me', { redirectOn401: false }).then((me) => me.home).catch(() => '');
  location.replace(to || '/home');
}
