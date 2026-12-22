// "Two-step sign-in" on the account page: turn it on with an authenticator app (QR code),
// keep the one-time backup codes, make new ones, or turn it off (only where not required).
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText, attemptsText } from '../core/errors.js';
import { qrSvg } from '../core/qr.js';
import { proofForm, proofErrorText } from './proof-form.js';

const codeError = (err) => (err.code === 'wrong_code' ? t('twofactor.error.wrong')
  : err.code === 'too_many_attempts' ? attemptsText(err) : errorText(err));

/**
 * @param {HTMLElement} panel
 * @param {{ mustSetUp?: boolean }} opts mustSetUp: nothing else works until it is on
 */
export async function renderTwoFactor(panel, { mustSetUp = false } = {}) {
  let state;
  try {
    state = await api('/me/2fa');
  } catch {
    return; // this database cannot store it
  }
  panel.hidden = false;
  const title = h('h2', { class: 'tf-panel__title', id: 'tf-title' }, t('twofactor.title'));
  const body = h('div', { class: 'tf-panel__body' });
  panel.replaceChildren(title, body);
  if (mustSetUp) {
    panel.scrollIntoView({ block: 'start' });
  }

  const draw = () => {
    if (state.enabled) {
      const fresh = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('twofactor.newBackup'));
      fresh.addEventListener('click', () => askCode(t('twofactor.newBackupAsk'), async (code) => {
        const { backupCodes } = await api('/me/2fa/backup-codes', { method: 'POST', body: { code } });
        showBackup(backupCodes, () => {
          state.backupLeft = backupCodes.length;
          draw();
        });
      }));
      const off = state.required ? null : h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('twofactor.turnOff'));
      if (off) {
        off.addEventListener('click', () => askCode(t('twofactor.turnOffAsk'), async (code) => {
          await api('/me/2fa/disable', { method: 'POST', body: { code } });
          toast(t('twofactor.turnedOff'));
          state = await api('/me/2fa');
          draw();
        }));
      }
      body.replaceChildren(...[
        h('p', { class: 'tf-on' }, icon('check'), h('span', {}, t('twofactor.isOn'))),
        h('p', { class: 'field__hint' }, t('twofactor.backupLeft', { count: state.backupLeft })),
        state.backupLeft <= 3 ? h('p', { class: 'tf-warn', role: 'note' }, t('twofactor.backupLow')) : null,
        h('div', { class: 'tf-actions' }, fresh, off),
        state.required ? h('p', { class: 'field__hint' }, t('twofactor.requiredNote')) : null,
      ].filter(Boolean));
      return;
    }
    const start = h('button', { type: 'button', class: 'btn btn--primary' }, t('twofactor.setUp'));
    start.addEventListener('click', setUp);
    body.replaceChildren(...[
      mustSetUp ? h('p', { class: 'password__required', role: 'alert' }, t('twofactor.mustSetUp')) : null,
      h('p', { class: 'tf-intro' }, t('twofactor.intro')),
      start,
    ].filter(Boolean));
  };

  async function setUp() {
    try {
      showSetup(await api('/me/2fa/setup', { method: 'POST', body: {} }));
    } catch (err) {
      if (err.code === 'proof_needed') {
        body.replaceChildren(proofForm({
          how: err.data && err.data.detail,
          onCancel: draw,
          run: async (proof) => showSetup(await api('/me/2fa/setup', { method: 'POST', body: proof })),
        }));
        return;
      }
      toast(err.code === 'storage_key_missing' ? t('twofactor.error.storage') : proofErrorText(err), { tone: 'error' });
    }
  }

  function showSetup(s) {
    const input = h('input', { class: 'field__input code-input', id: 'tf-enable', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6 });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const confirm = h('button', { type: 'submit', class: 'btn btn--primary' }, t('twofactor.turnOn'));
    const form = h('form', { class: 'tf-setup', novalidate: true },
      h('ol', { class: 'tf-steps' },
        h('li', {}, t('twofactor.step1')),
        h('li', {}, t('twofactor.step2')),
        h('li', {}, t('twofactor.step3'))),
      h('div', { class: 'tf-qr' }, qrSvg(s.otpauth, { label: t('twofactor.qrLabel') })),
      h('details', { class: 'tf-manual' },
        h('summary', {}, t('twofactor.manual')),
        h('code', { class: 'tf-secret' }, s.secret.replace(/(.{4})/g, '$1 ').trim()),
        h('a', { class: 'link', href: s.otpauth }, t('twofactor.openApp'))),
      h('div', { class: 'field' },
        h('label', { class: 'field__label', for: 'tf-enable' }, t('twofactor.code')), input),
      error,
      confirm,
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      confirm.setAttribute('aria-busy', 'true');
      try {
        const { backupCodes } = await api('/me/2fa/enable', { method: 'POST', body: { code: input.value.trim() } });
        showBackup(backupCodes, () => location.reload());
      } catch (err) {
        error.textContent = codeError(err);
        error.hidden = false;
        input.select();
      } finally {
        confirm.removeAttribute('aria-busy');
      }
    });
    body.replaceChildren(form);
    input.focus();
  }

  /** The backup codes, shown once, with copy and save. */
  function showBackup(codes, onDone) {
    const text = `${t('twofactor.backupFileTitle')}\n\n${codes.join('\n')}\n`;
    const copy = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admin.copy'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(codes.join('\n'));
        toast(t('admin.copied'));
      } catch {
        toast(t('admin.copyFailed'), { tone: 'error' });
      }
    });
    const save = h('a', {
      class: 'btn btn--outline btn--sm',
      href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })),
      download: 'scholaryx-backup-codes.txt',
    }, t('twofactor.save'));
    const done = h('button', { type: 'button', class: 'btn btn--primary' }, t('twofactor.saved'));
    done.addEventListener('click', () => {
      URL.revokeObjectURL(save.href);
      onDone();
    });
    body.replaceChildren(
      h('p', { class: 'tf-on' }, icon('check'), h('span', {}, t('twofactor.isOn'))),
      h('p', { class: 'tf-warn', role: 'note' }, t('twofactor.backupOnce')),
      h('ul', { class: 'tf-codes' }, codes.map((c) => h('li', {}, h('code', {}, c)))),
      h('div', { class: 'tf-actions' }, copy, save),
      done,
    );
  }

  /** Asks for a current code before a sensitive change. */
  function askCode(question, run) {
    const input = h('input', { class: 'field__input code-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 12, 'aria-label': t('twofactor.code') });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const go = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('twofactor.verify'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: draw }, t('files.cancel'));
    const form = h('form', { class: 'tf-setup', novalidate: true }, h('p', {}, question), input, error, h('div', { class: 'tf-actions' }, cancel, go));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      if (!input.value.trim()) {
        input.focus();
        return;
      }
      // Busy while sending: a second Enter would make (and show) a second set of backup codes.
      go.setAttribute('aria-busy', 'true');
      try {
        await run(input.value.trim());
      } catch (err) {
        error.textContent = codeError(err);
        error.hidden = false;
        input.select();
      } finally {
        go.removeAttribute('aria-busy');
      }
    });
    body.replaceChildren(form);
    input.focus();
  }

  draw();
}
