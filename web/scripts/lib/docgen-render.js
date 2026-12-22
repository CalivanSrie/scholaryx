'use strict';

const { toPath } = require('../../server/lib/docgen/ttf');
const { createCanvas, flatten } = require('./raster');

function layoutPng(layout, fonts, { page = 0, scale = 1.5, marks = false } = {}) {
  const c = createCanvas(Math.round(layout.width * scale), Math.round(layout.height * scale));
  for (const it of layout.pages[page] || []) {
    if (it.t === 'rect') c.rect(it.x * scale, it.y * scale, it.w * scale, it.h * scale, [0, 0, 0]);
    else if (it.t === 'line') {
      const g = Math.round((it.gray || 0) * 255);
      c.rect(Math.min(it.x1, it.x2) * scale, it.y1 * scale - 0.5, Math.abs(it.x2 - it.x1) * scale, Math.max(1, (it.w || 0.5) * scale), [g, g, g]);
    } else if (it.t === 'image') c.rect(it.x * scale, it.y * scale, it.w * scale, it.h * scale, [230, 230, 230]);
    else if (it.t === 'text') {
      const font = fonts[it.font];
      const s = it.size / font.unitsPerEm;
      for (const g of it.glyphs) {
        const color = marks && !g.text ? [200, 0, 0] : [0, 0, 0];
        c.fill(flatten(toPath(font.outline(g.gid)), (x, y) => [(g.x + x * s) * scale, (g.y - y * s) * scale]), color);
      }
    }
  }
  return c.png();
}

module.exports = { layoutPng };
