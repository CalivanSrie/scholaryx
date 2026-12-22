'use strict';

const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function createCanvas(width, height) {
  const rgb = new Uint8Array(width * height * 3).fill(255);
  function blend(x, y, alpha, color) {
    if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
    const a = Math.min(1, alpha);
    const i = (y * width + x) * 3;
    for (let k = 0; k < 3; k++) rgb[i + k] = Math.round(rgb[i + k] * (1 - a) + color[k] * a);
  }
  function fill(polygons, color = [0, 0, 0]) {
    const edges = [];
    let minY = Infinity;
    let maxY = -Infinity;
    for (const poly of polygons) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        if (a[1] === b[1]) continue;
        edges.push(a[1] < b[1] ? { x0: a[0], y0: a[1], x1: b[0], y1: b[1], dir: 1 } : { x0: b[0], y0: b[1], x1: a[0], y1: a[1], dir: -1 });
        minY = Math.min(minY, a[1], b[1]);
        maxY = Math.max(maxY, a[1], b[1]);
      }
    }
    if (!edges.length) return;
    const S = 4;
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(height - 1, Math.ceil(maxY));
    const row = new Float32Array(width + 2);
    for (let y = y0; y <= y1; y++) {
      row.fill(0);
      let touched = false;
      for (let s = 0; s < S; s++) {
        const sy = y + (s + 0.5) / S;
        const hits = [];
        for (const e of edges) {
          if (sy < e.y0 || sy >= e.y1) continue;
          hits.push({ x: e.x0 + ((sy - e.y0) / (e.y1 - e.y0)) * (e.x1 - e.x0), dir: e.dir });
        }
        if (!hits.length) continue;
        hits.sort((a, b) => a.x - b.x);
        let wind = 0;
        for (let k = 0; k < hits.length - 1; k++) {
          wind += hits[k].dir;
          if (!wind) continue;
          const xa = Math.max(0, hits[k].x);
          const xb = Math.min(width, hits[k + 1].x);
          if (xb <= xa) continue;
          touched = true;
          const ia = Math.floor(xa);
          const ib = Math.floor(xb);
          if (ia === ib) row[ia] += (xb - xa) / S;
          else {
            row[ia] += (ia + 1 - xa) / S;
            for (let x = ia + 1; x < ib; x++) row[x] += 1 / S;
            if (ib < width) row[ib] += (xb - ib) / S;
          }
        }
      }
      if (touched) for (let x = 0; x < width; x++) if (row[x] > 0) blend(x, y, row[x], color);
    }
  }
  function rect(x, y, w, h, color) {
    fill([[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]], color);
  }
  function png() {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
      raw[y * (width * 3 + 1)] = 0;
      Buffer.from(rgb.buffer, y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  }
  return { width, height, fill, rect, png };
}

function flatten(path, transform) {
  const polys = [];
  let cur = null;
  let last = [0, 0];
  for (const s of path) {
    if (s.op === 'M') {
      cur = [transform(s.x, s.y)];
      polys.push(cur);
      last = [s.x, s.y];
    } else if (s.op === 'L') {
      cur.push(transform(s.x, s.y));
      last = [s.x, s.y];
    } else if (s.op === 'Q') {
      for (let k = 1; k <= 8; k++) {
        const t = k / 8;
        const x = (1 - t) * (1 - t) * last[0] + 2 * (1 - t) * t * s.cx + t * t * s.x;
        const y = (1 - t) * (1 - t) * last[1] + 2 * (1 - t) * t * s.cy + t * t * s.y;
        cur.push(transform(x, y));
      }
      last = [s.x, s.y];
    }
  }
  return polys.filter((p) => p.length > 2);
}

module.exports = { createCanvas, flatten, crc32 };
