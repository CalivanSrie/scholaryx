// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { confirmBox } from '../components/confirm.js';

const words = document.documentElement.dataset;
let agreed = null;

function questionFor(el) {
  if (!el) return '';
  if (el.id === 'btn-university') return words.leaveUniversity;
  let url;
  try {
    url = new URL(el.href, location.href);
  } catch {
    return '';
  }
  return /^https?:$/.test(url.protocol) && url.origin !== location.origin ? words.leave.replace('{host}', url.host) : '';
}

async function ask(event) {
  const middle = event.type === 'auxclick';
  if (middle && event.button !== 1) return;
  const el = event.target && event.target.closest ? event.target.closest('a[href], #btn-university') : null;
  const question = questionFor(el);
  if (!question) return;
  if (agreed === el) {
    agreed = null;
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  const { metaKey, shiftKey } = event;
  const ctrlKey = event.ctrlKey || middle;
  if (!(await confirmBox(question, { title: words.leaveTitle, confirmLabel: words.leaveGo, cancelLabel: words.leaveStay }))) return;
  agreed = el;
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey, metaKey, shiftKey }));
  agreed = null;
}

document.addEventListener('click', ask, true);
document.addEventListener('auxclick', ask, true);
