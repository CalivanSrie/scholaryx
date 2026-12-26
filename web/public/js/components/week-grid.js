import { h } from '../core/dom.js';

const FIRST_HOUR = 8;
const LAST_HOUR = 21;
const STEP = 30;
const WORK_DAYS = [1, 2, 3, 4, 5];

const minutes = (clock) => {
  const [hh, mm] = String(clock).split(':');
  return Number(hh) * 60 + Number(mm);
};

function hourRange(items) {
  let first = FIRST_HOUR;
  let last = LAST_HOUR;
  for (const item of items) {
    first = Math.min(first, Math.floor(minutes(item.start) / 60));
    last = Math.max(last, Math.ceil(minutes(item.end) / 60));
  }
  return { first, last };
}

function lanesOf(items) {
  const lanes = [];
  const sorted = [...items].sort((a, b) => minutes(a.start) - minutes(b.start) || minutes(a.end) - minutes(b.end));
  const placed = sorted.map((item) => {
    let lane = lanes.findIndex((end) => end <= minutes(item.start));
    if (lane < 0) lane = lanes.length;
    lanes[lane] = minutes(item.end);
    return { item, lane };
  });
  return { placed, count: Math.max(1, lanes.length) };
}

function markClashes(items) {
  const clashing = new Set();
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
    if (a.day === b.day && minutes(a.start) < minutes(b.end) && minutes(b.start) < minutes(a.end)) {
      clashing.add(a);
      clashing.add(b);
    }
  }));
  return clashing;
}

const timeText = (item) => `${item.start}–${item.end}`;

const linesOf = (item) => (item.lines || []).filter(Boolean).map((line) => h('span', { class: 'wk-item__line' }, line));

const blockOf = (item, clashing, clashLabel, attrs) => {
  const tag = item.onOpen ? 'button' : 'div';
  const lines = linesOf(item);
  const warn = clashing.has(item) && clashLabel ? h('span', { class: 'wk-item__warn' }, clashLabel) : null;
  const node = h(tag, {
    ...attrs,
    class: ['wk-item', item.kind ? `wk-item--${item.kind}` : '', clashing.has(item) ? 'wk-item--clash' : ''].filter(Boolean).join(' '),
    ...(item.onOpen ? { type: 'button' } : {}),
  }, lines, warn);
  if (item.onOpen) node.addEventListener('click', () => item.onOpen(item));
  return node;
};

function wideRow({ day, label, items, first, columns, clashing, clashLabel }) {
  const { placed, count } = lanesOf(items);
  const track = h('div', { class: 'wk-track', style: `--wk-lanes:${count}` });
  for (const { item, lane } of placed) {
    const from = Math.floor((minutes(item.start) - first * 60) / STEP) + 1;
    const to = Math.max(from + 1, Math.ceil((minutes(item.end) - first * 60) / STEP) + 1);
    track.append(blockOf(item, clashing, clashLabel, {
      title: [item.title, timeText(item)].filter(Boolean).join(' · '),
      style: `grid-column:${from} / ${Math.min(to, columns + 1)};grid-row:${lane + 1}`,
    }));
  }
  return h('div', { class: 'wk-row', dataset: { day } }, h('div', { class: 'wk-day' }, label), track);
}

function narrowDay({ label, items, clashing, clashLabel, level = 3 }) {
  const sorted = [...items].sort((a, b) => minutes(a.start) - minutes(b.start));
  return h('section', { class: 'wk-list__day' },
    h(`h${level}`, { class: 'wk-list__title' }, label),
    h('ul', { class: 'wk-list__items' }, sorted.map((item) => h('li', { class: `wk-list__item${item.kind ? ` wk-list__item--${item.kind}` : ''}${clashing.has(item) ? ' wk-item--clash' : ''}` },
      h('span', { class: 'wk-list__time' }, timeText(item)),
      h('span', { class: 'wk-list__text' },
        item.onOpen ? h('button', { type: 'button', class: 'wk-list__open', onclick: () => item.onOpen(item) }, linesOf(item)) : linesOf(item),
        item.title ? h('span', { class: 'wk-item__line wk-item__line--title' }, item.title) : null,
        clashing.has(item) && clashLabel ? h('span', { class: 'wk-item__warn' }, clashLabel) : null)))));
}

export function renderWeekGrid({ items = [], dayLabel = String, hourLabel = (hour) => String(hour).padStart(2, '0'), clashLabel = '', headingLevel = 3 } = {}) {
  const valid = items.filter((item) => Number.isInteger(item.day) && minutes(item.start) < minutes(item.end));
  const { first, last } = hourRange(valid);
  const columns = ((last - first) * 60) / STEP;
  const days = [...new Set([...WORK_DAYS, ...valid.map((item) => item.day)])].sort((a, b) => a - b);
  const clashing = markClashes(valid);
  const byDay = (day) => valid.filter((item) => item.day === day);

  const hours = h('div', { class: 'wk-hours', style: `--wk-cols:${columns}` },
    Array.from({ length: last - first }, (_, i) => h('span', { class: 'wk-hour' }, hourLabel(first + i))));
  const head = h('div', { class: 'wk-row wk-row--head' }, h('div', { class: 'wk-day' }), hours);
  const rows = days.map((day) => wideRow({ day, label: dayLabel(day), items: byDay(day), first, columns, clashing, clashLabel }));

  return h('div', { class: 'wk', style: `--wk-cols:${columns}` },
    h('div', { class: 'wk-wide' }, head, rows),
    h('div', { class: 'wk-list' }, days.filter((day) => byDay(day).length).map((day) => narrowDay({ label: dayLabel(day), items: byDay(day), clashing, clashLabel, level: headingLevel }))));
}
