import { api, uploadFile } from '../core/api.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { openFileDialog, uploadErrorText } from './file-dialog.js';
import { openSignerPicker, signErrorKey } from './signers.js';
import { h, icon } from '../core/dom.js';
import { errorText } from '../core/errors.js';
import { formFill } from './form-fill.js';
import { contactFields, openContactDialog } from './request-contact.js';

const statusLink = () => ({ label: t('hub.viewStatus'), href: '/status' });

// Whether this account has a teacher to ask (GET /api/me → canAskTeacher: an advisor, or a class this term). Asked once.
let askable = null;
const canAskTeacher = () => (askable = askable || api('/me', { redirectOn401: false }).then((me) => Boolean(me && me.canAskTeacher), () => true));

function reportRequestError(err, dialog) {
  if (err.code !== 'already_requested') {
    toast(errorText(err), { tone: 'error' });
    return;
  }
  let line = dialog.querySelector('.sheet__already');
  if (!line) {
    const to = statusLink();
    line = h('p', { class: 'form-error sheet__already', role: 'alert' }, `${t('hub.already')} `, h('a', { href: to.href }, to.label));
    dialog.querySelector('.sheet__actions').before(line);
  }
}

/** Asks the university for a document it issues (no file needed). Returns true on success. */
export function sendRequest(item) {
  return new Promise((resolve) => {
    let sent = false;
    const dialog = openContactDialog(item, {
      confirmLabel: t('reqcontact.send'),
      onConfirm: async (contact, fields) => {
        try {
          await api('/requests', { method: 'POST', body: { itemId: item.id, contact } });
          sent = true;
          toast(t('hub.sent'), { action: statusLink() });
          return true;
        } catch (err) {
          if (err.code === 'invalid_fields' && fields.showErrors(err.data && err.data.fields)) return false;
          reportRequestError(err, dialog);
          return false;
        }
      },
    });
    dialog.addEventListener('close', () => resolve(sent));
  });
}

/** Uploads files to a request one by one. Returns how many failed (and shows why). */
export async function uploadAll(requestId, files) {
  let failed = 0;
  for (const file of files) {
    try {
      await uploadFile(`/requests/${encodeURIComponent(requestId)}/files`, file, 'student');
    } catch (err) {
      failed += 1;
      toast(`${file.name}: ${uploadErrorText(err)}`, { tone: 'error' });
    }
  }
  return failed;
}

/** Short words for a chosen signer: "อ.ก · CPE101/001" or "อ.ก · ที่ปรึกษา". */
const choiceLabel = (c) => `${c.teacher.name} · ${c.relation === 'advisor' ? t('sign.rel.advisorShort') : `${c.course.code}/${c.course.section}`}`;

/**
 * "Ask a teacher to sign" part of the submit pop-up, from the student's timetable.
 * When the document needs the advisor or a course teacher (item.signing), it says so and check() fails until chosen.
 */
function teacherChooser(item, canAsk) {
  const needs = item.signing || {};
  // Nobody to ask and no signature required: nothing of it is shown.
  if (!canAsk && !needs.advisor && !needs.course) return { el: null, chosen: [], check: () => true };
  const chosen = [];
  const chips = h('ul', { class: 'chosen-teachers', 'aria-live': 'polite' });
  const error = h('p', { class: 'field__error', role: 'alert', hidden: true });
  const draw = () => chips.replaceChildren(...chosen.map((c, i) => h('li', {},
    icon('pen'), h('span', {}, choiceLabel(c)),
    h('button', { type: 'button', class: 'chosen-teachers__remove', 'aria-label': t('sign.remove'), onclick: () => {
      chosen.splice(i, 1);
      draw();
    } }, icon('x')),
  )));
  const add = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('sign.addTeacher')));
  const fixed = (c) => !needs.advisor || c.relation !== 'course' || chosen.some((x) => x.relation === 'advisor');
  add.addEventListener('click', () => openSignerPicker({
    optionsUrl: '/me/signer-options',
    exclude: chosen.filter(fixed).map((c) => c.teacher.id),
    onPick: (choice) => {
      const at = chosen.findIndex((c) => c.teacher.id === choice.teacher.id);
      if (at >= 0) chosen[at] = choice;
      else if (chosen.length < 5) chosen.push(choice);
      error.hidden = true;
      draw();
    },
  }));
  const required = [needs.advisor ? t('sign.rel.advisor') : '', needs.course ? t('sign.rel.courseAny') : ''].filter(Boolean);
  const el = h('div', { class: 'field teacher-chooser' },
    h('p', { class: 'field__label' }, t(required.length ? 'sign.askRequired' : 'sign.askOptional')),
    h('p', { class: 'field__hint' }, required.length ? t('sign.needs', { list: required.join(', ') }) : t('sign.askHint')),
    chips,
    add,
    error,
  );
  const check = () => {
    const missing = [];
    if (needs.advisor && !chosen.some((c) => c.relation === 'advisor')) missing.push(t('sign.rel.advisor'));
    if (needs.course && !chosen.some((c) => c.relation === 'course')) missing.push(t('sign.rel.courseAny'));
    error.textContent = missing.length ? t('sign.needsChoose', { list: missing.join(', ') }) : '';
    error.hidden = !missing.length;
    return !missing.length;
  };
  return { el, chosen, check };
}

/** Asks each chosen teacher to sign the request. Returns how many failed (and shows why). */
export async function tagTeachers(requestId, choices) {
  let failed = 0;
  for (const c of choices) {
    try {
      await api(`/requests/${encodeURIComponent(requestId)}/signers`, {
        method: 'POST',
        body: { userId: c.teacher.id, relation: c.relation, ...(c.sectionId ? { sectionId: c.sectionId } : {}) },
      });
    } catch (err) {
      failed += 1;
      toast(`${c.teacher.name}: ${signErrorKey(err.code) ? t(signErrorKey(err.code)) : errorText(err)}`, { tone: 'error' });
    }
  }
  return failed;
}

/**
 * Submits a form. A file form asks for the filled-in file; an online form (item.fields) shows its questions
 * in the same window, and files are then optional (supporting documents).
 */
export async function submitForm(item, onDone) {
  const teachers = teacherChooser(item, await canAskTeacher());
  const online = Array.isArray(item.fields) && item.fields.length ? formFill(item.fields) : null;
  const contactPart = contactFields(item, { steps: [t(online ? 'form.fillButton' : 'files.submitIntro')] });
  const dialog = openFileDialog({
    extra: h('div', { class: 'form-fill-wrap' }, contactPart.el, online ? online.el : null, teachers.el),
    title: t(online ? 'form.fillTitle' : 'files.submitTitle', { name: pick(item.title) }),
    intro: online ? t('form.fillIntro') : '',
    requireFile: !online,
    extraFirst: true,
    precheck: () => [Boolean(contactPart.read()), !online || Boolean(online.read())].every(Boolean),
    confirmLabel: t('hub.submit'),
    onConfirm: async (files) => {
      const contact = contactPart.read();
      if (!contact) return false;
      const answers = online ? online.read() : undefined;
      if (online && !answers) return false;
      if (!teachers.check()) return false;
      let request;
      try {
        request = (await api('/requests', { method: 'POST', body: { itemId: item.id, contact, ...(online ? { answers } : {}) } })).request;
      } catch (err) {
        if (err.code === 'invalid_fields' && err.data && err.data.fields) {
          const contactShown = contactPart.showErrors(err.data.fields);
          if (online && !contactShown) online.showErrors(err.data.fields);
          return false;
        }
        reportRequestError(err, dialog);
        return false;
      }
      const failed = (await uploadAll(request.id, files)) + (await tagTeachers(request.id, teachers.chosen));
      if (failed) toast(t('files.sentButNotAll'), { tone: 'error', action: statusLink() });
      else toast(t('hub.sent'), { action: statusLink() });
      if (onDone) onDone();
      return true;
    },
  });
}
