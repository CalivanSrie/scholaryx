import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const ready = (me) => Boolean(me && me.retention && me.retention.office);

export const tab = Object.freeze({ id: 'retention', feature: 'retention', label: 'retention.office.tab' });

const dayText = (day) => (DAY.test(day || '') ? formatDate(`${day}T12:00:00Z`) : '');
const n = (v) => formatNumber(v);
let seq = 0;

function field(label, input, hint = '') {
  seq += 1;
  const id = `rt-${seq}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : null);
}

function statusText(k) {
  const r = k.rule;
  if (r.status === 'off') return t('retention.status.off');
  if (r.status === 'proposed') return t('retention.status.proposed', { days: n(r.proposedDays) });
  if (r.status === 'held') return t('retention.status.held', { days: n(r.days) });
  const from = r.effectiveOn ? t('retention.status.from', { date: dayText(r.effectiveOn) }) : '';
  return `${t('retention.status.active', { days: n(r.days) })}${from ? ` ${from}` : ''}`;
}

function kindCard(k, reload, say) {
  const r = k.rule;
  const actionText = k.action === 'anonymise' ? t('retention.action.anonymise') : t('retention.action.delete');
  const meta = [
    h('p', { class: 'doc-row__meta' }, `${actionText} · ${t('retention.range', { min: n(k.minDays), max: n(k.maxDays), def: n(k.defaultDays) })}`),
    h('p', { class: 'doc-row__meta' }, statusText(k)),
  ];
  if (r.status !== 'off') meta.push(h('p', { class: 'doc-row__meta' }, t('retention.countNow', { days: n(r.days), count: n(k.count) })));
  if (Number.isInteger(r.proposedDays) && r.status === 'active') meta.push(h('p', { class: 'doc-row__meta' }, t('retention.status.shorter', { days: n(r.proposedDays) })));
  if (Number.isInteger(r.proposedDays) && k.proposedCount !== null) meta.push(h('p', { class: 'doc-row__meta' }, t('retention.countProposed', { days: n(r.proposedDays), count: n(k.proposedCount) })));
  if (r.status === 'held' && r.heldReason) meta.push(h('p', { class: 'doc-row__meta' }, t('retention.heldReason', { reason: r.heldReason })));
  if (r.caseId) meta.push(h('p', { class: 'doc-row__meta' }, h('a', { class: 'link', href: `/inbox?open=${encodeURIComponent(r.caseId)}` }, t('retention.caseLink'))));

  const actions = h('div', { class: 'doc-row__actions' });
  const send = async (path, body, done) => {
    say('');
    try {
      await withProof((proof) => api(`/retention/rules/${encodeURIComponent(k.key)}/${path}`, { method: 'POST', body: { ...body, ...proof } }));
      say(t(done));
      await reload();
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      say(errorText(err), true);
    }
  };

  if (!r.caseId && r.status !== 'held') {
    const days = h('input', { type: 'number', inputmode: 'numeric', min: String(k.minDays), max: String(k.maxDays), step: '1', value: String(r.status === 'off' ? k.defaultDays : r.days) });
    const result = h('p', { class: 'field__hint', 'aria-live': 'polite' });
    const check = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('retention.check'));
    check.addEventListener('click', async () => {
      result.textContent = '';
      try {
        const out = await api(`/retention/rules?key=${encodeURIComponent(k.key)}&days=${encodeURIComponent(days.value)}`);
        result.textContent = t('retention.countProposed', { days: n(out.dryRun.days), count: n(out.dryRun.count) });
      } catch (err) {
        result.textContent = errorText(err);
      }
    });
    const form = h('form', { class: 'pv-bar' }, field(t('retention.days'), days), check,
      h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('retention.propose')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = Number(days.value);
      const longer = r.status === 'active' && value > r.days;
      send('propose', { days: value, version: r.version }, longer ? 'retention.done.changed' : 'retention.done.proposed');
    });
    actions.append(h('p', { class: 'field__hint' }, t('retention.proposeHint')), form, result);
  }
  if (r.status === 'active') {
    const reason = h('input', { type: 'text', maxlength: '200', autocomplete: 'off' });
    const form = h('form', { class: 'pv-bar' }, field(t('retention.holdReason'), reason),
      h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('retention.hold')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      send('hold', { version: r.version, reason: reason.value }, 'retention.done.held');
    });
    actions.append(form);
  }
  if (r.status === 'held') {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('retention.release'));
    b.addEventListener('click', () => send('release', { version: r.version }, 'retention.done.released'));
    actions.append(b);
  }
  if (r.status !== 'off' || r.caseId) {
    const b = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('retention.turnOff'));
    b.addEventListener('click', () => send('off', { version: r.version }, 'retention.done.off'));
    actions.append(b);
  }
  return h('li', { class: 'doc-row' },
    h('div', { class: 'doc-row__text' }, h('h3', { class: 'doc-row__title' }, pick(k.name)), ...meta),
    actions);
}

function runsTable(data, go) {
  if (!data.runs.length) return h('p', { class: 'empty' }, t('retention.runs.none'));
  const rows = data.runs.map((r) => h('tr', {},
    h('td', {}, h('time', { datetime: r.at }, formatDate(r.at, { withTime: true }))),
    h('td', {}, pick(r.name)),
    h('td', {}, n(r.removed)),
    h('td', {}, r.ok ? (r.error ? t('retention.runs.stopped') : t('retention.runs.ok')) : t('retention.runs.failed'))));
  const box = pagerBar({ offset: data.offset, size: PAGE, total: data.total, go, format: n, keys: { prev: 'retention.runs.prev', next: 'retention.runs.next', of: 'retention.runs.pageOf' } });
  return h('div', {},
    h('div', { class: 'table-scroll pv-scroll', tabindex: '0' },
      cardTable(h('table', { class: 'data-table pv-table' },
        h('thead', {}, h('tr', {}, ...['when', 'kind', 'removed', 'result'].map((c) => h('th', { scope: 'col' }, t(`retention.runs.col.${c}`))))),
        h('tbody', {}, ...rows)))),
    box);
}

export async function render(box) {
  const message = h('p', { class: 'form-error', role: 'status', hidden: true });
  const list = h('ul', { class: 'doc-list' });
  const runs = h('div', { 'aria-live': 'polite' });
  const say = (text, bad = false) => {
    message.textContent = text;
    message.hidden = !text;
    message.classList.toggle('form-error', bad);
  };
  box.replaceChildren(
    h('div', { class: 'pv-panel' },
      h('h2', { class: 'section-title' }, t('retention.office.title')),
      h('p', { class: 'field__hint' }, t('retention.office.intro'))),
    message, list,
    h('h2', { class: 'section-title' }, t('retention.runs.title')), runs);

  async function loadRuns(offset = 0) {
    try {
      const data = await api(`/retention/runs?limit=${PAGE}&offset=${offset}`);
      runs.replaceChildren(runsTable(data, loadRuns));
    } catch (err) {
      runs.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorText(err)));
    }
  }
  async function reload() {
    list.replaceChildren(h('li', {}, t('common.loading')));
    try {
      const data = await api('/retention/rules');
      if (!data.kinds.length) list.replaceChildren(h('li', { class: 'empty' }, t('retention.office.none')));
      else list.replaceChildren(...data.kinds.map((k) => kindCard(k, reload, say)));
    } catch (err) {
      list.replaceChildren(h('li', { class: 'form-error', role: 'alert' }, errorText(err)));
    }
    await loadRuns(0);
  }
  await reload();
}
