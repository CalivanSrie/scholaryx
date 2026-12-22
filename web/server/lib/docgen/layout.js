'use strict';

const { shape } = require('./shape');

const MM = 72 / 25.4;
const PAGE_SIZES = { A4: [595.28, 841.89] };
const MAX_PAGES = 20;
const MAX_TABLE_ROWS = 2000;

const STYLES = {
  heading1: { font: 'bold', size: 17, lead: 1.5 },
  heading2: { font: 'bold', size: 13.5, lead: 1.5 },
  paragraph: { font: 'regular', size: 12, lead: 1.65 },
  label: { font: 'bold', size: 12, lead: 1.65 },
  cell: { font: 'regular', size: 10.5, lead: 1.5 },
  head: { font: 'bold', size: 10.5, lead: 1.5 },
  small: { font: 'regular', size: 9, lead: 1.45 },
};

class LayoutError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const isThaiChar = (ch) => /[฀-๿]/.test(ch || '');
const isSpace = (s) => /^\s+$/.test(s);

function createShaper(fonts) {
  const cache = new Map();
  return (fontKey, text) => {
    const key = `${fontKey}\u0000${text}`;
    let hit = cache.get(key);
    if (!hit) {
      if (cache.size > 6000) cache.clear();
      hit = shape(fonts[fontKey], text);
      cache.set(key, hit);
    }
    return hit;
  };
}

function units(text) {
  const out = [];
  const words = new Intl.Segmenter('th', { granularity: 'word' });
  let prev = null;
  for (const { segment } of words.segment(text)) {
    const space = isSpace(segment);
    const breakBefore = !prev || space || prev.space || (isThaiChar(prev.text.slice(-1)) && isThaiChar(segment[0]));
    if (breakBefore) {
      prev = { text: segment, space };
      out.push(prev);
    } else prev.text += segment;
  }
  return out;
}

function graphemes(text) {
  return [...new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
}

function wrap(shapeText, fonts, style, text, width) {
  const font = fonts[style.font];
  const scale = style.size / font.unitsPerEm;
  const lines = [];
  const measure = (t) => {
    const run = shapeText(style.font, t);
    return { run, w: run.advance * scale };
  };
  for (const para of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    let line = [];
    let w = 0;
    const flush = () => {
      while (line.length && line[line.length - 1].space) w -= line.pop().w;
      lines.push({ pieces: line, width: Math.max(0, w) });
      line = [];
      w = 0;
    };
    for (const unit of units(para)) {
      if (unit.space) {
        if (line.length) {
          const m = measure(' ');
          line.push({ ...m, space: true });
          w += m.w;
        }
        continue;
      }
      const m = measure(unit.text);
      if (w + m.w > width && line.length) flush();
      if (m.w <= width) {
        line.push(m);
        w += m.w;
        continue;
      }
      for (const g of graphemes(unit.text)) {
        const part = measure(g);
        if (w + part.w > width && line.length) flush();
        line.push(part);
        w += part.w;
      }
    }
    flush();
  }
  return lines;
}

function createLayout({ page = {}, fonts, images = {} }) {
  const [pw, ph] = PAGE_SIZES[page.size] || PAGE_SIZES.A4;
  const landscape = page.orientation === 'landscape';
  const width = landscape ? ph : pw;
  const height = landscape ? pw : ph;
  const margins = page.margins || {};
  const m = {
    top: (Number(margins.top) || 20) * MM,
    right: (Number(margins.right) || 20) * MM,
    bottom: (Number(margins.bottom) || 20) * MM,
    left: (Number(margins.left) || 20) * MM,
  };
  const contentW = width - m.left - m.right;
  const shapeText = createShaper(fonts);
  const pages = [[]];
  let y = m.top;
  const bottom = height - m.bottom;

  const newPage = () => {
    if (pages.length >= MAX_PAGES) throw new LayoutError('too_many_pages');
    pages.push([]);
    y = m.top;
  };
  const ensure = (h) => {
    if (y + h > bottom + 0.01 && y > m.top + 0.01) newPage();
  };
  const put = (item) => pages[pages.length - 1].push(item);

  function lineBox(style) {
    const font = fonts[style.font];
    const lh = style.size * style.lead;
    const content = (style.size * (font.ascender - font.descender)) / font.unitsPerEm;
    return { lh, baseline: (lh - content) / 2 + (style.size * font.ascender) / font.unitsPerEm };
  }

  function emitLine(line, style, x0, top, boxW, align) {
    const font = fonts[style.font];
    const scale = style.size / font.unitsPerEm;
    const { baseline } = lineBox(style);
    let x = x0 + (align === 'center' ? (boxW - line.width) / 2 : align === 'right' ? boxW - line.width : 0);
    const glyphs = [];
    for (const piece of line.pieces) {
      for (const g of piece.run.glyphs) glyphs.push({ gid: g.gid, text: g.text, x: x + g.x * scale, y: top + baseline - g.y * scale });
      x += piece.w;
    }
    if (glyphs.length) put({ t: 'text', font: style.font, size: style.size, glyphs });
  }

  function textBlock(text, style, { align = 'left', x0 = m.left, boxW = contentW } = {}) {
    const { lh } = lineBox(style);
    for (const line of wrap(shapeText, fonts, style, text, boxW)) {
      ensure(lh);
      emitLine(line, style, x0, y, boxW, align);
      y += lh;
    }
  }

  function heading(b) {
    const style = b.level === 2 ? STYLES.heading2 : STYLES.heading1;
    y += style.size * 0.3;
    textBlock(b.text, style, { align: b.align || 'center' });
    y += style.size * 0.35;
  }

  function paragraph(b) {
    textBlock(b.text, STYLES.paragraph, { align: b.align || 'left' });
    y += STYLES.paragraph.size * 0.5;
  }

  function fields(b) {
    const labelW = contentW * 0.34;
    const gap = 10;
    const valueW = contentW - labelW - gap;
    const { lh } = lineBox(STYLES.paragraph);
    for (const row of b.rows || []) {
      const left = wrap(shapeText, fonts, STYLES.label, row.label, labelW);
      const right = wrap(shapeText, fonts, STYLES.paragraph, row.value, valueW);
      const n = Math.max(left.length, right.length);
      ensure(n * lh);
      left.forEach((line, i) => emitLine(line, STYLES.label, m.left, y + i * lh, labelW, 'left'));
      right.forEach((line, i) => emitLine(line, STYLES.paragraph, m.left + labelW + gap, y + i * lh, valueW, 'left'));
      y += n * lh;
    }
    y += STYLES.paragraph.size * 0.5;
  }

  function table(b) {
    const columns = (b.columns || []).slice(0, 12);
    if (!columns.length) return;
    const rows = b.rows || [];
    if (rows.length > MAX_TABLE_ROWS) throw new LayoutError('too_many_rows');
    const weights = columns.map((c) => Math.max(0.2, Math.min(10, Number(c.width) || 1)));
    const total = weights.reduce((a, b2) => a + b2, 0);
    const widths = weights.map((wt) => (contentW * wt) / total);
    const pad = 4;
    const cellBox = lineBox(STYLES.cell);
    const draw = (cells, style, isHead) => {
      const wrapped = cells.map((c, i) => wrap(shapeText, fonts, style, c, widths[i] - pad * 2));
      const n = Math.max(1, ...wrapped.map((l) => l.length));
      const h = n * cellBox.lh + pad * 2;
      return { wrapped, h, style, isHead };
    };
    const header = draw(columns.map((c) => c.label || ''), STYLES.head, true);
    const paint = (row) => {
      let x = m.left;
      row.wrapped.forEach((lines, i) => {
        const align = columns[i].align === 'right' ? 'right' : columns[i].align === 'center' ? 'center' : 'left';
        lines.forEach((line, k) => emitLine(line, row.style, x + pad, y + pad + k * cellBox.lh, widths[i] - pad * 2, align));
        x += widths[i];
      });
      y += row.h;
      put({ t: 'line', x1: m.left, y1: y, x2: m.left + contentW, y2: y, w: row.isHead ? 0.8 : 0.4, gray: row.isHead ? 0.2 : 0.7 });
    };
    ensure(header.h + cellBox.lh + pad * 2);
    put({ t: 'line', x1: m.left, y1: y, x2: m.left + contentW, y2: y, w: 0.8, gray: 0.2 });
    paint(header);
    for (const cells of rows) {
      const row = draw(columns.map((_, i) => String(cells[i] === undefined || cells[i] === null ? '' : cells[i])), STYLES.cell, false);
      if (y + row.h > bottom + 0.01) {
        newPage();
        put({ t: 'line', x1: m.left, y1: y, x2: m.left + contentW, y2: y, w: 0.8, gray: 0.2 });
        paint(header);
      }
      paint(row);
    }
    y += STYLES.paragraph.size * 0.6;
  }

  function signature(b) {
    const colW = Math.min(contentW, 230);
    const align = b.align || 'right';
    const x0 = align === 'left' ? m.left : align === 'center' ? m.left + (contentW - colW) / 2 : m.left + contentW - colW;
    const { lh } = lineBox(STYLES.paragraph);
    const lines = [b.name ? `(${b.name})` : '', b.title || ''].filter(Boolean);
    ensure(44 + lines.length * lh);
    y += 36;
    put({ t: 'line', x1: x0 + 20, y1: y, x2: x0 + colW - 20, y2: y, w: 0.6, gray: 0.35, dash: true });
    y += 6;
    for (const text of lines) textBlock(text, STYLES.paragraph, { align: 'center', x0, boxW: colW });
    y += STYLES.paragraph.size * 0.5;
  }

  function qr(b, data) {
    if (!data || !data.matrix) return;
    const size = Math.max(14, Math.min(50, Number(b.size) || 24)) * MM;
    const n = data.matrix.length;
    const cell = size / (n + 2);
    const align = b.align || 'left';
    const capStyle = STYLES.small;
    const capW = Math.min(contentW, 240);
    const caption = b.text ? wrap(shapeText, fonts, capStyle, b.text, capW) : [];
    const { lh } = lineBox(capStyle);
    ensure(size + caption.length * lh + 4);
    const x0 = align === 'right' ? m.left + contentW - size : align === 'center' ? m.left + (contentW - size) / 2 : m.left;
    data.matrix.forEach((row, r) => {
      let c = 0;
      while (c < n) {
        if (!row[c]) {
          c += 1;
          continue;
        }
        let end = c;
        while (end < n && row[end]) end += 1;
        put({ t: 'rect', x: x0 + (c + 1) * cell, y: y + (r + 1) * cell, w: (end - c) * cell, h: cell, gray: 0 });
        c = end;
      }
    });
    y += size + 2;
    const capX = align === 'right' ? m.left + contentW - capW : align === 'center' ? m.left + (contentW - capW) / 2 : m.left;
    for (const line of caption) {
      emitLine(line, capStyle, capX, y, capW, align);
      y += lh;
    }
    y += STYLES.paragraph.size * 0.5;
  }

  function image(b) {
    const img = images[b.source || 'logo'];
    if (!img) return;
    const w = Math.max(5, Math.min(contentW / MM, Number(b.width) || 25)) * MM;
    const h = (w * img.height) / img.width;
    ensure(h);
    const align = b.align || 'center';
    const x = align === 'left' ? m.left : align === 'right' ? m.left + contentW - w : m.left + (contentW - w) / 2;
    put({ t: 'image', name: b.source || 'logo', x, y, w, h });
    y += h + STYLES.paragraph.size * 0.5;
  }

  function spacer(b) {
    y += Math.max(0, Math.min(80, Number(b.size) || 6)) * MM;
  }

  function add(block, data = {}) {
    if (block.type === 'heading') heading(block);
    else if (block.type === 'paragraph') paragraph(block);
    else if (block.type === 'fields') fields(block);
    else if (block.type === 'table') table(block);
    else if (block.type === 'signature') signature(block);
    else if (block.type === 'qr') qr(block, data.qr);
    else if (block.type === 'image') image(block);
    else if (block.type === 'spacer') spacer(block);
  }

  return { add, result: () => ({ width, height, pages }) };
}

const DEMO_MARKS = [
  { text: 'DEMO', style: { font: 'bold', size: 110, lead: 1.2 }, gray: 0.86, at: 0.5 },
  { text: 'DEMO · ตัวอย่างเพื่อทดลองใช้ ไม่ใช่เอกสารจริง · Sample only, not a real document', style: { font: 'bold', size: 10, lead: 1.4 }, gray: 0.45, at: 0.025 },
];

function markDemo(layout, fonts) {
  const shapeText = createShaper(fonts);
  const width = layout.width * 0.9;
  for (const items of layout.pages) {
    const marks = [];
    for (const { text, style, gray, at } of DEMO_MARKS) {
      const font = fonts[style.font];
      const scale = style.size / font.unitsPerEm;
      const lines = wrap(shapeText, fonts, style, text, width);
      const lh = style.size * style.lead;
      let top = layout.height * at - (at > 0.1 ? (lines.length * lh) / 2 : 0);
      for (const line of lines) {
        let x = (layout.width - line.width) / 2;
        const glyphs = [];
        for (const piece of line.pieces) {
          for (const g of piece.run.glyphs) glyphs.push({ gid: g.gid, text: g.text, x: x + g.x * scale, y: top + (style.size * font.ascender) / font.unitsPerEm - g.y * scale });
          x += piece.w;
        }
        if (glyphs.length) marks.push({ t: 'text', font: style.font, size: style.size, gray, glyphs });
        top += lh;
      }
    }
    items.unshift(...marks);
  }
  return layout;
}

function layoutDocument({ page, blocks, fonts, qr = null, images = {} }) {
  const doc = createLayout({ page, fonts, images });
  for (const block of blocks) doc.add(block, { qr });
  return doc.result();
}

module.exports = { layoutDocument, markDemo, wrap, units, createShaper, LayoutError, MAX_PAGES, MAX_TABLE_ROWS, MM, STYLES };
