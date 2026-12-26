// Contact pages (/contact, /qa, /feedback): the forms work without this file (a plain post and a "thank you"
// page). This only makes sending smoother: the message goes to the API in the background and the "thank you"
// appears in place, without leaving the page. Anything other than a clean "sent" (a field to fix, too many
// messages, no connection) falls back to the plain post, so the server shows the page with what to fix.
// Loaded late by core/lazy.js, which holds a form sent before this file arrives until the signal at the end.

import { mountBotCheck } from '../core/bot-check.js';

// The bot check, only on a page the server gave a site key (its box is in the form, so a plain post carries it too).
const bots = new Map();
for (const box of document.querySelectorAll('form .ct-bot[data-sitekey]')) {
  mountBotCheck(box, box.dataset.sitekey, box.dataset.lang).then((bot) => bot && bots.set(box.closest('form'), bot));
}

for (const form of document.querySelectorAll('form.ct-form[data-kind]')) {
  let busy = false;
  form.addEventListener('submit', async (event) => {
    if (busy || form.dataset.plain === '1') return;
    event.preventDefault();
    busy = true;
    const button = form.querySelector('.ct-send');
    const label = button && button.querySelector('span');
    const before = label ? label.textContent : '';
    if (button) button.setAttribute('aria-busy', 'true');
    if (label) label.textContent = form.dataset.sending || before;
    const body = Object.fromEntries(new FormData(form).entries());
    let ok = false;
    try {
      const res = await fetch(`/api/messages/${encodeURIComponent(form.dataset.kind)}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      ok = res.ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      // Let the server say what is wrong, on the page itself.
      form.dataset.plain = '1';
      form.submit();
      return;
    }
    showSent(form);
    if (bots.has(form)) bots.get(form).reset(); // each answer works once: a fresh one for the next message
    if (button) button.removeAttribute('aria-busy');
    if (label) label.textContent = before;
    busy = false;
  });
}

function showSent(form) {
  const box = document.createElement('div');
  box.className = 'ct-alert ct-alert--ok';
  box.setAttribute('role', 'status');
  box.tabIndex = -1;
  const text = document.createElement('div');
  const title = document.createElement('p');
  title.className = 'ct-alert__title';
  title.textContent = form.dataset.sentTitle || '';
  const more = document.createElement('p');
  more.textContent = form.dataset.sentText || '';
  text.append(title, more);
  box.append(text);
  // Earlier "please fix" boxes go; the form is emptied for another message.
  form.parentElement.querySelectorAll('.ct-alert').forEach((old) => old.remove());
  form.before(box);
  form.reset();
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  form.querySelectorAll('.ct-error').forEach((el) => el.remove());
  box.focus();
}

// The page asks the browser to scroll to a "thank you" or "please fix" box: give it the focus too.
const shown = document.querySelector('.ct-alert[tabindex="-1"]');
if (shown) shown.focus({ preventScroll: !location.hash });

const sheet = document.querySelector('#st-menu-toggle');
if (sheet) {
  addEventListener('pageshow', (event) => {
    if (event.persisted) sheet.checked = false;
  });
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !sheet.checked) return;
    sheet.checked = false;
    sheet.focus();
  });
}

document.dispatchEvent(new Event('scx:ready'));
