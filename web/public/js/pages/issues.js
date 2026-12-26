import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { P, enc, fail, issError, btn, when, statusBadge, photoPicker, nameOf } from './issues-common.js';
import { detailView } from './issues-detail.js';
import { showRefusal } from '../core/field-errors.js';

const PAGE = 50;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

async function reportForm(box) {
  const options = await api('/issues/options');
  const category = h('select', { required: true }, ...options.categories.map((c) => h('option', { value: c.key }, nameOf(c.name))));
  const campus = options.campuses.length ? h('select', {}, h('option', { value: '' }, t('issues.noCampus')), ...options.campuses.map((c) => h('option', { value: c.id }, nameOf(c.name)))) : null;
  const building = h('input', { type: 'text', maxlength: '40', autocomplete: 'off' });
  const room = h('input', { type: 'text', maxlength: '40', autocomplete: 'off' });
  const place = h('input', { type: 'text', maxlength: '200', autocomplete: 'off' });
  const title = h('input', { type: 'text', maxlength: '120', required: true, autocomplete: 'off' });
  const description = h('textarea', { rows: '5', maxlength: '3000' });
  const left = h('p', { class: 'iss-hint', 'aria-live': 'polite' });
  const count = () => { left.textContent = t('issues.charsLeft', { n: String(3000 - description.value.length) }); };
  description.addEventListener('input', count);
  count();
  const anyPriority = () => Boolean((options.categories.find((c) => c.key === category.value) || {}).anyPriority);
  const priority = h('select', {}, ...PRIORITIES.map((p) => h('option', { value: p, selected: p === 'normal' }, t(`issues.priority.${p}`))));
  const urgent = h('input', { type: 'checkbox', id: 'iss-urgent' });
  const priorityField = field(t('issues.col.priority'), priority);
  const urgentField = h('label', { class: 'iss-check' }, urgent, ' ', t('issues.urgent'));
  const syncPriority = () => {
    const any = anyPriority();
    priorityField.hidden = !any;
    urgentField.hidden = any;
  };
  category.addEventListener('change', syncPriority);
  syncPriority();
  const picker = photoPicker({ max: 5, onChange() {} });
  const error = h('p', { class: 'iss-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'iss-form' }, h('h2', { class: 'iss-title' }, t('issues.newTitle')), h('p', { class: 'iss-hint' }, t('issues.newHint')),
    field(t('issues.col.category'), category), campus ? field(t('issues.campus'), campus) : '', field(t('issues.building'), building), field(t('issues.room'), room),
    field(t('issues.place'), place), field(t('issues.reportTitle'), title), field(t('issues.description'), description), left,
    priorityField, urgentField, picker.box, error,
    h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('issues.submit'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      const out = await api('/issues', {
        method: 'POST',
        body: {
          category: category.value, campusId: campus ? campus.value : '', building: building.value, room: room.value, place: place.value, title: title.value, description: description.value,
          priority: anyPriority() ? priority.value : urgent.checked ? 'urgent' : 'normal', photoIds: picker.ids(),
        },
      });
      location.assign(`/issues?id=${enc(out.issue.id)}&sent=1#mine`);
    } catch (err) {
      showRefusal({ inputs: { category, ...(campus ? { campusId: campus } : {}), building, room, place, title, description }, err, box: error, text: issError });
    }
  });
  box.replaceChildren(form);
}

async function list(box, state) {
  const qs = new URLSearchParams({ status: state.status, limit: String(PAGE), offset: String(state.offset) });
  const data = await api(`/issues/me?${qs}`);
  const status = h('select', {}, ...['open', 'done', 'all'].map((k) => h('option', { value: k, selected: k === state.status }, t(`issues.filter.${k}`))));
  status.addEventListener('change', () => list(box, { status: status.value, offset: 0 }).catch(fail));
  const rows = data.items.map((i) => [h('a', { href: `/issues?id=${enc(i.id)}#mine` }, i.ref), i.title, statusBadge(i.status), when(i.createdAt), i.rating ? t('issues.ratingValue', { n: String(i.rating) }) : '-']);
  box.replaceChildren(
    h('div', { class: 'iss-bar' }, field(t('issues.show'), status)),
    rows.length ? table(P, [t('issues.col.ref'), t('issues.col.title'), t('issues.col.status'), t('issues.col.created'), t('issues.col.rating')], rows) : h('p', { class: 'empty' }, t('issues.noneHere')),
    h('div', { class: 'iss-actions' },
      state.offset > 0 ? btn(t('issues.prev'), () => list(box, { ...state, offset: Math.max(0, state.offset - PAGE) })) : '',
      state.offset + PAGE < data.total ? btn(t('issues.next'), () => list(box, { ...state, offset: state.offset + PAGE })) : ''),
  );
}

start(async () => {
  const { me } = await boot({ page: 'issues', titleKey: 'issues.pageTitle' });
  const params = new URLSearchParams(location.search);
  const id = params.get('id') || '';
  if (id && !location.hash) history.replaceState(null, '', `/issues?id=${enc(id)}#mine`);
  const show = setUpTabs(P, 'issues', ['new', 'mine'], {
    new: (box) => reportForm(box),
    mine: (box) => {
      const open = new URLSearchParams(location.search).get('id') || '';
      return open ? detailView(box, open, { back: '/issues#mine', me: me && me.user }) : list(box, { status: 'open', offset: 0 });
    },
  });
  await show();
  if (params.get('sent') === '1') say(P, t('issues.sent'));
  window.addEventListener('hashchange', show);
});
