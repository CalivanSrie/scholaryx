import { h, icon } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { api } from '../core/api.js';
import { errorText } from '../core/errors.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { pickSearch, sectionChoice } from './pick-search.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { statusChip, checkText, actionText } from './registration-cart.js';
import { loadTerms, termPicker, termsNote } from './academics-ui.js';

const STATUSES = ['pending', 'applied', 'partly_applied', 'returned', 'rejected', 'withdrawn', 'stale'];
const PAGE = 50;

const field = (id, label, control) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), control);
const input = (id, extra = {}) => h('input', { class: 'field__input', id, autocomplete: 'off', ...extra });
const sectionExample = (termId) => (termId ? `${termId}|CS101|01` : '');
const sectionFinder = (id, termOf, target) => pickSearch({
  id,
  label: t('pick.findSection'),
  search: async (q) => (termOf() ? (await api(`/registration/sections?termId=${encodeURIComponent(termOf())}&q=${encodeURIComponent(q)}&limit=20`)).items : []),
  text: sectionChoice,
  onPick: (s) => {
    target.value = s.sectionId;
    target.dispatchEvent(new Event('input'));
  },
});

export function setUpRequests() {
  return async (box) => {
    const { terms, failed } = await loadTerms();
    const term = termPicker('rg-f-term', terms, '', { any: true });
    const status = h('select', { class: 'field__input', id: 'rg-f-status' }, h('option', { value: '' }, t('registration.office.allStatuses')), STATUSES.map((s) => h('option', { value: s }, t(`registration.status.${s}`))));
    const q = input('rg-f-q', { type: 'search', maxlength: '80' });
    const list = h('ul', { class: 'rg-list', 'aria-live': 'polite' });
    const counts = h('p', { class: 'rg-note' });
    let offset = 0;
    const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: true }, t('registration.office.more'));
    async function load(reset = true) {
      if (reset) offset = 0;
      const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (term.value.trim()) params.set('termId', term.value.trim());
      if (status.value) params.set('status', status.value);
      if (q.value.trim().length >= 2) params.set('q', q.value.trim());
      let out;
      try {
        out = await api(`/registration/office/requests?${params}`);
      } catch (err) {
        list.replaceChildren(h('li', { class: 'rg-note', role: 'alert' }, errorText(err)));
        return;
      }
      const rows = out.items.map((r) => h('li', { class: 'rg-row' },
        h('div', { class: 'rg-row__main' },
          h('strong', {}, r.student ? `${r.student.studentId} · ${r.student.name}` : t('registration.source.import')),
          h('span', {}, statusChip(r.status), ` ${r.termId} · ${t('registration.office.items', { n: r.count })} · ${t(`registration.source.${r.source}`)} · ${formatDateTime(r.createdAt)}`),
          r.exceptions.length ? h('span', { class: 'rg-row__meta' }, r.exceptions.map(checkText).join(', ')) : null),
        r.caseId ? h('div', { class: 'rg-row__actions' }, h('a', { class: 'btn btn--outline btn--sm', href: `/registration-office?case=${encodeURIComponent(r.caseId)}` }, t('registration.office.open'))) : null));
      if (reset) list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'empty' }, t('registration.office.empty'))]));
      else list.append(...rows);
      offset += out.items.length;
      more.hidden = offset >= out.total;
      counts.textContent = STATUSES.filter((s) => out.counts[s]).map((s) => `${t(`registration.status.${s}`)} ${out.counts[s]}`).join(' · ');
    }
    more.addEventListener('click', () => load(false));
    const apply = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('search'), h('span', {}, t('registration.office.filter')));
    apply.addEventListener('click', () => load(true));
    box.replaceChildren(
      h('div', { class: 'rg-filters' }, field('rg-f-term', t('registration.term.label'), term), field('rg-f-status', t('registration.office.status'), status), field('rg-f-q', t('registration.office.search'), q), apply),
      termsNote(failed) || '', counts, list, more);
    await load(true);
  };
}

export function setUpBehalf() {
  return async (box) => {
    const student = input('rg-b-student', { maxlength: '80' });
    const { terms, currentTermId, failed } = await loadTerms();
    const term = termPicker('rg-b-term', terms, currentTermId);
    const section = input('rg-b-section', { maxlength: '120', placeholder: sectionExample(currentTermId) });
    term.addEventListener('change', () => { section.placeholder = sectionExample(term.value.trim()); });
    const finder = sectionFinder('rg-b-find', () => term.value.trim(), section);
    const action = h('select', { class: 'field__input', id: 'rg-b-action' }, ['add', 'drop', 'withdraw', 'audit'].map((a) => h('option', { value: a }, actionText(a))));
    const result = h('p', { class: 'rg-note', 'aria-live': 'polite' });
    const send = h('button', { type: 'submit', class: 'btn btn--primary' }, icon('send'), h('span', {}, t('registration.behalf.send')));
    const form = h('form', { class: 'rg-card', novalidate: true },
      h('h2', { class: 'section-title' }, t('registration.behalf.title')),
      h('p', { class: 'rg-note' }, t('registration.behalf.intro')),
      field('rg-b-student', t('registration.behalf.student'), student), field('rg-b-term', t('registration.term.label'), term), termsNote(failed),
      finder, field('rg-b-section', t('registration.behalf.section'), section), field('rg-b-action', t('registration.col.action'), action),
      h('div', { class: 'rg-actions' }, send), result);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      send.setAttribute('aria-busy', 'true');
      try {
        await api('/registration/office/requests', { method: 'POST', body: { studentId: student.value.trim(), termId: term.value.trim(), items: [{ action: action.value, sectionId: section.value.trim() }] } });
        clearRefusal({ student, term, section });
        result.hidden = false;
        result.textContent = t('registration.behalf.sent');
      } catch (err) {
        showRefusal({ inputs: { studentId: student, termId: term, items: section }, err, box: result, text: (e) => (e && hasText(`registration.check.${e.code}`) ? checkText(e.code) : errorText(e)) });
      } finally {
        send.removeAttribute('aria-busy');
      }
    });
    box.replaceChildren(form);
  };
}

export function setUpWaitlists() {
  return async (box) => {
    const { currentTermId } = await loadTerms();
    const section = input('rg-w-section', { maxlength: '120', placeholder: sectionExample(currentTermId) });
    const finder = sectionFinder('rg-w-find', () => currentTermId, section);
    const reasonBox = input('rg-w-reason', { maxlength: '300' });
    const list = h('ul', { class: 'rg-list', 'aria-live': 'polite' });
    async function load() {
      let out;
      try {
        out = await api(`/registration/office/sections/${encodeURIComponent(section.value.trim())}/waitlist`);
      } catch (err) {
        list.replaceChildren(h('li', { class: 'rg-note', role: 'alert' }, errorText(err)));
        return;
      }
      render(out);
    }
    async function move(userId, to) {
      const reason = reasonBox.value;
      if (!reason.trim()) {
        toast(t('registration.waitlist.reasonNeeded'), { tone: 'error' });
        reasonBox.focus();
        return;
      }
      try {
        render(await api(`/registration/office/sections/${encodeURIComponent(section.value.trim())}/waitlist/move`, { method: 'POST', body: { userId, to, reason: reason.trim() } }));
        toast(t('registration.waitlist.moved'));
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      }
    }
    function render(out) {
      list.replaceChildren(...(out.items.length ? out.items.map((r) => h('li', { class: 'rg-row' },
        h('div', { class: 'rg-row__main' }, h('strong', {}, `${r.position}. ${r.studentId} · ${r.name}`), h('span', { class: 'rg-row__meta' }, formatDateTime(r.at))),
        h('div', { class: 'rg-row__actions' },
          h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => move(r.userId, 'first') }, t('registration.waitlist.first')),
          h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => move(r.userId, 'last') }, t('registration.waitlist.last')),
          h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => move(r.userId, 'remove') }, t('registration.waitlist.remove'))))) : [h('li', { class: 'rg-note' }, t('registration.waitlist.empty'))]));
    }
    const go = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('search'), h('span', {}, t('registration.waitlist.show')));
    go.addEventListener('click', load);
    box.replaceChildren(finder, h('div', { class: 'rg-filters' }, field('rg-w-section', t('registration.behalf.section'), section), go), field('rg-w-reason', t('registration.waitlist.reason'), reasonBox), list);
  };
}
