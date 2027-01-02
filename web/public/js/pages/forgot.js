// FGT — "forgot password": ask for a link by email (/forgot), then set a new password from it (/reset?token=…).
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $ } from '../core/dom.js';
import { t, getLang } from '../core/i18n.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { errorText } from '../core/errors.js';
import { mountBotCheck } from '../core/bot-check.js';

const MIN = 10;

start(async () => {
  const resetting = location.pathname === '/reset';
  const inviting = location.pathname === '/invite';
  const titleKey = inviting ? 'invite.pageTitle' : resetting ? 'forgot.resetTitle' : 'forgot.pageTitle';
  const { branding } = await boot({ page: 'forgot', titleKey, withNav: false });
  renderLangSwitch($('#lang-switch'));

  // Without email the server sends /forgot to sign-in first; switched off since this page was sent: the same.
  if (!(branding.auth && branding.auth.passwordReset)) {
    location.replace('/login');
    return;
  }
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || new URLSearchParams(location.search).get('token') || '';
  if (inviting && !token) location.replace('/login');
  else if ((resetting || inviting) && token) setUpReset(token, inviting);
  else await setUpForgot(branding.auth.turnstile);
});

async function setUpForgot(siteKey) {
  const form = $('#forgot-form');
  const error = $('#forgot-error');
  const submit = $('#forgot-submit');
  form.hidden = false;
  const bot = await mountBotCheck($('#bot-check'), siteKey, getLang());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const identifier = $('#identifier').value.trim();
    if (!identifier) {
      error.textContent = t('forgot.missing');
      error.hidden = false;
      return;
    }
    if (siteKey && !(bot && bot.token())) {
      error.textContent = t('common.botCheck');
      error.hidden = false;
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    try {
      await api('/auth/forgot', { method: 'POST', body: { identifier, ...(bot ? { turnstile: bot.token() } : {}) } });
      if (bot) $('#bot-check').hidden = true;
      // The same message whether or not the account exists.
      $('#forgot-done').hidden = false;
      submit.hidden = true;
    } catch (err) {
      // Offline, or too many tries (with how long to wait), or a general problem.
      error.textContent = errorText(err);
      error.hidden = false;
      if (bot) bot.reset(); // each answer works once
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
}

function setUpReset(token, inviting) {
  // The token stays out of the address bar and history once read.
  history.replaceState(null, '', inviting ? '/invite' : '/reset');
  if (inviting) {
    $('#reset-title').setAttribute('data-i18n', 'invite.pageTitle');
    $('#reset-title').textContent = t('invite.pageTitle');
    $('#invite-lead').hidden = false;
    $('#reset-again').hidden = true;
    $('#invite-back').hidden = false;
  }
  const form = $('#reset-form');
  const error = $('#reset-error');
  const submit = $('#reset-submit');
  form.hidden = false;
  const show = (text) => {
    error.textContent = text;
    error.hidden = false;
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const next = $('#pw-new').value;
    if (next.length < MIN) return show(t('password.error.too_short', { n: MIN }));
    if (next !== $('#pw-again').value) return show(t('password.error.mismatch'));
    submit.setAttribute('aria-busy', 'true');
    try {
      await api('/auth/reset', { method: 'POST', body: { token, password: next } });
      location.replace(`/login?reason=${inviting ? 'invited' : 'reset'}`);
    } catch (err) {
      if (err.code === 'weak_password') show(t(`password.error.${(err.data && err.data.detail) || 'too_short'}`, { n: MIN }));
      else if (err.code === 'reset_link_expired') show(t(inviting ? 'invite.expired' : 'forgot.expired'));
      else show(errorText(err));
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
}
