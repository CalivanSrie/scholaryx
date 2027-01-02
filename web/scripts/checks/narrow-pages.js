// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const CHAR = 6;

const PAGE = `
class El {
  constructor(tag) { this.tag = tag; this.heard = {}; this.attrs = {}; this.children = []; this.parent = null; this.style = {}; this.dataset = {}; this.hidden = false; this.text = ''; this.offsetWidth = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  get textContent() { return this.text; }
  set textContent(v) { this.text = String(v); }
  append(...c) { for (const x of c.flat()) { if (x instanceof El) x.parent = this; this.children.push(x); } }
  replaceChildren(...c) { this.children = []; this.append(...c); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  addEventListener(k, f) { (this.heard[k] ||= []).push(f); }
  hasAttribute(k) { return k in this.attrs; }
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  getComputedTextLength() { return this.text.length * ${CHAR}; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}
globalThis.Node = El;
globalThis.document = { cookie: '', documentElement: new El('html'), body: new El('body'), createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), createTextNode: (t) => String(t), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { pathname: '/grades', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/grades', search: '', hash: '', protocol: 'http:' };
globalThis.window = globalThis;
globalThis.getComputedStyle = () => ({ fontSize: '16px' });
`;

const WEEK = `${PAGE}
const { renderWeekGrid } = await import(new URL('./js/components/week-grid.js', import.meta.url).href);
const opened = [];
const items = [['A', 1, '09:00', '12:00'], ['B', 1, '10:00', '11:00'], ['C', 3, '13:00', '16:00']].map(([name, day, start, end]) => ({ day, start, end, title: name, lines: [name], onOpen: (item) => opened.push(item.title) }));
items.push({ day: 4, start: '09:00', end: '10:00', title: 'D', lines: ['D'] });
const all = (el) => [el, ...el.children.filter((c) => c instanceof El).flatMap(all)];
const [wide, list] = renderWeekGrid({ items }).children;
const out = [wide, list].map((part) => {
  opened.length = 0;
  const buttons = all(part).filter((e) => e.tag === 'button');
  for (const b of buttons) for (const f of b.heard.click || []) f({});
  return { buttons: buttons.length, opened: [...opened].sort() };
});
console.log(JSON.stringify(out));
process.exit(0);
`;

const COUNTS = `${PAGE}
const common = await import(new URL('./js/pages/activities-common.js', import.meta.url).href);
const sessions = [{ id: 's1', date: '2026-12-09', start: '09:00', end: '12:00' }, { id: 's2', date: '2026-12-10', start: '13:00', end: '16:00' }];
console.log(JSON.stringify({ names: sessions.map(common.sessionText), text: common.sessionCounts?.(sessions, [{ sessionId: 's2', count: 4 }, { sessionId: 's1', count: 7 }]) || '' }));
process.exit(0);
`;

const CHART = `${PAGE}
const { renderTrend } = await import(new URL('./js/pages/grades-trend.js', import.meta.url).href);
const out = [];
for (const [width, count] of [[300, 3], [300, 8], [240, 3], [240, 12], [700, 3], [1200, 8]]) {
  const box = new El('div');
  box.clientWidth = width;
  const legend = new El('ul');
  const section = new El('section');
  section.querySelector = (s) => (s === '#gp-chart' ? box : legend);
  const terms = Array.from({ length: count }, (_, i) => ({ termId: String(i), name: { th: 'ภาคเรียนที่ ' + ((i % 2) + 1) + '/' + (2565 + Math.floor(i / 2)), en: 'Semester ' + ((i % 2) + 1) + '/' + (2022 + Math.floor(i / 2)) }, term: { gpa: 3 }, cumulative: { gpa: 3 } }));
  renderTrend(section, { terms });
  const labels = box.children[0].children.filter((c) => c.tag === 'text' && !c.attrs['dominant-baseline']);
  out.push({ width, count, height: Number(box.children[0].attrs.height), labels: labels.map((l) => ({ text: l.text, x: Number(l.attrs.x), y: Number(l.attrs.y), anchor: l.attrs['text-anchor'] })) });
}
console.log(JSON.stringify(out));
process.exit(0);
`;

function draw(root, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-narrow-'));
  try {
    fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(dir, 'draw.mjs'), script);
    const r = spawnSync(process.execPath, [path.join(dir, 'draw.mjs')], { encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) throw new Error(`the page did not draw: ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function narrowPagesChecks({ check, root }) {
  await check('narrow pages: the term names under the grade trend never touch each other or leave the chart, and three terms keep all their names on a phone', () => {
    for (const { width, count, height, labels } of draw(root, CHART)) {
      const at = `${count} terms at ${width} px`;
      const boxes = labels.map((l) => {
        const w = l.text.length * CHAR;
        const from = l.x - { start: 0, middle: w / 2, end: w }[l.anchor];
        return { ...l, from, to: from + w };
      });
      assert.ok(boxes.length, at);
      for (const b of boxes) assert.ok(b.from >= 0 && b.to <= width && b.y < height, `${at}: "${b.text}" leaves the chart`);
      for (const a of boxes) for (const b of boxes) if (a !== b && a.y === b.y && a.from <= b.from) assert.ok(a.to < b.from, `${at}: "${a.text}" touches "${b.text}"`);
      if (count === 3) assert.equal(new Set(boxes.map((b) => b.x)).size, 3, `${at}: a term lost its name`);
    }
  });

  await check('narrow pages: every grid on the graduation page may get narrower than its tables, so the page never scrolls sideways', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'graduation.css'), 'utf8');
    const grids = [...css.matchAll(/([^{}]+)\{([^{}]*display: grid;[^{}]*)\}/g)];
    assert.ok(grids.length > 5);
    const stiff = grids.filter((m) => !/grid-template-columns: (?:minmax\(0, 1fr\)|repeat\(auto-fit, minmax\(min\(100%, )/.test(m[2])).map((m) => m[1].trim());
    assert.deepEqual(stiff, []);
  });

  await check('narrow pages: every grid on the fees page may get narrower than its tables, so a table scrolls in its own box instead of being cut off', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'fees.css'), 'utf8');
    const grids = [...css.matchAll(/([^{}]+)\{([^{}]*display: grid;[^{}]*)\}/g)];
    assert.ok(grids.length > 10);
    const stiff = grids.filter((m) => !/grid-template-columns: (?:minmax\(0, |repeat\(auto-fill, minmax\(min\(100%, )/.test(m[2])).map((m) => m[1].trim());
    assert.deepEqual(stiff, []);
  });

  await check('narrow pages: every grid on the activities pages may get narrower than its tables, so the activity transcript stays inside its panel', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'activities.css'), 'utf8');
    const grids = [...css.matchAll(/([^{}]+)\{([^{}]*display: grid;[^{}]*)\}/g)];
    assert.ok(grids.length > 5);
    const stiff = grids.filter((m) => !/grid-template-columns: (?:minmax\(0, |repeat\(auto-fill, minmax\(min\(100%, )/.test(m[2])).map((m) => m[1].trim());
    assert.deepEqual(stiff, []);
  });

  await check('narrow pages: a class in the phone list of the week opens its details, the same as in the wide table', () => {
    const [wide, list] = draw(root, WEEK);
    assert.deepEqual(wide, { buttons: 3, opened: ['A', 'B', 'C'] });
    assert.deepEqual(list, wide);
  });

  await check('narrow pages: a status label in a table keeps its words whole, and the table scrolls instead of squeezing it', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'components', 'status-tag.css'), 'utf8');
    const rule = css.match(/\.table-scroll \.status-tag \{([^}]*)\}/);
    assert.ok(rule, 'no rule for labels in tables');
    assert.match(rule[1], /(?:^|[; ])width: max-content;/);
    assert.match(rule[1], /max-width: \d+rem;/);
    assert.match(rule[1], /overflow-wrap: break-word;/);
  });

  await check('activities office: the people list heads its status column "Status", and the check-ins are counted by the date and time of each session', () => {
    const { names, text } = draw(root, COUNTS);
    assert.equal(text, `${names[1]}: 4 · ${names[0]}: 7`);
    const office = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'activities-office.js'), 'utf8');
    const heads = office.match(/const heads = \[(.*)\];/);
    assert.ok(heads && heads[1].includes("t('activities.statusLabel')") && !heads[1].includes('activities.signUps.'));
    assert.ok(office.includes('sessionCounts(a.sessions, data.sessions)') && !office.includes('${s.sessionId}'));
  });
}

module.exports = { narrowPagesChecks };
