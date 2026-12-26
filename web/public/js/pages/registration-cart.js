import { h, icon, debounce, redraw } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { api } from '../core/api.js';
import { errorText } from '../core/errors.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';

const DAYS = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export const checkText = (code) => {
  const base = String(code || '').split(':')[0];
  return hasText(`registration.check.${base}`) ? t(`registration.check.${base}`) : base;
};

const REVIEWED = new Set(['over_credit_limit', 'under_credit_minimum', 'probation_limit', 'missing_prerequisite', 'time_clash', 'exam_clash']);
const names = (list) => list.map((n) => pick(n)).filter(Boolean).join(' · ');

const creditsPart = (x) => (Number(x.credits) > 0 ? `${t('registration.col.credits')} ${x.credits}` : '');
export const statusChip = (status) => h('span', { class: `status-tag rg-chip rg-chip--${status}` }, t(`registration.status.${status}`));

export const actionText = (action) => t(`registration.action.${action}`);

const scheduleText = (list) => (list || []).map((m) => `${t(`registration.day.${DAYS[m.day] || 'mon'}`)} ${m.start}–${m.end}${m.room ? ` ${m.room}` : ''}`).join(', ');

function windowLine(name, w) {
  if (!w) return h('li', {}, `${t(`registration.window.${name}`)}: ${t('registration.window.none')}`);
  return h('li', {}, `${t(`registration.window.${name}`)}: ${formatDate(w.startsOn)} – ${formatDate(w.endsOn)} · `, h('strong', {}, w.open ? t('registration.window.open') : t('registration.window.closed')));
}

export function setUpRegister({ state, reload }) {
  async function saveCart(items) {
    const cart = state.data.cart;
    try {
      const out = await api('/registration/me/cart', { method: 'PUT', body: { termId: state.termId, version: cart ? cart.version : 0, items: items.map((x) => ({ action: x.action, sectionId: x.sectionId })) } });
      const more = items.length > cartItems().length;
      state.data.cart = out.cart;
      state.data.checks = out.checks;
      toast(t(more ? 'registration.cart.added' : 'registration.cart.removed'));
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
      await reload();
      return;
    }
    render(currentBox);
  }

  const cartItems = () => (state.data.cart ? state.data.cart.items : []);
  const addItem = (action, sectionId) => {
    if (cartItems().some((x) => x.sectionId === sectionId && x.action === action)) return;
    saveCart([...cartItems(), { action, sectionId }]);
  };

  async function waitlist(sectionId, join) {
    try {
      const out = await api('/registration/me/waitlist', { method: 'POST', body: { sectionId, join } });
      toast(join ? t('registration.waitlist.joined', { n: out.position }) : t('registration.waitlist.left'));
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
    await reload();
  }

  let kept = null;

  function searchBox() {
    if (kept && kept.termId === state.termId) return kept.el;
    const results = h('ul', { class: 'rg-list', 'aria-live': 'polite' });
    const input = h('input', { type: 'search', class: 'field__input', id: 'rg-search', maxlength: '40', autocomplete: 'off', placeholder: t('registration.search.placeholder') });
    const run = debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) {
        results.replaceChildren();
        return;
      }
      try {
        const out = await api(`/registration/sections?termId=${encodeURIComponent(state.termId)}&q=${encodeURIComponent(q)}&limit=20`);
        results.replaceChildren(...(out.items.length ? out.items.map(sectionRow) : [h('li', { class: 'rg-note' }, t('registration.search.none'))]));
      } catch (err) {
        results.replaceChildren(h('li', { class: 'rg-note', role: 'alert' }, errorText(err)));
      }
    }, 300);
    input.addEventListener('input', run);
    const el = h('section', { class: 'rg-card' },
      h('h2', { class: 'section-title' }, t('registration.search.title')),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'rg-search' }, t('registration.search.label')), input),
      results);
    kept = { termId: state.termId, el };
    return el;
  }

  function sectionRow(s) {
    const full = s.seats !== null && s.taken >= s.seats;
    const seats = s.seats === null ? t('registration.seats.open') : t('registration.seats.count', { taken: s.taken, seats: s.seats });
    const named = (label) => `${label} ${s.courseCode} ${t('registration.col.section')} ${s.section}`;
    const buttons = full
      ? [h('button', { type: 'button', class: 'btn btn--soft btn--sm', 'aria-label': named(t('registration.waitlist.join')), onclick: () => waitlist(s.sectionId, true) }, t('registration.waitlist.join'))]
      : [
        h('button', { type: 'button', class: 'btn btn--primary btn--sm', 'aria-label': named(t('registration.action.add')), onclick: () => addItem('add', s.sectionId) }, icon('check'), h('span', {}, t('registration.action.add'))),
        h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-label': named(t('registration.action.audit')), onclick: () => addItem('audit', s.sectionId) }, t('registration.action.audit')),
      ];
    return h('li', { class: 'rg-row' },
      h('div', { class: 'rg-row__main' },
        h('strong', {}, `${s.courseCode} · ${pick(s.name)}`),
        h('span', { class: 'rg-row__meta' }, [`${t('registration.col.section')} ${s.section}`, creditsPart(s), seats, s.waitlisted ? t('registration.seats.waiting', { n: s.waitlisted }) : ''].filter(Boolean).join(' · ')),
        s.schedule.length ? h('span', { class: 'rg-row__meta' }, scheduleText(s.schedule)) : null,
        s.teachers.length ? h('span', { class: 'rg-row__meta' }, s.teachers.join(', ')) : null),
      h('div', { class: 'rg-row__actions' }, buttons));
  }

  function cartBox() {
    const items = cartItems();
    const checks = state.data.checks || [];
    const list = items.map((x) => {
      const mine = checks.filter((c) => c.itemId === x.itemId);
      return h('li', { class: 'rg-row' },
        h('div', { class: 'rg-row__main' },
          h('strong', {}, `${actionText(x.action)} · ${x.courseCode || x.sectionId}`),
          creditsPart(x) ? h('span', { class: 'rg-row__meta' }, creditsPart(x)) : null,
          mine.length ? h('ul', { class: 'rg-checks' }, mine.map((c) => h('li', {}, icon('alert', 'icon--sm'), h('span', {}, checkText(c.code))))) : null),
        h('div', { class: 'rg-row__actions' }, h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': `remove:${x.sectionId}`, 'aria-label': `${t('registration.cart.remove')} ${actionText(x.action)} ${x.courseCode || x.sectionId}`, onclick: () => saveCart(items.filter((y) => y !== x)) }, icon('x'), h('span', {}, t('registration.cart.remove')))));
    });
    const general = checks.filter((c) => !c.itemId);
    const submit = h('button', { type: 'button', class: 'btn btn--primary' }, icon('send'), h('span', {}, t('registration.cart.submit')));
    submit.addEventListener('click', async () => {
      const cart = state.data.cart;
      submit.setAttribute('aria-busy', 'true');
      try {
        const out = await api('/registration/me/cart/submit', { method: 'POST', body: { termId: state.termId, version: cart.version, digest: cart.digest } });
        toast(out.full.length ? t('registration.cart.sentFull', { n: out.full.length }) : t('registration.cart.sent'));
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      } finally {
        submit.removeAttribute('aria-busy');
      }
      await reload();
    });
    return h('section', { class: 'rg-card' },
      h('h2', { class: 'section-title', id: 'rg-cart-title', tabindex: '-1' }, t('registration.cart.title')),
      items.length ? h('ul', { class: 'rg-list' }, list) : h('p', { class: 'rg-note' }, t('registration.cart.empty')),
      general.length ? h('ul', { class: 'rg-checks' }, general.map((c) => h('li', {}, icon('alert', 'icon--sm'), h('span', {}, checkText(c.code))))) : null,
      items.length && (state.data.reviewers || []).length && checks.some((c) => REVIEWED.has(String(c.code).split(':')[0])) ? h('p', { class: 'rg-note' }, t('registration.cart.reviewedBy', { who: names(state.data.reviewers) })) : null,
      items.length ? h('p', { class: 'rg-note' }, t('registration.cart.hint')) : null,
      items.length ? h('div', { class: 'rg-actions' }, submit) : null);
  }

  function enrolledBox() {
    const rows = state.data.enrolled.filter((r) => r.status !== 'withdrawn');
    if (!rows.length) return null;
    return h('section', { class: 'rg-card' },
      h('h2', { class: 'section-title' }, t('registration.enrolled.title')),
      h('ul', { class: 'rg-list' }, rows.map((r) => h('li', { class: 'rg-row' },
        h('div', { class: 'rg-row__main' },
          h('strong', {}, `${r.courseCode} · ${pick(r.courseName)}`),
          h('span', { class: 'rg-row__meta' }, `${t(`registration.enrolment.${r.status}`)}${r.waitlistPosition ? ` · ${t('registration.waitlist.position', { n: r.waitlistPosition })}` : ''}`)),
        h('div', { class: 'rg-row__actions' }, r.status === 'waitlisted'
          ? [h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': `leave:${r.sectionId}`, 'aria-label': `${t('registration.waitlist.leave')} ${r.courseCode}`, onclick: () => waitlist(r.sectionId, false) }, t('registration.waitlist.leave'))]
          : [
            h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': `drop:${r.sectionId}`, 'aria-label': `${t('registration.action.drop')} ${r.courseCode}`, onclick: () => addItem('drop', r.sectionId) }, t('registration.action.drop')),
            h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-focus': `withdraw:${r.sectionId}`, 'aria-label': `${t('registration.action.withdraw')} ${r.courseCode}`, onclick: () => addItem('withdraw', r.sectionId) }, t('registration.action.withdraw')),
          ])))));
  }

  async function act(path, done) {
    try {
      await api(path, { method: 'POST', body: {} });
      toast(done);
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
    await reload();
  }

  async function revise(id) {
    await act(`/registration/requests/${encodeURIComponent(id)}/revise`, t('registration.requests.revised'));
    const title = currentBox.querySelector('#rg-cart-title');
    if (title) title.focus();
  }

  function requestsBox() {
    const list = state.data.requests;
    if (!list.length) return null;
    const focus = new URLSearchParams(location.search).get('case');
    return h('section', { class: 'rg-card' },
      h('h2', { class: 'section-title' }, t('registration.requests.title')),
      h('ul', { class: 'rg-list' }, list.map((r) => {
        const offer = r.source === 'waitlist' && r.status === 'pending' && !r.caseId;
        const buttons = [];
        if (offer) buttons.push(h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: () => act(`/registration/requests/${encodeURIComponent(r.id)}/confirm`, t('registration.requests.confirmed')) }, t('registration.requests.confirm')));
        if (r.status === 'pending') buttons.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => act(`/registration/requests/${encodeURIComponent(r.id)}/withdraw`, t('registration.requests.withdrawn')) }, t('registration.requests.withdraw')));
        if (r.status === 'returned' && r.source !== 'import') buttons.push(h('button', { type: 'button', class: 'btn btn--primary btn--sm', 'data-focus': `revise:${r.id}`, onclick: () => revise(r.id) }, t('registration.requests.revise')));
        return h('li', { class: `rg-row${focus && focus === r.caseId ? ' rg-row--focus' : ''}` },
          h('div', { class: 'rg-row__main' },
            h('span', {}, statusChip(r.status), ' ', formatDateTime(r.createdAt)),
            offer && r.expiresAt ? h('span', { class: 'rg-row__meta' }, t('registration.requests.offerUntil', { at: formatDateTime(r.expiresAt) })) : null,
            r.note ? h('span', { class: 'rg-row__meta' }, `${t('registration.requests.reason')}: ${r.note}`) : null,
            h('ul', { class: 'rg-items' }, r.items.map((x) => h('li', {}, `${actionText(x.action)} ${x.courseCode}${x.result && x.result !== 'pending' ? ` · ${t(`registration.result.${x.result}`)}` : ''}${x.code ? ` (${checkText(x.code)})` : ''}`))),
            r.exceptions.length ? h('span', { class: 'rg-row__meta' }, `${r.reviewers ? t('registration.requests.exceptionsBy', { who: names(r.reviewers) }) : t('registration.requests.exceptions')}: ${r.exceptions.map(checkText).join(', ')}`) : null),
          h('div', { class: 'rg-row__actions' }, buttons));
      })));
  }

  function blocksBox() {
    const blocks = state.data.blocks;
    if (!blocks.length) return null;
    return h('div', { class: 'rg-alert', role: 'alert' }, h('strong', {}, t('registration.blocked')), h('ul', {}, blocks.map((b) => h('li', {}, checkText(b.code), b.link ? [' ', h('a', { href: b.link.href }, pick(b.link.label))] : null))));
  }

  let currentBox = null;
  function render(box) {
    currentBox = box;
    const w = state.data.windows;
    const parts = [
      h('ul', { class: 'rg-windows' }, windowLine('add', w.add), windowLine('drop', w.drop), windowLine('withdraw', w.withdraw)),
      blocksBox(),
      requestsBox(),
      cartBox(),
      searchBox(),
      enrolledBox(),
    ].filter(Boolean);
    const held = document.activeElement;
    redraw(box, () => box.replaceChildren(...parts), '#rg-cart-title');
    if (held && kept && kept.el.contains(held)) held.focus({ preventScroll: true });
  }

  return async (box) => {
    render(box);
  };
}
