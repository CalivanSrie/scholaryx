import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { qrSvg } from '../core/qr.js';
import { acError } from './activities-common.js';

const state = { shown: false, timer: 0, lock: null };

async function keepAwake() {
  try {
    if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !state.lock) state.lock = await navigator.wakeLock.request('screen');
  } catch {
    state.lock = null;
  }
}

async function letSleep() {
  try {
    if (state.lock) await state.lock.release();
  } catch {
    state.lock = null;
  }
  state.lock = null;
}

async function draw(say) {
  const box = $('#ac-code-box');
  const note = $('#ac-code-note');
  try {
    const data = await api('/activities/me/code', { background: true });
    if (!state.shown) return;
    box.replaceChildren(qrSvg(data.token, { label: t('activities.codeLabel') }));
    box.hidden = false;
    note.textContent = t('activities.codeRefresh', { n: data.codeSeconds });
    note.hidden = false;
    clearTimeout(state.timer);
    if (state.shown) {
      const wait = Math.max(2000, Math.min(data.codeSeconds * 1000, Date.parse(data.expiresAt) - Date.now() - 2000));
      state.timer = setTimeout(() => draw(say), wait);
    }
  } catch (err) {
    if (!state.shown) return;
    say(acError(err));
    hide();
  }
}

function hide() {
  state.shown = false;
  clearTimeout(state.timer);
  letSleep();
  $('#ac-code-box').hidden = true;
  $('#ac-code-box').replaceChildren();
  $('#ac-code-note').hidden = true;
  const actions = $('#ac-code-actions');
  const show = h('button', { type: 'button', class: 'btn btn--primary' }, t('activities.codeShow'));
  show.addEventListener('click', () => start(actions));
  actions.replaceChildren(show);
}

let say = () => {};

async function start(actions) {
  state.shown = true;
  const stop = h('button', { type: 'button', class: 'btn btn--outline' }, t('activities.codeHide'));
  stop.addEventListener('click', hide);
  actions.replaceChildren(stop);
  await keepAwake();
  await draw(say);
}

export function showCode(options) {
  say = options.say;
  hide();
  document.addEventListener('visibilitychange', () => {
    if (!state.shown) return;
    if (document.visibilityState === 'visible') {
      keepAwake();
      draw(say);
    } else {
      clearTimeout(state.timer);
    }
  });
}
