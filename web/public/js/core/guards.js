// Two things that keep work from being lost:
//  1. Sessions that end after a while without use (staff, admins): someone actually working keeps the
//     session alive, and someone who walked away gets a warning two minutes before it ends.
//  2. Forms with changes that were not saved yet: leaving the page asks first.
import { api, lastContact } from './api.js';
import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { stopPhoneNotices } from './app-shell.js';

const WARN_BEFORE = 2 * 60 * 1000;
const KEEP_ALIVE_EVERY = 4 * 60 * 1000;

/** @param {number} idleMinutes  from GET /api/me (0 = this role is never signed out for idling) */
export function watchIdle(idleMinutes) {
  const idle = Number(idleMinutes) * 60 * 1000;
  if (!idle || idle <= WARN_BEFORE) return;
  let lastActive = Date.now();
  let dialog = null;
  let pinging = false;

  // Real use of the page (typing, clicking, scrolling) counts, not only calls to the server: someone
  // writing a long announcement is working. Reaching the server now and then tells it so.
  const onActivity = () => {
    lastActive = Date.now();
    if (!dialog && !pinging && Date.now() - lastContact > KEEP_ALIVE_EVERY) {
      pinging = true;
      api('/me', { redirectOn401: false }).catch(() => {}).finally(() => { pinging = false; });
    }
  };
  for (const type of ['keydown', 'pointerdown', 'input', 'wheel', 'touchstart']) {
    window.addEventListener(type, onActivity, { passive: true, capture: true });
  }

  // The server measures idle time from the last call it received (lastContact).
  setInterval(() => {
    const left = idle - (Date.now() - lastContact);
    if (left <= 0) {
      if (dialog) dialog.close();
      import('./session-end.js').then((m) => m.signInAgain({ code: 'idle_timeout' }));
      return;
    }
    if (left > WARN_BEFORE) return;
    if (!dialog) {
      // Used the page lately but the server has not heard: tell it, no warning needed.
      if (Date.now() - lastActive < KEEP_ALIVE_EVERY) {
        if (!pinging) {
          pinging = true;
          api('/me', { redirectOn401: false }).catch(() => {}).finally(() => { pinging = false; });
        }
        return;
      }
      dialog = warn(() => { dialog = null; lastActive = Date.now(); });
    }
    dialog.tick(left);
  }, 1000);
}

let released = false;
export const letGo = () => { released = true; };

function warn(onStay) {
  const left = h('strong', {}, '');
  const stay = h('button', { type: 'submit', class: 'btn btn--primary' }, t('idle.stay'));
  const leave = h('button', { type: 'button', class: 'btn btn--outline' }, t('idle.signOut'));
  const box = h('dialog', { class: 'sheet sheet--confirm', role: 'alertdialog', 'aria-labelledby': 'idle-title', 'aria-describedby': 'idle-text' },
    h('form', { method: 'dialog', class: 'sheet__body' },
      h('div', { class: 'confirm__head' },
        h('span', { class: 'confirm__icon', 'aria-hidden': 'true' }, icon('clock')),
        h('h2', { class: 'sheet__title', id: 'idle-title' }, t('idle.title'))),
      h('p', { class: 'sheet__intro', id: 'idle-text', 'aria-live': 'polite' }, t('idle.text'), ' ', left),
      h('div', { class: 'sheet__actions' }, leave, stay)));
  stay.addEventListener('click', async () => {
    await api('/me', { redirectOn401: true }).catch(() => {});
    onStay();
  });
  leave.addEventListener('click', async () => {
    await stopPhoneNotices();
    await api('/auth/logout', { method: 'POST', body: {}, redirectOn401: false }).catch(() => {});
    import('./session-end.js').then((m) => m.signedOut()).catch(() => location.replace('/login'));
  });
  box.addEventListener('close', () => { box.remove(); onStay(); });
  document.body.append(box);
  box.showModal();
  stay.focus();
  return {
    close: () => box.close(),
    tick(ms) {
      const s = Math.max(0, Math.ceil(ms / 1000));
      left.textContent = t('idle.left', { time: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` });
    },
  };
}

/**
 * Asks before leaving a page with form changes that were not saved. A <form method="post">, and any other
 * form with a long text box or editor in it, counts: typing marks it changed. Sending it keeps it changed
 * until the server accepts it (scx:sent from core/api.js); a refused send leaves it changed.
 */
export function guardUnsaved(root = document) {
  const dirty = new Set();
  const sending = new Set();
  const watched = (form) => form && !form.hasAttribute('data-no-guard') && !form.matches('[method="dialog"], [method="get"], [role="search"]')
    && (form.matches('[method="post"]') || Boolean(form.querySelector('textarea, [contenteditable="true"], [contenteditable=""]')));
  root.addEventListener('input', (e) => {
    if (e.target.type === 'file') return; // pictures and files are sent the moment they are picked
    const form = e.target.closest && e.target.closest('form');
    if (watched(form)) dirty.add(form);
  }, true);
  root.addEventListener('submit', (e) => {
    if (!dirty.has(e.target)) return;
    dirty.delete(e.target);
    sending.add(e.target);
  }, true);
  root.addEventListener('reset', (e) => { dirty.delete(e.target); sending.delete(e.target); }, true);
  document.addEventListener('scx:sent', (e) => {
    if (e.detail && e.detail.ok) {
      for (const form of sending) dirty.delete(form);
      sending.clear();
      return;
    }
    for (const form of sending) dirty.add(form);
    sending.clear();
  });
  window.addEventListener('beforeunload', (e) => {
    if (released) return;
    for (const form of dirty) if (!form.isConnected) dirty.delete(form);
    if (!dirty.size) return;
    e.preventDefault();
    e.returnValue = ''; // older browsers show their own "leave site?" box only with this
  });
}
