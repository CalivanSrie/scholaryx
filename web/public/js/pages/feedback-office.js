import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { tellRefusal } from '../core/page-message.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { settingsView } from './feedback-office-settings.js';

const P = 'fbo';
const PAGE = 50;
const STATUSES = ['new', 'in_review', 'answered', 'closed'];
const REASONS = ['done', 'spam', 'duplicate'];
const enc = encodeURIComponent;

const words = (err) => (err && err.code && hasText(`feedback.error.${err.code}`) ? t(`feedback.error.${err.code}`) : errorText(err));
const unitText = (units, id) => {
  const u = units.find((x) => x.id === id);
  return u ? pick(u.name) || id : id;
};
const topicText = (topics, key) => {
  const x = topics.find((tp) => tp.key === key);
  return x ? pick(x.name) || key : key;
};
const state = { unitId: '', status: '', topic: '', anonymous: '', q: '', from: '', to: '', offset: 0, selected: '' };
let topics = [];
let units = [];

function btn(label, onClick, kind = 'btn--outline', inputs = {}) {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      tellRefusal(document.getElementById(`${P}-message`), { inputs, err, text: words });
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

function select(values, current, label) {
  return h('select', {}, h('option', { value: '' }, label), ...values.map(([value, text]) => h('option', { value, selected: value === current }, text)));
}

function itemPanel(box, item, changed) {
  const act = (path, body) => async () => {
    const out = await api(`/feedback/office/${enc(item.id)}/${path}`, { method: 'POST', body: { version: item.version, ...body } });
    say(P, t('feedback.saved'));
    itemPanel(box, out.item, changed);
    await changed();
  };
  const closed = item.status === 'closed';
  const replyText = h('textarea', { class: 'fbo-textarea', rows: '4', maxlength: '3000', 'aria-label': t('feedback.office.replyText') });
  const reason = h('select', { 'aria-label': t('feedback.office.reason') }, ...REASONS.map((r) => h('option', { value: r }, t(`feedback.reason.${r}`))));
  const target = h('select', { 'aria-label': t('feedback.office.moveTo') }, ...units.filter((u) => u.id !== item.unitId).map((u) => h('option', { value: u.id }, pick(u.name) || u.id)));
  box.replaceChildren(h('div', { class: 'fbo-panel' },
    h('h2', { class: 'fbo-title' }, item.subject),
    h('dl', { class: 'fbo-facts' },
      h('dt', {}, t('feedback.col.date')), h('dd', {}, formatDate(item.createdOn)),
      h('dt', {}, t('feedback.col.topic')), h('dd', {}, pick(item.topicName) || item.topic),
      h('dt', {}, t('feedback.col.unit')), h('dd', {}, pick(item.unitName) || item.unitId),
      h('dt', {}, t('feedback.col.sender')), h('dd', {}, item.anonymous ? t('feedback.anonymousLabel') : `${item.sender.name} ${item.sender.studentId}`.trim()),
      h('dt', {}, t('feedback.col.status')), h('dd', {}, `${t(`feedback.status.${item.status}`)}${item.closedReason ? ` · ${t(`feedback.reason.${item.closedReason}`)}` : ''}`)),
    h('p', { class: 'fbo-text' }, item.text),
    h('h3', { class: 'fbo-subtitle' }, t('feedback.office.replies')),
    item.replies.length
      ? h('ul', { class: 'fbo-replies' }, ...item.replies.map((r) => h('li', {}, h('span', { class: 'fbo-hint' }, `${r.by.name} · ${formatDateTime(r.at)}`), h('p', { class: 'fbo-text' }, r.text))))
      : h('p', { class: 'fbo-hint' }, t('feedback.noReplies')),
    closed ? '' : h('div', { class: 'fbo-block' }, field(t('feedback.office.replyText'), replyText), h('div', { class: 'fbo-actions' }, btn(t('feedback.office.reply'), async () => {
      await act('reply', { text: replyText.value })();
    }, 'btn--primary', { text: replyText }))),
    h('div', { class: 'fbo-actions' },
      item.status === 'new' || item.status === 'answered' ? btn(t('feedback.office.review'), act('status', { status: 'in_review' })) : '',
      closed ? btn(t('feedback.office.reopen'), act('status', { status: 'in_review' })) : [h('label', { class: 'fbo-inline' }, t('feedback.office.reason'), reason), btn(t('feedback.office.close'), async () => { await act('status', { status: 'closed', closedReason: reason.value })(); })]),
    closed || !target.options.length ? '' : h('div', { class: 'fbo-actions' }, h('label', { class: 'fbo-inline' }, t('feedback.office.moveTo'), target), btn(t('feedback.office.move'), async () => { await act('move', { unitId: target.value })(); })),
  ));
}

async function openItem(box, id, changed) {
  const out = await api(`/feedback/office/${enc(id)}`);
  itemPanel(box, out.item, changed);
  box.scrollIntoView({ block: 'nearest' });
}

async function listView(box) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset) });
  for (const k of ['unitId', 'status', 'topic', 'anonymous', 'q', 'from', 'to']) if (state[k]) qs.set(k, state[k]);
  const data = await api(`/feedback/office?${qs}`);
  units = data.units;
  topics = data.topics;
  const panel = h('div', { class: 'fbo-detail', 'aria-live': 'polite' });
  const again = () => listView(box);
  const filter = {
    unit: select(units.map((u) => [u.id, pick(u.name) || u.id]), state.unitId, t('feedback.filter.allUnits')),
    status: select(STATUSES.map((s) => [s, t(`feedback.status.${s}`)]), state.status, t('feedback.filter.allStatuses')),
    topic: select(topics.map((x) => [x.key, pick(x.name) || x.key]), state.topic, t('feedback.filter.allTopics')),
    anonymous: select([['true', t('feedback.filter.anonymousOnly')], ['false', t('feedback.filter.namedOnly')]], state.anonymous, t('feedback.filter.anyKind')),
    q: h('input', { type: 'search', maxlength: '100', value: state.q }),
    from: h('input', { type: 'date', value: state.from }),
    to: h('input', { type: 'date', value: state.to }),
  };
  const apply = h('button', { type: 'submit', class: 'btn btn--outline' }, t('feedback.filter.apply'));
  const bar = h('form', { class: 'fbo-bar' },
    field(t('feedback.col.unit'), filter.unit), field(t('feedback.col.status'), filter.status), field(t('feedback.col.topic'), filter.topic), field(t('feedback.col.sender'), filter.anonymous),
    field(t('feedback.filter.search'), filter.q), field(t('feedback.filter.from'), filter.from), field(t('feedback.filter.to'), filter.to), apply);
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    Object.assign(state, { unitId: filter.unit.value, status: filter.status.value, topic: filter.topic.value, anonymous: filter.anonymous.value, q: filter.q.value.trim(), from: filter.from.value, to: filter.to.value, offset: 0 });
    again().catch((err) => say(P, words(err)));
  });
  const rows = data.items.map((i) => [
    formatDate(i.createdOn), topicText(topics, i.topic), i.subject, i.anonymous ? t('feedback.anonymousLabel') : `${i.sender.name} ${i.sender.studentId}`.trim(), unitText(units, i.unitId),
    t(`feedback.status.${i.status}`), String(i.replies.length), btn(t('feedback.office.open'), () => { state.selected = i.id; return openItem(panel, i.id, again); }),
  ]);
  box.replaceChildren(
    bar,
    h('ul', { class: 'fbo-counts' }, ...STATUSES.map((s) => h('li', {}, `${t(`feedback.status.${s}`)}: ${data.counts[s] || 0}`))),
    rows.length ? table(P, [t('feedback.col.date'), t('feedback.col.topic'), t('feedback.col.subject'), t('feedback.col.sender'), t('feedback.col.unit'), t('feedback.col.status'), t('feedback.col.replies'), ''], rows)
      : h('p', { class: 'empty' }, t('feedback.office.none')),
    h('div', { class: 'fbo-actions' },
      state.offset > 0 ? btn(t('feedback.prev'), () => { state.offset = Math.max(0, state.offset - PAGE); return again(); }) : '',
      state.offset + PAGE < data.total ? btn(t('feedback.next'), () => { state.offset += PAGE; return again(); }) : '',
      rows.length ? h('span', { class: 'fbo-hint' }, t('feedback.office.total', { n: data.total })) : ''),
    panel,
  );
  if (state.selected && data.items.some((i) => i.id === state.selected)) await openItem(panel, state.selected, again);
}

async function reportView(box) {
  const list = await api('/feedback/office?limit=1');
  units = list.units;
  topics = list.topics;
  const unit = select(units.map((u) => [u.id, pick(u.name) || u.id]), '', t('feedback.filter.allUnits'));
  const from = h('input', { type: 'date' });
  const to = h('input', { type: 'date' });
  const out = h('div', { class: 'fbo-result', 'aria-live': 'polite' });
  const run = async () => {
    const qs = new URLSearchParams();
    if (unit.value) qs.set('unitId', unit.value);
    if (from.value) qs.set('from', from.value);
    if (to.value) qs.set('to', to.value);
    const { rows } = await api(`/feedback/office/report?${qs}`);
    const total = rows.reduce((a, r) => a + r.count, 0);
    out.replaceChildren(rows.length
      ? table(P, [t('feedback.col.unit'), t('feedback.col.topic'), t('feedback.col.status'), t('feedback.report.count')],
        [...rows.map((r) => [unitText(units, r.unitId), topicText(topics, r.topic), t(`feedback.status.${r.status}`), String(r.count)]), [t('feedback.report.total'), '', '', String(total)]])
      : h('p', { class: 'empty' }, t('feedback.office.none')));
  };
  const form = h('form', { class: 'fbo-bar' }, field(t('feedback.col.unit'), unit), field(t('feedback.filter.from'), from), field(t('feedback.filter.to'), to), h('button', { type: 'submit', class: 'btn btn--outline' }, t('feedback.filter.apply')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run().catch((err) => say(P, words(err)));
  });
  box.replaceChildren(form, out);
  await run();
}

start(async () => {
  const { me } = await boot({ page: 'feedback-office', titleKey: 'feedback.officeTitle' });
  const f = (me && me.feedback) || {};
  if (!f.office) return;
  state.unitId = new URLSearchParams(location.search).get('unit') || '';
  const show = setUpTabs(P, 'feedback-office', ['list', 'report', f.root ? 'settings' : ''], {
    list: (box) => listView(box),
    report: (box) => reportView(box),
    settings: (box) => settingsView(box, P),
  });
  await show();
  window.addEventListener('hashchange', show);
});
