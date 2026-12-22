import { h, icon } from '../../core/dom.js';
import { t, pick } from '../../core/i18n.js';
import { UPLOAD_RULES } from '../../core/upload-rules.js';
import { valueText, groupTitle, lookupsOf } from './format.js';

let seq = 0;

export function diffRow(name, before, after) {
  return h('li', { class: 'rec-diff__row' },
    h('span', { class: 'rec-diff__name' }, name),
    h('span', { class: 'rec-diff__change' },
      h('span', { class: 'rec-diff__before' }, h('span', { class: 'visually-hidden' }, t('recpage.before')), before || h('span', { class: 'rec-diff__empty' }, t('recpage.notGiven'))),
      h('span', { class: 'rec-diff__arrow', 'aria-hidden': 'true' }, '→'),
      h('span', { class: 'rec-diff__after' }, h('span', { class: 'visually-hidden' }, t('recpage.after')), after || h('span', { class: 'rec-diff__empty' }, t('recpage.removed')))));
}

export async function createReview({ model, data, changes, own, withdraws = false, curricula = null, sent = new Set() }) {
  const files = new Map();
  const results = sent;
  const after = { ...data.record };
  for (const c of changes) for (const [k, v] of Object.entries(c.values)) {
    if (v === null) delete after[k];
    else after[k] = v;
  }
  const lookups = lookupsOf(data);
  const labelOfNext = (f, value) => {
    if (f.type !== 'curriculum') return lookups.labels;
    const hit = curricula && curricula.find((x) => x.id === value);
    return { ...lookups.labels, [f.key]: hit ? hit.name : null };
  };
  const cards = new Map();

  for (const c of changes) {
    const rows = [];
    for (const key of Object.keys(c.values)) {
      const f = model.byKey.get(key);
      const before = await valueText(f, c.before[key], { ...lookups, values: data.record });
      const next = await valueText(f, c.values[key], { ...lookups, labels: labelOfNext(f, c.values[key]), values: after });
      rows.push(diffRow(pick(f.name), before, next));
    }
    const id = `rec-review-${++seq}`;
    const status = h('p', { class: 'form-error rec-review__error', role: 'alert', hidden: true });
    const done = h('p', { class: 'rec-review__done', role: 'status', hidden: true }, icon('check', 'icon--sm'), h('span', {}, t('recpage.groupSent')));
    let evidence = null;
    if (c.needsEvidence) {
      const input = h('input', { type: 'file', class: 'rec-evidence__input', id: `${id}-file`, accept: UPLOAD_RULES.student.accept, 'aria-describedby': `${id}-hint` });
      input.addEventListener('change', () => {
        if (input.files && input.files[0]) files.set(c.group, input.files[0]);
        else files.delete(c.group);
        status.hidden = true;
      });
      evidence = h('div', { class: 'rec-evidence' },
        h('label', { class: 'field__label', for: `${id}-file` }, t('recpage.evidence')),
        input,
        h('p', { class: 'field__hint', id: `${id}-hint` }, t('recpage.evidenceHint')));
    }
    const section = h('section', { class: 'rec-group rec-review', 'aria-labelledby': id },
      h('h2', { class: 'rec-group__title', id }, own ? groupTitle(c.group) : t('recpage.group.registry')),
      h('ul', { class: 'rec-diff' }, rows),
      evidence,
      status,
      done);
    cards.set(c.group, { section, status, done, input: evidence ? evidence.querySelector('input') : null });
  }

  if (withdraws) {
    const status = h('p', { class: 'form-error rec-review__error', role: 'alert', hidden: true });
    const done = h('p', { class: 'rec-review__done', role: 'status', hidden: true }, icon('check', 'icon--sm'), h('span', {}, t('recpage.consentWithdrawnDone')));
    const section = h('section', { class: 'rec-group rec-review', 'aria-labelledby': 'rec-review-consent' },
      h('h2', { class: 'rec-group__title', id: 'rec-review-consent' }, t('recpage.group.sensitive')),
      h('p', { class: 'rec-review__intro' }, t('recpage.consentWithdrawnAsk')),
      status, done);
    cards.set('consent', { section, status, done, input: null });
  }
  const intro = h('p', { class: 'rec-review__intro' }, t(own ? 'recpage.reviewIntro' : 'recpage.reviewIntroStaff'));
  const el = h('div', { class: 'rec-review-list' }, intro, [...cards.values()].map((x) => x.section));

  return {
    el,
    fileOf: (group) => files.get(group) || null,
    missingEvidence: () => changes.find((c) => c.needsEvidence && !files.has(c.group)) || null,
    focusEvidence: (group) => { const card = cards.get(group); if (card && card.input) card.input.focus(); },
    fail: (group, message) => {
      const card = cards.get(group);
      if (!card) return;
      card.status.textContent = message;
      card.status.hidden = !message;
    },
    sent: (group) => {
      const card = cards.get(group);
      if (!card) return;
      results.add(group);
      card.status.hidden = true;
      card.done.hidden = false;
      if (card.input) card.input.disabled = true;
    },
    isSent: (group) => results.has(group),
  };
}
