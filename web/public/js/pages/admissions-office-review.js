import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate, hasText } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { addImportButton } from '../components/import-panel.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 50;
const STATUSES = ['sent', 'reviewing', 'passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled', 'withdrawn'];
const OUTCOMES = ['passed', 'waitlist', 'failed'];

export const ready = (me) => {
  const r = me && me.admissionsReview;
  return Boolean(r && (r.office || r.view || r.committee || r.decide));
};

export const tab = Object.freeze({ id: 'review', feature: 'admissions', label: 'admissions.review.tab' });

const n = (v) => formatNumber(v);
const score = (v) => (Number.isFinite(v) ? formatNumber(Math.round(v * 100) / 100) : '–');
const when = (iso) => (iso ? formatDate(iso, { withTime: true }) : '–');
const wordOf = (name, key) => (hasText(name) ? t(name) : key);
export const statusText = (s) => wordOf(`admissions.review.status.${s}`, s);
export const outcomeText = (s) => wordOf(`admissions.review.outcome.${s}`, s);
const nameText = (name) => {
  if (!name) return '';
  if (typeof name === 'string') return name;
  return pick(name) || '';
};

export function reviewError(err) {
  const code = err && err.code;
  if (code && hasText(`admissions.review.error.${code}`)) return t(`admissions.review.error.${code}`);
  return errorText(err);
}

let seq = 0;
function field(label, input, hint = '') {
  seq += 1;
  const id = `ar-${seq}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : null);
}

function table(heads, rows, label) {
  return h('div', { class: 'table-scroll ar-scroll', tabindex: '0', role: 'region', 'aria-label': label },
    cardTable(h('table', { class: 'data-table ar-table' },
      h('thead', {}, h('tr', {}, heads.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows))));
}

function pager(data, go) {
  if (data.total <= data.limit) return null;
  return pagerBar({ offset: data.offset, size: data.limit, total: data.total, go, format: n, keys: { prev: 'admissions.review.prev', next: 'admissions.review.next', of: 'admissions.review.pageOf' } });
}

function scoreForm(app, reviews, done, say) {
  const items = (app.round.scoreItems || []).filter((x) => x && x.key);
  if (!items.length) return h('p', { class: 'field__hint' }, t('admissions.review.noItems'));
  const mine = reviews.mine;
  const inputs = new Map();
  const grid = h('div', { class: 'field-grid' }, items.map((it) => {
    const input = h('input', { type: 'number', inputmode: 'decimal', min: '0', max: String(it.max), step: '0.01', required: true,
      value: mine && Number.isFinite(mine.items[it.key]) ? String(mine.items[it.key]) : '' });
    inputs.set(it.key, input);
    return field(pick(it.name) || it.key, input, t('admissions.review.itemHint', { max: n(it.max), weight: n(it.weight) }));
  }));
  const note = h('textarea', { rows: '3', maxlength: '2000' });
  note.value = mine && mine.note ? mine.note : '';
  const form = h('form', { class: 'ar-panel' },
    h('h3', { class: 'ar-subtitle' }, mine ? t('admissions.review.scoreEdit') : t('admissions.review.scoreNew')),
    grid,
    field(t('admissions.review.note'), note, t('admissions.review.noteHint')),
    h('div', { class: 'ar-bar' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('admissions.review.scoreSave'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { items: {} };
    for (const [k, input] of inputs) body.items[k] = Number(input.value);
    if (note.value.trim()) body.note = note.value;
    say('');
    try {
      await api(`/admissions/applications/${encodeURIComponent(app.id)}/score`, { method: 'POST', body });
      say(t('admissions.review.scoreSaved'));
      await done();
    } catch (err) {
      say(reviewError(err), true);
    }
  });
  return form;
}

function reviewBlock(data) {
  const r = data.reviews;
  const out = [h('p', { class: 'field__hint' }, t('admissions.review.reviewsDone', { done: n(r.done), needed: n(r.needed) }))];
  if (r.mine) out.push(h('p', {}, t('admissions.review.myTotal', { total: score(r.mine.total) })));
  if (!r.allIn) out.push(h('p', { class: 'field__hint' }, t('admissions.review.blind')));
  if (r.others.length) {
    out.push(table([t('admissions.review.col.reviewer'), t('admissions.review.col.total'), t('admissions.review.col.note')],
      r.others.map((o) => h('tr', {}, h('td', {}, o.name || '–'), h('td', {}, score(o.total)), h('td', { class: 'ar-note' }, o.note || ''))), t('admissions.review.others')));
  }
  if (r.imported) out.push(h('p', {}, t('admissions.review.imported', { total: score(r.imported.total) })));
  return h('div', { class: 'ar-panel' }, h('h3', { class: 'ar-subtitle' }, t('admissions.review.reviews')), ...out);
}

async function openApplication(holder, id, programmes, onChange) {
  const message = h('p', { role: 'status', hidden: true });
  const say = (text, bad = false) => {
    message.textContent = text;
    message.hidden = !text;
    message.classList.toggle('form-error', bad);
  };
  const load = async () => {
    let data;
    try {
      data = await api(`/admissions/applications/${encodeURIComponent(id)}`);
    } catch (err) {
      holder.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, reviewError(err)));
      return;
    }
    const app = data.application;
    const progName = (pid) => {
      const p = programmes.find((x) => x.id === pid);
      return p ? (p.name && pick(p.name)) || t('admissions.review.programmeOf', { n: n(programmes.indexOf(p) + 1) }) : pid;
    };
    const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.review.close'));
    close.addEventListener('click', () => holder.replaceChildren());
    const files = data.files.length
      ? h('ul', { class: 'ar-files' }, data.files.map((f) => h('li', {},
        h('a', { class: 'link', href: `/api/admissions/applications/${encodeURIComponent(app.id)}/files/${encodeURIComponent(f.id)}`, download: '' },
          t('admissions.review.fileLink', { key: (f.name && pick(f.name)) || f.docKey || '–', size: n(Math.ceil(f.size / 1024)) })))))
      : h('p', { class: 'field__hint' }, t('admissions.review.noFiles'));
    const details = (app.applicant && app.applicant.details) || {};
    holder.replaceChildren(h('section', { class: 'ar-detail', 'aria-label': t('admissions.review.detailTitle', { number: app.number || '' }) },
      h('div', { class: 'ar-bar' }, h('h3', { class: 'ar-subtitle' }, t('admissions.review.detailTitle', { number: app.number || '' })), close),
      h('dl', { class: 'ar-facts' },
        h('dt', {}, t('admissions.review.col.name')), h('dd', {}, nameText(details.name || { th: details['name.th'], en: details['name.en'] }) || '–'),
        h('dt', {}, t('admissions.review.col.status')), h('dd', {}, statusText(app.status)),
        h('dt', {}, t('admissions.review.col.sent')), h('dd', {}, when(app.sentAt)),
        h('dt', {}, t('admissions.review.choices')), h('dd', {}, app.programmeIds.map(progName).join(' · ') || '–'),
        data.result ? h('dt', {}, t('admissions.review.col.outcome')) : null,
        data.result ? h('dd', {}, `${outcomeText(data.result.outcome)}${data.result.published ? '' : ` · ${t('admissions.review.notPublished')}`}`) : null),
      h('h4', { class: 'ar-subtitle' }, t('admissions.review.files')), files,
      reviewBlock(data),
      data.can.score ? scoreForm(app, data.reviews, async () => { await load(); await onChange(); }, say) : null,
      message));
  };
  await load();
}

function rankingPanel(roundId, office, say) {
  const box = h('div', { class: 'ar-panel', 'aria-live': 'polite' });
  const load = async (offset = 0) => {
    let data;
    try {
      data = await api(`/admissions/rounds/${encodeURIComponent(roundId)}/rank?limit=${PAGE}&offset=${offset}`);
    } catch (err) {
      if (err && (err.status === 403 || err.status === 404)) {
        box.replaceChildren();
        box.hidden = true;
        return;
      }
      box.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, reviewError(err)));
      return;
    }
    const parts = [h('h3', { class: 'ar-subtitle' }, t('admissions.review.rankTitle'))];
    const r = data.ranking;
    if (r) {
      parts.push(h('p', {}, wordOf(`admissions.review.ranking.${r.status}`, r.status)));
      if (r.caseId && r.status === 'pending') parts.push(h('p', {}, h('a', { class: 'link', href: `/inbox?open=${encodeURIComponent(r.caseId)}` }, t('admissions.review.caseLink'))));
    }
    if (data.missing) parts.push(h('p', { class: 'field__hint' }, reviewError({ code: data.missing })));
    const counts = data.counts || (r && r.counts);
    if (counts) parts.push(h('p', {}, OUTCOMES.map((o) => `${outcomeText(o)} ${n(counts[o] || 0)}`).join(' · ')));
    if (data.rows.length) {
      parts.push(table([t('admissions.review.col.number'), t('admissions.review.col.outcome'), t('admissions.review.col.rank'), t('admissions.review.col.total')],
        data.rows.map((x) => h('tr', {}, h('td', {}, x.number || '–'), h('td', {}, outcomeText(x.outcome)), h('td', {}, x.rank ? n(x.rank) : '–'), h('td', {}, score(x.total)))),
        t('admissions.review.rankTitle')));
      if (!data.written) parts.push(h('p', { class: 'field__hint' }, t('admissions.review.previewHint')));
      parts.push(pager(data, load));
    }
    if (office && !data.missing && (!r || ['rejected', 'cancelled'].includes(r.status))) {
      const send = h('button', { type: 'button', class: 'btn btn--primary btn--sm', disabled: Boolean(data.blocked) }, t('admissions.review.rankSend'));
      send.addEventListener('click', async () => {
        say('');
        send.setAttribute('aria-busy', 'true');
        try {
          await api(`/admissions/rounds/${encodeURIComponent(roundId)}/rank`, { method: 'POST', body: {} });
          say(t('admissions.review.rankSent'));
          await load();
        } catch (err) {
          say(reviewError(err), true);
          send.removeAttribute('aria-busy');
        }
      });
      if (data.blocked) parts.push(h('p', { class: 'field__hint' }, data.blocked === 'round_not_closed' && data.closesAt ? t('admissions.review.rankAfter', { when: when(data.closesAt) }) : reviewError({ code: data.blocked })));
      parts.push(h('p', { class: 'field__hint' }, t('admissions.review.rankHint')), h('div', { class: 'ar-bar' }, send));
    }
    box.hidden = false;
    box.replaceChildren(...parts.filter(Boolean));
  };
  return { box, load };
}

async function loadRounds() {
  const data = await api('/admissions/rounds?limit=200');
  const list = Array.isArray(data) ? data : data.items || data.rounds || [];
  return list.filter((r) => r && r.id && ['open', 'closed', 'reviewing', 'announced', 'done'].includes(r.status));
}

export async function render(box, me) {
  const flags = (me && me.admissionsReview) || {};
  const message = h('p', { role: 'status', hidden: true });
  const say = (text, bad = false) => {
    message.textContent = text;
    message.hidden = !text;
    message.classList.toggle('form-error', bad);
  };
  const roundPick = h('select', {});
  const statusPick = h('select', {}, h('option', { value: '' }, t('admissions.review.allStatuses')), STATUSES.map((s) => h('option', { value: s }, statusText(s))));
  const bar = h('div', { class: 'ar-bar' }, field(t('admissions.review.round'), roundPick), field(t('admissions.review.col.status'), statusPick));
  const list = h('div', { 'aria-live': 'polite' });
  const detail = h('div', {});
  const rankBox = h('div', {});
  box.replaceChildren(
    h('div', { class: 'ar-panel' },
      h('h2', { class: 'section-title' }, t('admissions.review.title')),
      h('p', { class: 'field__hint' }, t('admissions.review.intro'))),
    bar, message, list, detail, rankBox);
  if (flags.office) addImportButton({ type: 'admission-scores', place: (b) => bar.append(b), onDone: () => showList(0) });

  let rounds = [];
  try {
    rounds = await loadRounds();
  } catch (err) {
    say(reviewError(err), true);
    return;
  }
  if (!rounds.length) {
    list.replaceChildren(h('p', { class: 'empty' }, t('admissions.review.noRounds')));
    bar.hidden = true;
    return;
  }
  roundPick.replaceChildren(...rounds.map((r) => h('option', { value: r.id }, `${r.code} · ${pick(r.name) || ''}`)));

  async function showList(offset = 0) {
    const roundId = roundPick.value;
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (statusPick.value) qs.set('status', statusPick.value);
    let data;
    try {
      data = await api(`/admissions/rounds/${encodeURIComponent(roundId)}/applications?${qs}`);
    } catch (err) {
      list.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, reviewError(err)));
      return;
    }
    const named = data.items.some((x) => x.name !== undefined);
    const heads = [t('admissions.review.col.number'), ...(named ? [t('admissions.review.col.name')] : []), t('admissions.review.col.status'),
      t('admissions.review.col.reviews'), t('admissions.review.col.mine'), t('admissions.review.col.mean'), ''];
    const rows = data.items.map((a) => {
      const cells = [h('td', {}, a.number || '–')];
      if (named) cells.push(h('td', {}, nameText(a.name) || '–'));
      cells.push(h('td', {}, statusText(a.status)), h('td', {}, `${n(a.reviews.done)}/${n(a.reviews.needed)}`), h('td', {}, a.myScore ? score(a.myScore.total) : '–'),
        h('td', {}, a.meanScore === undefined ? '–' : score(a.meanScore)));
      const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.review.open'));
      open.addEventListener('click', () => openApplication(detail, a.id, data.programmes, () => showList(offset)));
      cells.push(h('td', {}, named || data.can.score ? open : null));
      return h('tr', {}, cells);
    });
    list.replaceChildren(...[
      h('p', { class: 'field__hint' }, t('admissions.review.roundFacts', { committee: n(data.round.committee), total: n(data.total), when: when(data.round.announceAt) })),
      data.items.length ? table(heads, rows, t('admissions.review.listTitle')) : h('p', { class: 'empty' }, t('admissions.review.none')),
      pager(data, showList)].filter(Boolean));
  }

  async function showRound() {
    detail.replaceChildren();
    say('');
    await showList(0);
    if (flags.office || flags.decide || flags.view) {
      const panel = rankingPanel(roundPick.value, flags.office, say);
      rankBox.replaceChildren(panel.box);
      await panel.load();
    } else rankBox.replaceChildren();
  }
  roundPick.addEventListener('change', showRound);
  statusPick.addEventListener('change', () => showList(0));
  await showRound();
}
