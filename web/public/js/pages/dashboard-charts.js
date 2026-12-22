import { h } from '../core/dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  return el;
};

let tip = null;
function tooltip() {
  if (tip && tip.isConnected) return tip;
  tip = h('div', { class: 'dv-tip', role: 'presentation', hidden: true });
  document.body.append(tip);
  return tip;
}

export function showTip(target, value, label, point = null) {
  const box = tooltip();
  box.replaceChildren(h('strong', { class: 'dv-tip__value' }, value), h('span', { class: 'dv-tip__label' }, label));
  box.hidden = false;
  const r = point || target.getBoundingClientRect();
  const x = point ? point.x : r.left + r.width / 2;
  const y = point ? point.y : r.top;
  const w = box.offsetWidth;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2));
  const top = Math.max(8, y - box.offsetHeight - 10);
  box.style.left = `${left + window.scrollX}px`;
  box.style.top = `${top + window.scrollY}px`;
}

export function hideTip() {
  if (tip) tip.hidden = true;
}

function hoverable(el, value, label) {
  el.tabIndex = 0;
  el.addEventListener('pointerenter', () => showTip(el, value, label));
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('focus', () => showTip(el, value, label));
  el.addEventListener('blur', hideTip);
}

const widthOf = (value, max) => (max > 0 && value > 0 ? Math.max(0.5, (100 * value) / max) : 0);

function fill(series, value, max) {
  const el = h('span', { class: `dv-bar__fill dv-bar__fill--s${series}` });
  el.style.width = `${widthOf(value, max).toFixed(2)}%`;
  return el;
}

export function barList({ items, label, series = 1 }) {
  const max = Math.max(0, ...items.map((i) => (i.suppressed ? 0 : Number(i.value) || 0)));
  return h('ul', { class: 'dv-bars', 'aria-label': label },
    ...items.map((i) => {
      const row = h('li', { class: 'dv-bar', 'aria-label': `${i.label}: ${i.text}` },
        h('span', { class: 'dv-bar__label' }, i.label),
        h('span', { class: 'dv-bar__track' },
          i.suppressed ? null : fill(series, i.value, max)),
        h('span', { class: `dv-bar__value${i.suppressed ? ' dv-bar__value--hidden' : ''}` }, i.text));
      hoverable(row, i.text, i.label);
      return row;
    }));
}

export function legend(series) {
  return h('ul', { class: 'dv-legend' }, ...series.map((s, n) => h('li', { class: 'dv-legend__item' },
    h('span', { class: `dv-legend__key dv-legend__key--s${n + 1}`, 'aria-hidden': 'true' }), s.label)));
}

export function groupedBars({ groups, series, label }) {
  const max = Math.max(0, ...groups.flatMap((g) => g.values.map((v) => (v.suppressed ? 0 : Number(v.value) || 0))));
  const scale = Math.max(max, 100);
  return h('div', { class: 'dv-grouped' },
    series.length > 1 ? legend(series) : null,
    h('ul', { class: 'dv-groups', 'aria-label': label },
      ...groups.map((g) => h('li', { class: 'dv-group' },
        h('span', { class: 'dv-group__label' }, g.label),
        h('ul', { class: 'dv-group__bars' }, ...g.values.map((v, n) => {
          const row = h('li', { class: 'dv-bar dv-bar--grouped', 'aria-label': `${g.label}, ${series[n].label}: ${v.text}` },
            h('span', { class: 'dv-bar__series' }, series[n].label),
            h('span', { class: 'dv-bar__track' }, v.suppressed || v.value === null ? null : fill(n + 1, v.value, scale)),
            h('span', { class: `dv-bar__value${v.suppressed ? ' dv-bar__value--hidden' : ''}` }, v.text));
          hoverable(row, v.text, `${g.label} · ${series[n].label}`);
          return row;
        }))))));
}

export function lineChart({ points, label, format, dayText }) {
  const W = 600;
  const H = 200;
  const pad = 8;
  const known = points.filter((p) => p.value !== null);
  const values = known.map((p) => p.value);
  const top = Math.max(1, ...values);
  const low = Math.min(0, ...values);
  const x = (i) => (points.length < 2 ? W / 2 : pad + (i * (W - 2 * pad)) / (points.length - 1));
  const y = (v) => H - pad - ((v - low) * (H - 2 * pad)) / (top - low || 1);
  const box = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'dv-line__plot', role: 'img', 'aria-label': label, tabindex: 0 });
  for (const v of [low, (low + top) / 2, top]) box.append(svg('line', { x1: 0, x2: W, y1: y(v), y2: y(v), class: 'dv-line__grid', 'vector-effect': 'non-scaling-stroke' }));
  let path = '';
  let open = false;
  points.forEach((p, i) => {
    if (p.value === null) {
      open = false;
      return;
    }
    path += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)} `;
    open = true;
  });
  if (path) box.append(svg('path', { d: path.trim(), class: 'dv-line__path', 'vector-effect': 'non-scaling-stroke' }));
  const cross = svg('line', { x1: 0, x2: 0, y1: 0, y2: H, class: 'dv-line__cross', 'vector-effect': 'non-scaling-stroke', visibility: 'hidden' });
  box.append(cross);
  const wrap = h('div', { class: 'dv-line' });
  const plot = h('div', { class: 'dv-line__frame' }, box);
  const last = [...points].reverse().find((p) => p.value !== null);
  if (last) {
    const dot = h('span', { class: 'dv-line__dot' });
    dot.style.left = `${((100 * x(points.lastIndexOf(last))) / W).toFixed(2)}%`;
    dot.style.top = `${((100 * y(last.value)) / H).toFixed(2)}%`;
    plot.append(dot);
  }
  let at = points.length - 1;
  const show = (i) => {
    at = Math.max(0, Math.min(points.length - 1, i));
    const p = points[at];
    cross.setAttribute('x1', x(at));
    cross.setAttribute('x2', x(at));
    cross.setAttribute('visibility', 'visible');
    const r = box.getBoundingClientRect();
    const px = r.left + (r.width * x(at)) / W;
    const py = r.top + (r.height * (p.value === null ? H / 2 : y(p.value))) / H;
    showTip(box, p.text, dayText(p.day), { x: px, y: py });
  };
  const hide = () => {
    cross.setAttribute('visibility', 'hidden');
    hideTip();
  };
  box.addEventListener('pointermove', (ev) => {
    const r = box.getBoundingClientRect();
    const rel = ((ev.clientX - r.left) / r.width) * W;
    let best = 0;
    points.forEach((_, i) => { if (Math.abs(x(i) - rel) < Math.abs(x(best) - rel)) best = i; });
    show(best);
  });
  box.addEventListener('pointerleave', hide);
  box.addEventListener('focus', () => show(at));
  box.addEventListener('blur', hide);
  box.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); show(at - 1); }
    if (ev.key === 'ArrowRight') { ev.preventDefault(); show(at + 1); }
  });
  wrap.append(
    h('div', { class: 'dv-line__axis' }, h('span', {}, format(top)), h('span', {}, format(low))),
    plot,
    h('div', { class: 'dv-line__days' }, h('span', {}, points.length ? dayText(points[0].day) : ''), h('span', {}, points.length ? dayText(points[points.length - 1].day) : '')),
  );
  return wrap;
}

export function sparkline(values) {
  const known = values.filter((v) => v !== null);
  if (known.length < 2) return null;
  const W = 120;
  const H = 32;
  const top = Math.max(...known);
  const low = Math.min(...known);
  const x = (i) => 2 + (i * (W - 4)) / (values.length - 1);
  const y = (v) => H - 3 - ((v - low) * (H - 6)) / (top - low || 1);
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v === null) { open = false; return; }
    d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
    open = true;
  });
  const box = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'dv-spark', 'aria-hidden': 'true', focusable: 'false' });
  box.append(svg('path', { d: d.trim(), class: 'dv-spark__path', 'vector-effect': 'non-scaling-stroke' }));
  return box;
}

export function dataTable({ caption, columns, rows }) {
  return h('div', { class: 'dv-table-wrap', tabindex: '0', role: 'region', 'aria-label': caption },
    h('table', { class: 'dv-table' },
      h('caption', { class: 'dv-table__caption' }, caption),
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col', class: c.numeric ? 'dv-num' : '' }, c.label)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell, i) => (i === 0 ? h('th', { scope: 'row' }, cell) : h('td', { class: columns[i].numeric ? 'dv-num' : '' }, cell))))))));
}

export function tableToggle(label, table) {
  return h('details', { class: 'dv-details' }, h('summary', { class: 'dv-details__summary' }, label), table);
}
