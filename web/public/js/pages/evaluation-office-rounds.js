import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, say, caseLink } from './office-tabs.js';
import { enc, evalError, btn } from './evaluation-results.js';
import { unitLabeller } from './unit-label.js';

const P = 'evo';
const PAGE = 50;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const unitText = (units, id) => {
  const u = units.find((x) => x.id === id);
  return u ? unitLabeller(units)(u) : id;
};

function draftForm(box, data, round, reload) {
  const label = unitLabeller(data.units);
  const unit = h('select', {}, ...data.units.map((u) => h('option', { value: u.id, selected: round ? round.unitId === u.id : false }, label(u))));
  const term = h('select', { required: true }, ...data.terms.map((x) => h('option', { value: x.id, selected: round ? round.termId === x.id : false }, pick(x.name) || x.id)));
  const form = h('select', {}, ...data.forms.filter((f) => f.active).map((f) => h('option', { value: f.key, selected: round ? round.form && round.form.key === f.key : f.key === 'standard' }, pick(f.name) || f.key)));
  const opens = h('input', { type: 'date', value: round ? round.opensOn : '', required: true });
  const closes = h('input', { type: 'date', value: round ? round.closesOn : '', required: true });
  const exempt = h('textarea', { rows: '2' });
  exempt.value = round ? (round.exemptSectionIds || []).join('\n') : '';
  const fill = () => {
    const found = data.terms.find((x) => x.id === term.value);
    if (found && found.endsOn && !round) {
      opens.value = addDays(found.endsOn, -14);
      closes.value = addDays(found.endsOn, 14);
    }
  };
  term.addEventListener('change', fill);
  fill();
  const error = h('p', { class: 'evl-warn', role: 'alert', hidden: true });
  const el = h('form', { class: 'evo-form evo-panel' },
    h('h2', { class: 'evl-subtitle' }, round ? t('evaluation.editRound') : t('evaluation.newRound')),
    h('div', { class: 'evo-grid' }, field(t('evaluation.term'), term), field(t('evaluation.unit'), unit), field(t('evaluation.form'), form)),
    h('div', { class: 'evo-grid' }, field(t('evaluation.opensOn'), opens), field(t('evaluation.closesOn'), closes)),
    h('p', { class: 'evo-hint' }, t('evaluation.roundRules')),
    field(t('evaluation.exempt'), exempt),
    error,
    h('div', { class: 'evo-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('evaluation.saveDraft')), btn(P, t('evaluation.back'), reload)));
  el.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { termId: term.value.trim(), unitId: unit.value, formKey: form.value, opensOn: opens.value, closesOn: closes.value, exemptSectionIds: exempt.value.split(/\s+/).filter(Boolean) };
    try {
      if (round) await api(`/evaluation/rounds/${enc(round.id)}`, { method: 'PUT', body: { ...body, version: round.version } });
      else await api('/evaluation/rounds', { method: 'POST', body });
      say(P, t('evaluation.saved'));
      await reload();
    } catch (err) {
      error.textContent = evalError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(el);
}

function actionsFor(box, r, data, reload) {
  const out = [];
  if (['draft', 'returned', 'withdrawn'].includes(r.status)) {
    out.push(btn(P, t('evaluation.edit'), () => draftForm(box, data, r, reload)));
    out.push(btn(P, t('evaluation.submit'), async () => {
      const v = await api(`/evaluation/rounds/${enc(r.id)}`);
      await withProof((proof) => api(`/evaluation/rounds/${enc(r.id)}/submit`, { method: 'POST', body: { version: v.round.version, digest: v.digest, ...proof } }));
      say(P, t('evaluation.submitted', { n: String(v.targetCount || 0) }));
      await reload();
    }, 'btn--primary'));
  }
  if (r.status === 'pending' && r.canWithdraw) out.push(btn(P, t('evaluation.withdraw'), async () => { await api(`/evaluation/rounds/${enc(r.id)}/withdraw`, { method: 'POST', body: {} }); await reload(); }));
  if (r.status === 'published' && r.state !== 'closed') {
    const date = h('input', { type: 'date', value: r.closesOn, 'aria-label': t('evaluation.closesOn') });
    out.push(date, btn(P, t('evaluation.extend'), async () => {
      await withProof((proof) => api(`/evaluation/rounds/${enc(r.id)}/extend`, { method: 'POST', body: { closesOn: date.value, ...proof } }));
      await reload();
    }));
  }
  if (['draft', 'returned', 'withdrawn'].includes(r.status) || (r.status === 'published' && r.state === 'upcoming')) {
    out.push(btn(P, t('evaluation.cancel'), async () => {
      await withProof((proof) => api(`/evaluation/rounds/${enc(r.id)}/cancel`, { method: 'POST', body: { ...proof } }));
      await reload();
    }));
  }
  return h('div', { class: 'evo-actions' }, ...out);
}

export async function roundsView(box, state = { offset: 0 }) {
  const reload = () => roundsView(box, state);
  const [data, forms] = await Promise.all([api(`/evaluation/rounds?limit=${PAGE}&offset=${state.offset || 0}`), api('/evaluation/forms')]);
  const ctx = { units: data.units, terms: data.terms, forms: forms.items };
  const rows = data.items.map((r) => [
    r.termId, unitText(data.units, r.unitId), `${formatDate(r.opensOn)} – ${formatDate(r.closesOn)}`,
    [...new Set([t(`evaluation.status.${r.status}`), r.state ? t(`evaluation.state.${r.state}`) : '', r.note ? t(`evaluation.error.${r.note}`) : ''])].filter(Boolean).join(' · '),
    String(r.sectionCount || 0), caseLink(r.caseId), actionsFor(box, r, ctx, reload),
  ]);
  box.replaceChildren(
    h('div', { class: 'evo-actions' }, btn(P, t('evaluation.newRound'), () => draftForm(box, ctx, null, reload), 'btn--primary')),
    h('p', { class: 'evo-hint' }, t('evaluation.fourEyes')),
    rows.length ? table(P, [t('evaluation.term'), t('evaluation.unit'), t('evaluation.col.window'), t('evaluation.col.state'), t('evaluation.col.sections'), t('evaluation.case'), ''], rows)
      : h('p', { class: 'empty' }, t('evaluation.noRounds')),
    h('div', { class: 'evo-actions' },
      state.offset > 0 ? btn(P, t('evaluation.prev'), () => roundsView(box, { offset: Math.max(0, state.offset - PAGE) })) : '',
      (state.offset || 0) + PAGE < data.total ? btn(P, t('evaluation.next'), () => roundsView(box, { offset: (state.offset || 0) + PAGE })) : ''),
  );
}

export async function progressView(box, roundId = '', offset = 0) {
  const data = await api('/evaluation/rounds?status=published&limit=200');
  const closed = await api('/evaluation/rounds?status=closed&limit=200');
  const list = [...data.items, ...closed.items];
  const pickRound = h('select', {}, h('option', { value: '' }, t('evaluation.chooseRound')),
    ...list.map((r) => h('option', { value: r.id, selected: r.id === roundId }, `${r.termId} · ${unitText(data.units, r.unitId)} · ${formatDate(r.opensOn)}`)));
  pickRound.addEventListener('change', () => progressView(box, pickRound.value).catch((err) => say(P, evalError(err))));
  const parts = [h('div', { class: 'evo-bar' }, field(t('evaluation.round'), pickRound)), h('p', { class: 'evo-hint' }, t('evaluation.progressNote'))];
  if (roundId) {
    const p = await api(`/evaluation/rounds/${enc(roundId)}/progress?limit=${PAGE}&offset=${offset}`);
    const rate = (i) => (i.eligible ? `${Math.trunc((i.done * 1000) / i.eligible) / 10}%` : '-');
    const asUnit = (i) => ({ name: i.unitName, code: i.unitCode });
    const label = unitLabeller(p.by === 'unit' ? p.items.map(asUnit) : []);
    const rows = p.items.map((i) => [p.by === 'unit' ? label(asUnit(i)) : `${i.courseCode} · ${t('evaluation.sectionShort', { n: i.section })}`, String(i.done), String(i.eligible), rate(i)]);
    parts.push(table(P, [p.by === 'unit' ? t('evaluation.unit') : t('evaluation.col.course'), t('evaluation.col.done'), t('evaluation.col.eligible'), t('evaluation.col.rate')], rows));
    parts.push(h('div', { class: 'evo-actions' },
      offset > 0 ? btn(P, t('evaluation.prev'), () => progressView(box, roundId, Math.max(0, offset - PAGE))) : '',
      offset + PAGE < p.total ? btn(P, t('evaluation.next'), () => progressView(box, roundId, offset + PAGE)) : ''));
  }
  box.replaceChildren(...parts);
}
