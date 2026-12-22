import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';

const NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  for (const child of children.flat()) if (child != null) el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return el;
}

export function letterOrder(scale, counts) {
  const known = scale.map((s) => s.letter);
  const extra = Object.keys(counts).filter((l) => !known.includes(l));
  return [...known.filter((l) => scale.find((s) => s.letter === l && s.gpa) || counts[l] > 0), ...extra];
}

export function distributionBars(counts, order, label) {
  const letters = order;
  const max = Math.max(1, ...letters.map((l) => counts[l] || 0));
  const total = letters.reduce((n, l) => n + (counts[l] || 0), 0);
  const slot = 36;
  const width = Math.max(letters.length * slot + 16, 120);
  const top = 22;
  const base = 112;
  const bars = letters.map((letter, i) => {
    const value = counts[letter] || 0;
    const height = Math.round(((base - top) * value) / max);
    const x = 8 + i * slot;
    return svg('g', {},
      svg('title', {}, `${letter}: ${value}`),
      svg('rect', { class: 'gs-bar', x: x + 6, y: base - height, width: slot - 12, height: Math.max(height, value ? 2 : 0), rx: 4 }),
      svg('text', { class: 'gs-bar__count', x: x + slot / 2, y: base - height - 5, 'text-anchor': 'middle' }, value || ''),
      svg('text', { class: 'gs-bar__letter', x: x + slot / 2, y: base + 16, 'text-anchor': 'middle' }, letter));
  });
  const chart = svg('svg', { class: 'gs-chart', viewBox: `0 0 ${width} ${base + 24}`, role: 'img', 'aria-label': `${label}: ${t('gradestaff.chart.total', { count: total })}` },
    svg('line', { class: 'gs-chart__axis', x1: 4, x2: width - 4, y1: base, y2: base }),
    bars);
  chart.style.maxWidth = `${((width / 16) * 1.5).toFixed(2)}rem`;
  const table = h('table', { class: 'data-table data-table--compact gs-table gs-table--small' },
    h('caption', { class: 'gs-sr' }, label),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, t('gradestaff.chart.letter')), h('th', { scope: 'col' }, t('gradestaff.chart.count')))),
    h('tbody', {}, letters.map((l) => h('tr', {}, h('th', { scope: 'row' }, l), h('td', {}, counts[l] || 0)))));
  return h('figure', { class: 'gs-figure' },
    chart,
    h('details', { class: 'gs-figure__table' }, h('summary', {}, t('gradestaff.chart.table')), table));
}
