'use strict';

const { toPath } = require('./ttf');

const num = (v) => String(Math.round(v * 100) / 100);

function glyphPath(font, gid, x, y, scale) {
  const d = [];
  for (const s of toPath(font.outline(gid))) {
    if (s.op === 'M' || s.op === 'L') d.push(`${s.op}${num(x + s.x * scale)} ${num(y - s.y * scale)}`);
    else if (s.op === 'Q') d.push(`Q${num(x + s.cx * scale)} ${num(y - s.cy * scale)} ${num(x + s.x * scale)} ${num(y - s.y * scale)}`);
    else d.push('Z');
  }
  return d.join('');
}

function pageSvg(layout, index, fonts) {
  const items = layout.pages[index] || [];
  const body = [];
  for (const item of items) {
    if (item.t === 'rect') body.push(`<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" fill="#000"/>`);
    else if (item.t === 'line') {
      const gray = Math.round((item.gray || 0) * 255);
      body.push(`<line x1="${num(item.x1)}" y1="${num(item.y1)}" x2="${num(item.x2)}" y2="${num(item.y2)}" stroke="rgb(${gray},${gray},${gray})" stroke-width="${num(item.w || 0.5)}"${item.dash ? ' stroke-dasharray="2 2"' : ''}/>`);
    } else if (item.t === 'image') body.push(`<rect x="${num(item.x)}" y="${num(item.y)}" width="${num(item.w)}" height="${num(item.h)}" fill="none" stroke="#999"/>`);
    else if (item.t === 'text') {
      const font = fonts[item.font];
      const scale = item.size / font.unitsPerEm;
      const d = item.glyphs.map((g) => glyphPath(font, g.gid, g.x, g.y, scale)).join('');
      if (d) body.push(`<path d="${d}" fill="#000"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(layout.width)} ${num(layout.height)}" width="${num(layout.width)}" height="${num(layout.height)}"><rect width="100%" height="100%" fill="#fff"/>${body.join('')}</svg>`;
}

module.exports = { pageSvg, glyphPath };
