// Teachers asked to sign a request: who, why (advisor / course teacher / staff reason), their answer,
// and whether it still holds. Plus the pop-up to choose who to ask, built from the class timetable.
// Used by the student's tracking page, the submit pop-up, the staff page and the teacher's page.
import { api } from '../core/api.js';
import { h, icon, debounce } from '../core/dom.js';
import { facultyLine } from '../core/faculty.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';

const STATUS_ICON = { waiting: 'clock', signed: 'check', declined: 'x' };
const DAY_KEYS = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** "จ 09:00–12:00 EN-301, พ 13:00–16:00" */
export function scheduleText(schedule) {
  return (schedule || []).map((m) => `${t(`day.${DAY_KEYS[m.day]}`)} ${m.start}–${m.end}${m.room ? ` ${m.room}` : ''}`).join(', ');
}

/** Why a teacher was asked, in plain words. */
export function relationText(s) {
  if (s.relation === 'advisor') return t('sign.rel.advisor');
  if (s.relation === 'course' && s.course) return t('sign.rel.course', { code: s.course.code, name: s.course.name || '', section: s.course.section });
  if (s.relation === 'staff') return t('sign.rel.staff', { reason: s.reason || '' });
  return '';
}

/**
 * @param {object[]} signers from the server (request.signers)
 * @param {{ canRemove?: (s) => boolean, onRemove?: (s) => void, title?: boolean }} options
 */
export function signerList(signers, { canRemove = () => false, onRemove, title = true } = {}) {
  if (!signers || !signers.length) return null;
  return h('div', { class: 'signers' },
    title ? h('p', { class: 'signers__title' }, t('sign.title')) : null,
    h('ul', { class: 'signers__list' },
      signers.map((s) => {
        const warn = s.status !== 'waiting' && (s.sealOk === false || s.filesChanged || s.answersChanged)
          ? h('p', { class: 'signer__warn', role: 'note' }, icon('alert'),
            h('span', {}, t(s.sealOk === false ? 'sign.broken' : s.filesChanged ? 'sign.filesChanged' : 'sign.answersChanged')))
          : null;
        const remove = canRemove(s)
          ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => onRemove(s) }, t('sign.remove'))
          : null;
        const why = relationText(s);
        return h('li', { class: `signer signer--${s.status}` },
          h('span', { class: 'signer__icon' }, icon(STATUS_ICON[s.status] || 'clock')),
          h('div', { class: 'signer__body' },
            h('p', { class: 'signer__name' }, s.name, s.faculty ? h('small', {}, s.faculty) : null),
            why ? h('p', { class: 'signer__why' }, why) : null,
            h('p', { class: 'signer__state' },
              t(`sign.state.${s.status}`),
              s.at ? ` · ${formatDateTime(s.at)}` : ` · ${t('sign.askedBy', { name: s.addedByName || '' })}`),
            s.beforeKeyChange ? h('p', { class: 'signer__why' }, t('sign.beforeKeyChange')) : null,
            s.note ? h('p', { class: 'signer__note' }, s.note) : null,
            warn,
          ),
          remove,
        );
      }),
    ),
  );
}

/**
 * Pop-up to choose who should sign, from the timetable: the advisor and the teachers of each class.
 * Staff also get a search for any other teacher, which needs a written reason.
 * @param {{ optionsUrl: string, staff?: { faculty: string } | null, exclude?: string[],
 *           onPick: (choice: { teacher, relation, sectionId?, course?, reason? }) => void }} opts
 */
export function openSignerPicker({ optionsUrl, staff = null, exclude = [], onPick }) {
  const body = h('div', { class: 'picker' }, h('p', { class: 'picker__loading' }, t('common.loading')));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('files.cancel'));
  const dialog = h('dialog', { class: 'sheet sheet--tall', 'aria-labelledby': 'picker-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'picker-title' }, t('sign.pickTitle')),
      h('p', { class: 'sheet__intro' }, t(staff ? 'sign.pickIntroStaff' : 'sign.pickIntro')),
      body,
      h('div', { class: 'sheet__actions' }, cancel),
    ),
  );
  const choose = (choice) => {
    dialog.close();
    onPick(choice);
  };
  const teacherButton = (teacher, choice) => h('button', {
    type: 'button',
    class: 'teacher-option',
    disabled: exclude.includes(teacher.id),
    onclick: () => choose({ teacher, ...choice }),
  }, icon('user'), h('span', {},
    h('strong', {}, teacher.name),
    h('small', {}, ...facultyLine([teacher.department], teacher)),
    exclude.includes(teacher.id) ? h('small', {}, t('sign.alreadyAsked')) : null,
  ));

  async function load() {
    let o;
    try {
      o = await api(optionsUrl);
    } catch {
      body.replaceChildren(h('p', { class: 'teacher-results__empty' }, t('common.error')));
      return;
    }
    const parts = [];
    if (o.advisor) {
      parts.push(h('section', { class: 'picker__group' },
        h('h3', { class: 'picker__heading' }, t('sign.rel.advisor')),
        teacherButton(o.advisor, { relation: 'advisor' })));
    }
    if (o.courses.length) {
      parts.push(h('section', { class: 'picker__group' },
        h('h3', { class: 'picker__heading' }, t('sign.myClasses', { term: o.term })),
        o.courses.map((c) => h('div', { class: 'picker__course' },
          h('p', { class: 'picker__course-title' }, `${c.code} ${c.name}`, h('small', {}, ` · ${t('sign.section', { section: c.section })}`)),
          h('p', { class: 'picker__course-time' }, scheduleText(c.schedule)),
          c.teachers.map((teacher) => teacherButton(teacher, {
            relation: 'course', sectionId: c.sectionId, course: { code: c.code, name: c.name, section: c.section },
          })),
        ))));
    }
    if (!parts.length) parts.push(h('p', { class: 'teacher-results__empty' }, t(staff ? 'sign.noOptionsStaff' : 'sign.noOptions')));
    if (staff) parts.push(otherTeacher());
    body.replaceChildren(...parts);
  }

  /** Staff: any teacher, by name, department or course, with a reason. */
  function otherTeacher() {
    const search = h('input', { class: 'field__input', type: 'search', maxlength: 80, autocomplete: 'off', placeholder: t('sign.searchTeacher'), 'aria-label': t('sign.searchTeacher') });
    const reason = h('input', { class: 'field__input', maxlength: 300, placeholder: t('sign.reasonPlaceholder'), 'aria-label': t('sign.reason') });
    const reasonError = h('p', { class: 'field__error', hidden: true }, t('sign.reasonNeeded'));
    const results = h('ul', { class: 'teacher-results', 'aria-live': 'polite' });
    const run = async () => {
      const q = encodeURIComponent(search.value.trim());
      const { teachers } = await api(`/teachers?q=${q}&faculty=${encodeURIComponent(staff.faculty || '')}`);
      results.replaceChildren(...(teachers.length ? teachers.map((teacher) => h('li', {},
        h('button', {
          type: 'button',
          class: 'teacher-option',
          disabled: exclude.includes(teacher.id),
          onclick: () => {
            if (reason.value.trim().length < 5) {
              reasonError.hidden = false;
              reason.focus();
              return;
            }
            choose({ teacher, relation: 'staff', reason: reason.value.trim() });
          },
        }, icon('user'), h('span', {},
          h('strong', {}, teacher.name, teacher.sameFaculty ? h('em', { class: 'same-faculty' }, ` ${t('sign.sameFaculty')}`) : null),
          h('small', {}, [teacher.department, teacher.faculties.join(', ')].filter(Boolean).join(' · ')),
          (teacher.matchedCourses.length ? teacher.matchedCourses : teacher.courses).length
            ? h('small', {}, (teacher.matchedCourses.length ? teacher.matchedCourses : teacher.courses).slice(0, 4).map((c) => c.code).join(', '))
            : null,
        )),
      )) : [h('li', { class: 'teacher-results__empty' }, t('sign.noTeacher'))]));
    };
    search.addEventListener('input', debounce(run));
    run();
    return h('section', { class: 'picker__group picker__group--other' },
      h('h3', { class: 'picker__heading' }, t('sign.otherTeacher')),
      h('p', { class: 'field__hint' }, t('sign.otherTeacherHint')),
      reason, reasonError, search, results);
  }

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  load();
}

/** Plain-words message for a signing problem reported by the server. */
export function signErrorKey(code) {
  return {
    not_a_teacher: 'sign.error.notTeacher',
    not_related: 'sign.error.notRelated',
    no_longer_related: 'sign.error.noLonger',
    already_tagged: 'sign.error.already',
    too_many_signers: 'sign.error.tooMany',
    signer_is_owner: 'sign.error.owner',
    already_answered: 'sign.error.answered',
    not_your_tag: 'sign.error.notYours',
    request_closed: 'sign.error.closed',
    request_locked: 'sign.error.closed',
    nothing_to_sign: 'sign.error.nothing',
    try_again: 'sign.error.tryAgain',
    waiting_for_signature: 'sign.block.waiting',
    signature_declined: 'sign.block.declined',
    signature_broken: 'sign.block.broken',
    files_changed_after_signing: 'sign.block.filesChanged',
    answers_changed_after_signing: 'sign.block.answersChanged',
    request_changed: 'sign.error.changed',
    needs_advisor_signature: 'sign.block.needsAdvisor',
    needs_course_signature: 'sign.block.needsCourse',
  }[code] || '';
}
