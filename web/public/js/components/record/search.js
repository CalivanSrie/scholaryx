import { h, icon, debounce } from '../../core/dom.js';
import { facultyLine } from '../../core/faculty.js';
import { api } from '../../core/api.js';
import { t } from '../../core/i18n.js';
import { errorText } from '../../core/errors.js';

const MIN = 2;

export function studentSearch() {
  const input = h('input', { type: 'search', class: 'field__input', id: 'rec-find', autocomplete: 'off', maxlength: 80, 'aria-describedby': 'rec-find-hint rec-find-count' });
  const list = h('ul', { class: 'rec-cards rec-find__list' });
  const count = h('p', { class: 'visually-hidden', id: 'rec-find-count', role: 'status' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  let latest = 0;

  const run = async () => {
    const q = input.value.trim();
    const mine = ++latest;
    error.hidden = true;
    if (q.length < MIN) {
      list.replaceChildren();
      count.textContent = '';
      return;
    }
    try {
      const { students } = await api(`/record-students?q=${encodeURIComponent(q)}`);
      if (mine !== latest) return;
      list.replaceChildren(...students.map((s) => h('li', { class: 'rec-card rec-card--link' },
        h('a', { class: 'rec-find__link', href: `/record?student=${encodeURIComponent(s.id)}` },
          h('span', { class: 'rec-find__name' }, s.name),
          h('span', { class: 'rec-find__meta' }, ...facultyLine([s.studentId], s)),
          icon('chevron-right')))));
      count.textContent = students.length ? t('recpage.findCount', { count: students.length }) : t('recpage.findNone');
      if (!students.length) list.replaceChildren(h('li', { class: 'rec-group__note' }, t('recpage.findNone')));
    } catch (err) {
      if (mine !== latest) return;
      list.replaceChildren();
      error.textContent = errorText(err);
      error.hidden = false;
    }
  };
  input.addEventListener('input', debounce(run, 300));

  return {
    focus: () => input.focus(),
    el: h('section', { class: 'rec-group rec-find', 'aria-labelledby': 'rec-find-title' },
      h('h2', { class: 'rec-group__title', id: 'rec-find-title' }, t('recpage.findTitle')),
      h('div', { class: 'field' },
        h('label', { class: 'field__label', for: 'rec-find' }, t('recpage.findLabel')),
        input,
        h('p', { class: 'field__hint', id: 'rec-find-hint' }, t('recpage.findHint'))),
      count, error, list),
  };
}
