import { api } from '../core/api.js';
import { h, icon, mailHref } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';

let seq = 0;

const PHONE_SHAPES = [/^\+[1-9]\d{7,14}$/, /^0\d{8,9}$/];
const EMAIL = /^[^\s@<>"',;:()[\]\\]{1,64}@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]{2,}$/;

const phoneProblem = (value) => {
  const raw = value.trim();
  if (!raw) return 'reqcontact.phoneRequired';
  const compact = raw.replace(/[\s().-]/g, '');
  return raw.length <= 60 && compact.length <= 20 && PHONE_SHAPES.some((re) => re.test(compact)) ? '' : 'reqcontact.phoneInvalid';
};

const emailProblem = (value) => {
  const raw = value.trim();
  if (!raw) return 'reqcontact.emailRequired';
  return raw.length <= 254 && !raw.includes('..') && EMAIL.test(raw) ? '' : 'reqcontact.emailInvalid';
};

let defaults = null;
const loadDefaults = () => (defaults = defaults || api('/me/request-contact', { redirectOn401: false }).catch(() => ({ email: '', phone: '' })));

export function contactSteps(item, more = []) {
  const steps = [
    t('reqcontact.step1', { name: pick(item.title) }),
    t('reqcontact.step2'),
    t('reqcontact.step3'),
    ...more,
    t('reqcontact.step4'),
  ];
  return h('div', { class: 'rc-head' },
    h('p', { class: 'rc-head__date' }, icon('calendar'), h('span', {}, t('reqcontact.today', { date: formatDate(new Date()) }))),
    h('ol', { class: 'rc-steps', 'aria-label': t('reqcontact.stepsLabel') },
      steps.map((text, i) => h('li', { class: 'rc-steps__item' },
        h('span', { class: 'rc-steps__num', 'aria-hidden': 'true' }, String(i + 1)), h('span', {}, text)))),
  );
}

export function contactFields(item, { steps = [] } = {}) {
  const id = `rc${++seq}`;
  const phone = h('input', { class: 'field__input', id: `${id}-phone`, type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 40, 'aria-describedby': `${id}-phone-err ${id}-phone-hint`, 'aria-required': 'true' });
  const email = h('input', { class: 'field__input', id: `${id}-email`, type: 'email', inputmode: 'email', autocomplete: 'email', maxlength: 254, 'aria-describedby': `${id}-email-err ${id}-email-hint`, 'aria-required': 'true' });
  const phoneError = h('p', { class: 'field__error', id: `${id}-phone-err`, role: 'alert', hidden: true });
  const emailError = h('p', { class: 'field__error', id: `${id}-email-err`, role: 'alert', hidden: true });
  const show = (box, input, key) => {
    box.textContent = key ? t(key) : '';
    box.hidden = !key;
    if (key) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };
  const el = h('div', { class: 'rc' },
    contactSteps(item, steps),
    h('div', { class: 'field' },
      h('label', { class: 'field__label', for: `${id}-phone` }, t('reqcontact.phone'), h('span', { class: 'field__req', 'aria-hidden': 'true' }, ' *')),
      phone,
      h('p', { class: 'field__hint', id: `${id}-phone-hint` }, t('reqcontact.phoneHint')),
      phoneError),
    h('div', { class: 'field' },
      h('label', { class: 'field__label', for: `${id}-email` }, t('reqcontact.email'), h('span', { class: 'field__req', 'aria-hidden': 'true' }, ' *')),
      email,
      h('p', { class: 'field__hint', id: `${id}-email-hint` }, t('reqcontact.emailHint')),
      emailError),
  );
  loadDefaults().then((d) => {
    if (!email.value) email.value = d.email || '';
    if (!phone.value) phone.value = d.phone || '';
  });
  const mark = (pk, ek) => {
    show(phoneError, phone, pk);
    show(emailError, email, ek);
    if (pk) phone.focus();
    else if (ek) email.focus();
    return !pk && !ek;
  };
  return {
    el,
    read: () => (mark(phoneProblem(phone.value), emailProblem(email.value)) ? { phone: phone.value.trim(), email: email.value.trim() } : null),
    showErrors: (fields) => {
      if (!fields || (!fields.contactPhone && !fields.contactEmail)) return false;
      mark(
        fields.contactPhone ? (fields.contactPhone === 'required' ? 'reqcontact.phoneRequired' : 'reqcontact.phoneInvalid') : '',
        fields.contactEmail ? (fields.contactEmail === 'required' ? 'reqcontact.emailRequired' : 'reqcontact.emailInvalid') : '',
      );
      return true;
    },
  };
}

export function openContactDialog(item, { confirmLabel, onConfirm }) {
  const fields = contactFields(item);
  const confirm = h('button', { type: 'submit', class: 'btn btn--primary' }, confirmLabel);
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('files.cancel'));
  const busy = (on) => {
    if (on) confirm.setAttribute('aria-busy', 'true');
    else confirm.removeAttribute('aria-busy');
  };
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'rc-title' },
    h('form', { method: 'dialog', class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'rc-title' }, t('reqcontact.title', { name: pick(item.title) })),
      h('p', { class: 'sheet__intro' }, t('reqcontact.intro')),
      fields.el,
      h('div', { class: 'sheet__actions' }, cancel, confirm)));
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (confirm.getAttribute('aria-busy') === 'true') event.preventDefault();
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const contact = fields.read();
    if (!contact) return;
    busy(true);
    try {
      if (await onConfirm(contact, fields)) dialog.close();
    } finally {
      busy(false);
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function contactBox(url) {
  const body = h('div', { class: 'rc-view__body', 'aria-live': 'polite' });
  const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('eye'), h('span', {}, t('reqcontact.show')));
  button.addEventListener('click', async () => {
    button.setAttribute('aria-busy', 'true');
    try {
      const { contact } = await api(url);
      button.remove();
      body.replaceChildren(contact
        ? h('dl', { class: 'rc-view__list' },
          h('dt', {}, t('reqcontact.phone')), h('dd', {}, h('a', { href: `tel:${contact.phone}` }, contact.phone)),
          h('dt', {}, t('reqcontact.email')), h('dd', {}, h('a', { href: mailHref(contact.email) }, contact.email)))
        : h('p', { class: 'rc-view__none' }, t('reqcontact.none')));
    } catch (err) {
      body.replaceChildren(h('p', { class: 'field__error', role: 'alert' }, errorText(err)));
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  return h('section', { class: 'rc-view' },
    h('p', { class: 'details__heading' }, icon('phone'), h('span', {}, t('reqcontact.heading'))),
    button,
    body);
}
