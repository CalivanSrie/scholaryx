import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { fixed, termName, decimalsOf } from './grades-terms.js';

const NS = 'http://www.w3.org/2000/svg';
const SERIES = [
  { key: 'term', label: 'gradepage.trend.term', className: 'gp-line--term' },
  { key: 'cumulative', label: 'gradepage.trend.cumulative', className: 'gp-line--cum' },
];

function svg(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  return el;
}

function pointsOf(data) {
  return (data.terms || [])
    .map((term) => ({ name: termName(term), term: (term.term || {}).gpa, cumulative: (term.cumulative || {}).gpa }))
    .filter((p) => Number.isFinite(p.term) || Number.isFinite(p.cumulative));
}

function draw(box, tip, points, data, state) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const width = Math.max(box.clientWidth, 10 * rem);
  const height = Math.round(Math.min(18 * rem, Math.max(12 * rem, width * 0.42)));
  const max = Number.isFinite(data.maxPoints) && data.maxPoints > 0 ? data.maxPoints : 4;
  const d = decimalsOf(data);
  const pad = { left: 2.6 * rem, right: 1.2 * rem, top: 0.9 * rem, bottom: 2.2 * rem };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (i) => pad.left + (points.length === 1 ? plotW / 2 : (i * plotW) / (points.length - 1));
  const y = (v) => pad.top + plotH - (v / max) * plotH;
  const root = svg('svg', { class: 'gp-chart__svg', width, height, role: 'img', 'aria-label': t('gradepage.trend.aria'), tabindex: 0 });
  const steps = max <= 5 ? Math.round(max) : 4;
  for (let s = 0; s <= steps; s += 1) {
    const v = (max * s) / steps;
    root.append(svg('line', { class: 'gp-chart__grid', x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v) }));
    const label = svg('text', { class: 'gp-chart__tick', x: pad.left - 0.4 * rem, y: y(v), 'text-anchor': 'end', 'dominant-baseline': 'middle' });
    label.textContent = v.toFixed(max <= 5 ? 0 : 1);
    root.append(label);
  }
  const every = Math.max(1, Math.ceil((points.length * 5.5 * rem) / Math.max(plotW, 1)));
  points.forEach((p, i) => {
    if (i % every !== 0 && i !== points.length - 1) return;
    const label = svg('text', { class: 'gp-chart__tick', x: x(i), y: height - 0.7 * rem, 'text-anchor': points.length === 1 ? 'middle' : i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle' });
    label.textContent = p.name;
    root.append(label);
  });
  const cross = svg('line', { class: 'gp-chart__cross', y1: pad.top, y2: pad.top + plotH, x1: -10, x2: -10 });
  root.append(cross);
  for (const s of SERIES) {
    const pts = points.map((p, i) => [i, p[s.key]]).filter(([, v]) => Number.isFinite(v));
    if (pts.length > 1) root.append(svg('polyline', { class: `gp-line ${s.className}`, points: pts.map(([i, v]) => `${x(i)},${y(v)}`).join(' ') }));
    for (const [i, v] of pts) root.append(svg('circle', { class: `gp-dot ${s.className}`, cx: x(i), cy: y(v), r: 4.5 }));
  }
  const show = (i) => {
    if (i < 0 || i >= points.length) return;
    state.active = i;
    const p = points[i];
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    tip.replaceChildren(
      h('strong', { class: 'gp-tip__title' }, p.name),
      ...SERIES.map((s) => h('span', { class: 'gp-tip__row' }, h('span', { class: `gp-key ${s.className}`, 'aria-hidden': 'true' }), `${t(s.label)} ${fixed(p[s.key], d)}`)));
    tip.hidden = false;
    const left = Math.min(Math.max(x(i) - tip.offsetWidth / 2, 0), Math.max(width - tip.offsetWidth, 0));
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(0, pad.top - 0.2 * rem)}px`;
  };
  const hide = () => {
    tip.hidden = true;
    cross.setAttribute('x1', -10);
    cross.setAttribute('x2', -10);
  };
  const nearest = (clientX) => {
    const r = root.getBoundingClientRect();
    const px = clientX - r.left;
    let best = 0;
    points.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    return best;
  };
  root.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
  root.addEventListener('pointerleave', hide);
  root.addEventListener('focus', () => show(state.active >= 0 ? state.active : points.length - 1));
  root.addEventListener('blur', hide);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const at = state.active >= 0 ? state.active : points.length - 1;
      show(e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : Math.min(points.length - 1, Math.max(0, at + (e.key === 'ArrowLeft' ? -1 : 1))));
    } else if (e.key === 'Escape') hide();
  });
  box.replaceChildren(root, tip);
}

export function renderTrend(section, data) {
  const points = pointsOf(data);
  section.hidden = points.length < 2;
  if (section.hidden) return;
  const legend = section.querySelector('#gp-trend-legend');
  legend.replaceChildren(...SERIES.map((s) => h('li', { class: 'gp-legend__item' }, h('span', { class: `gp-key ${s.className}`, 'aria-hidden': 'true' }), t(s.label))));
  const box = section.querySelector('#gp-chart');
  const tip = h('div', { class: 'gp-tip', role: 'status', hidden: true });
  const state = { active: -1, width: 0 };
  const redraw = () => {
    if (box.clientWidth === state.width) return;
    state.width = box.clientWidth;
    draw(box, tip, points, data, state);
  };
  redraw();
  if ('ResizeObserver' in window) new ResizeObserver(redraw).observe(box);
}
