import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { neededAverage } from '../core/gpa-math.js';
import { creditText, decimalsOf, fixed } from './grades-terms.js';

export const maxPointsOf = (data) => (Number.isFinite(data.maxPoints) && data.maxPoints > 0 ? data.maxPoints : 4);

export function defaultRemaining(data, plan) {
  const locked = (data.terms || []).flatMap((term) => term.rows || []).filter((r) => r.locked);
  const held = [...locked, ...((plan && plan.ungraded) || [])];
  const taken = new Set(held.map((r) => r.courseCode));
  const all = [...held, ...((plan && plan.remaining) || []).filter((r) => !taken.has(r.courseCode))];
  const total = all.reduce((n, r) => n + (Number(r.credits) || 0), 0);
  return Math.round(total * 10) / 10;
}

export function targetFor(data, remaining, target) {
  const overall = data.overall || {};
  return neededAverage({ ca: Number(overall.ca) || 0, gp: Number(overall.gp) || 0, remaining, target, scale: data.scale || [], decimals: decimalsOf(data) });
}

function readNumber(input, min, max, decimals) {
  const raw = String(input.value || '').trim();
  if (!raw || !new RegExp(`^\\d{1,3}(\\.\\d{1,${decimals}})?$`).test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export function setUpTarget(section, data, plan) {
  section.hidden = false;
  const d = decimalsOf(data);
  const max = maxPointsOf(data);
  const form = section.querySelector('#gp-target-form');
  const remainingBox = section.querySelector('#gp-target-remaining');
  const targetBox = section.querySelector('#gp-target-gpax');
  const out = section.querySelector('#gp-target-result');
  targetBox.max = String(max);
  const start = defaultRemaining(data, plan);
  if (start > 0) remainingBox.value = creditText(start);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const remaining = readNumber(remainingBox, 0.5, 400, 1);
    const target = readNumber(targetBox, 0, max, d);
    remainingBox.setAttribute('aria-invalid', remaining === null ? 'true' : 'false');
    targetBox.setAttribute('aria-invalid', target === null ? 'true' : 'false');
    if (remaining === null || target === null) {
      out.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, t(remaining === null ? 'gradepage.target.badRemaining' : 'gradepage.target.badGpax', { max: max.toFixed(2) })));
      return;
    }
    const r = targetFor(data, remaining, target);
    const now = h('p', { class: 'gp-note' }, t('gradepage.target.now', { ca: creditText((data.overall || {}).ca), gp: fixed((data.overall || {}).gp, d) }));
    if (r.state === 'impossible') {
      out.replaceChildren(h('p', { class: 'gp-answer gp-answer--no' }, t('gradepage.target.impossible', { target: target.toFixed(d), max: fixed(r.maxPossible, d) })), now);
    } else if (r.state === 'already') {
      out.replaceChildren(h('p', { class: 'gp-answer gp-answer--yes' }, t('gradepage.target.reachable', { target: target.toFixed(d) })), now);
    } else {
      out.replaceChildren(h('p', { class: 'gp-answer' }, t('gradepage.target.needed', { avg: Number(r.needed).toFixed(d), credits: creditText(remaining), target: target.toFixed(d) })), now);
    }
  });
}
