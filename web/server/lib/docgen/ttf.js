'use strict';

const { readLayout } = require('./opentype');

function tableDirectory(buf) {
  if (buf.length < 12) throw new Error('font: too short');
  const version = buf.readUInt32BE(0);
  if (version !== 0x00010000 && version !== 0x74727565) throw new Error('font: not a TrueType font');
  const count = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = buf.toString('latin1', at, at + 4);
    const offset = buf.readUInt32BE(at + 8);
    const length = buf.readUInt32BE(at + 12);
    if (offset + length > buf.length) throw new Error(`font: table ${tag} out of range`);
    tables[tag] = { offset, length };
  }
  for (const tag of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'loca', 'glyf']) if (!tables[tag]) throw new Error(`font: no ${tag} table`);
  return tables;
}

function readCmap(buf, start) {
  const count = buf.readUInt16BE(start + 2);
  const subs = [];
  for (let i = 0; i < count; i++) {
    const at = start + 4 + i * 8;
    subs.push({ platform: buf.readUInt16BE(at), encoding: buf.readUInt16BE(at + 2), offset: start + buf.readUInt32BE(at + 4) });
  }
  const rank = (s) => {
    const format = buf.readUInt16BE(s.offset);
    if (format === 12 && ((s.platform === 3 && s.encoding === 10) || s.platform === 0)) return 3;
    if (format === 4 && ((s.platform === 3 && s.encoding === 1) || s.platform === 0)) return 2;
    return 0;
  };
  const best = subs.filter((s) => rank(s) > 0).sort((a, b) => rank(b) - rank(a))[0];
  if (!best) throw new Error('font: no Unicode cmap');
  const map = new Map();
  const o = best.offset;
  if (buf.readUInt16BE(o) === 12) {
    const groups = buf.readUInt32BE(o + 12);
    for (let i = 0; i < groups; i++) {
      const g = o + 16 + i * 12;
      const first = buf.readUInt32BE(g);
      const last = buf.readUInt32BE(g + 4);
      const gid = buf.readUInt32BE(g + 8);
      for (let c = first; c <= last && c - first < 0x10000; c++) map.set(c, gid + (c - first));
    }
    return map;
  }
  const segX2 = buf.readUInt16BE(o + 6);
  const ends = o + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const ranges = deltas + segX2;
  for (let i = 0; i < segX2 / 2; i++) {
    const end = buf.readUInt16BE(ends + i * 2);
    const begin = buf.readUInt16BE(starts + i * 2);
    const delta = buf.readInt16BE(deltas + i * 2);
    const rangeAt = ranges + i * 2;
    const range = buf.readUInt16BE(rangeAt);
    for (let c = begin; c <= end && c !== 0xffff; c++) {
      let gid;
      if (range === 0) gid = (c + delta) & 0xffff;
      else {
        const at = rangeAt + range + (c - begin) * 2;
        gid = at + 2 <= buf.length ? buf.readUInt16BE(at) : 0;
        if (gid) gid = (gid + delta) & 0xffff;
      }
      if (gid) map.set(c, gid);
    }
  }
  return map;
}

function readName(buf, start, id) {
  const count = buf.readUInt16BE(start + 2);
  const strings = start + buf.readUInt16BE(start + 4);
  for (let i = 0; i < count; i++) {
    const at = start + 6 + i * 12;
    if (buf.readUInt16BE(at + 6) !== id) continue;
    const platform = buf.readUInt16BE(at);
    const length = buf.readUInt16BE(at + 8);
    const offset = strings + buf.readUInt16BE(at + 10);
    if (platform === 3 || platform === 0) {
      let s = '';
      for (let k = 0; k + 1 < length; k += 2) s += String.fromCharCode(buf.readUInt16BE(offset + k));
      return s;
    }
    return buf.toString('latin1', offset, offset + length);
  }
  return '';
}

function parseFont(buf) {
  const tables = tableDirectory(buf);
  const at = (tag) => tables[tag].offset;
  const unitsPerEm = buf.readUInt16BE(at('head') + 18);
  const bbox = [0, 2, 4, 6].map((k) => buf.readInt16BE(at('head') + 36 + k));
  const longLoca = buf.readInt16BE(at('head') + 50) === 1;
  const ascender = buf.readInt16BE(at('hhea') + 4);
  const descender = buf.readInt16BE(at('hhea') + 6);
  const lineGap = buf.readInt16BE(at('hhea') + 8);
  const metricsCount = buf.readUInt16BE(at('hhea') + 34);
  const numGlyphs = buf.readUInt16BE(at('maxp') + 4);
  const advances = new Uint16Array(numGlyphs);
  let last = 0;
  for (let g = 0; g < numGlyphs; g++) {
    if (g < metricsCount) last = buf.readUInt16BE(at('hmtx') + g * 4);
    advances[g] = last;
  }
  const loca = new Uint32Array(numGlyphs + 1);
  for (let g = 0; g <= numGlyphs; g++) loca[g] = longLoca ? buf.readUInt32BE(at('loca') + g * 4) : buf.readUInt16BE(at('loca') + g * 2) * 2;
  let capHeight = Math.round(ascender * 0.7);
  let fsType = 0;
  if (tables['OS/2']) {
    const os2 = at('OS/2');
    fsType = buf.readUInt16BE(os2 + 8);
    if (buf.readUInt16BE(os2) >= 2 && tables['OS/2'].length >= 90) capHeight = buf.readInt16BE(os2 + 88);
  }
  if (fsType & 0x0002 && !(fsType & 0x000c)) throw new Error('font: embedding not allowed');
  const italicAngle = tables.post ? buf.readInt32BE(at('post') + 4) / 65536 : 0;
  const postscriptName = (tables.name ? readName(buf, at('name'), 6) : '').replace(/[^\x21-\x7e]|[[\](){}<>/%]/g, '') || 'Font';
  const cmap = readCmap(buf, at('cmap'));
  const glyfStart = at('glyf');
  const glyphData = (gid) => (gid >= 0 && gid < numGlyphs && loca[gid + 1] > loca[gid] ? buf.subarray(glyfStart + loca[gid], glyfStart + loca[gid + 1]) : null);
  const font = {
    buf, tables, unitsPerEm, bbox, ascender, descender, lineGap, capHeight, italicAngle, postscriptName, numGlyphs, advances, cmap,
    glyphData,
    glyphId: (cp) => cmap.get(cp) || 0,
    advance: (gid) => advances[gid] || 0,
  };
  font.layout = readLayout(buf, tables);
  font.outline = (gid) => outline(font, gid, 0);
  return font;
}

function components(data) {
  const out = [];
  let at = 10;
  for (;;) {
    const flags = data.readUInt16BE(at);
    const gid = data.readUInt16BE(at + 2);
    at += 4;
    let dx = 0;
    let dy = 0;
    if (flags & 0x0001) {
      if (flags & 0x0002) {
        dx = data.readInt16BE(at);
        dy = data.readInt16BE(at + 2);
      }
      at += 4;
    } else {
      if (flags & 0x0002) {
        dx = data.readInt8(at);
        dy = data.readInt8(at + 1);
      }
      at += 2;
    }
    let m = [1, 0, 0, 1];
    const f2 = (o) => data.readInt16BE(o) / 16384;
    if (flags & 0x0008) {
      m = [f2(at), 0, 0, f2(at)];
      at += 2;
    } else if (flags & 0x0040) {
      m = [f2(at), 0, 0, f2(at + 2)];
      at += 4;
    } else if (flags & 0x0080) {
      m = [f2(at), f2(at + 2), f2(at + 4), f2(at + 6)];
      at += 8;
    }
    out.push({ gid, dx, dy, m, byPoints: !(flags & 0x0002) });
    if (!(flags & 0x0020)) break;
  }
  return out;
}

function simpleContours(data) {
  const contours = data.readInt16BE(0);
  const ends = [];
  for (let i = 0; i < contours; i++) ends.push(data.readUInt16BE(10 + i * 2));
  const points = contours ? ends[contours - 1] + 1 : 0;
  let at = 10 + contours * 2;
  at += 2 + data.readUInt16BE(at);
  const flags = [];
  while (flags.length < points) {
    const f = data[at++];
    flags.push(f);
    if (f & 8) {
      let n = data[at++];
      while (n-- > 0) flags.push(f);
    }
  }
  const xs = [];
  let x = 0;
  for (const f of flags) {
    if (f & 2) {
      const v = data[at++];
      x += f & 16 ? v : -v;
    } else if (!(f & 16)) {
      x += data.readInt16BE(at);
      at += 2;
    }
    xs.push(x);
  }
  const ys = [];
  let y = 0;
  for (const f of flags) {
    if (f & 4) {
      const v = data[at++];
      y += f & 32 ? v : -v;
    } else if (!(f & 32)) {
      y += data.readInt16BE(at);
      at += 2;
    }
    ys.push(y);
  }
  const out = [];
  let begin = 0;
  for (const end of ends) {
    const pts = [];
    for (let i = begin; i <= end; i++) pts.push({ x: xs[i], y: ys[i], on: Boolean(flags[i] & 1) });
    out.push(pts);
    begin = end + 1;
  }
  return out;
}

function outline(font, gid, depth) {
  const data = font.glyphData(gid);
  if (!data || depth > 6) return [];
  if (data.readInt16BE(0) >= 0) return simpleContours(data);
  const out = [];
  for (const c of components(data)) {
    for (const contour of outline(font, c.gid, depth + 1)) {
      out.push(contour.map((p) => ({ x: p.x * c.m[0] + p.y * c.m[2] + c.dx, y: p.x * c.m[1] + p.y * c.m[3] + c.dy, on: p.on })));
    }
  }
  return out;
}

function toPath(contours) {
  const out = [];
  for (const pts of contours) {
    if (!pts.length) continue;
    const n = pts.length;
    let startIndex = pts.findIndex((p) => p.on);
    let start;
    if (startIndex < 0) {
      start = { x: (pts[0].x + pts[1 % n].x) / 2, y: (pts[0].y + pts[1 % n].y) / 2 };
      startIndex = 0;
    } else start = pts[startIndex];
    const seg = [{ op: 'M', x: start.x, y: start.y }];
    let ctrl = null;
    for (let k = 1; k <= n; k++) {
      const p = pts[(startIndex + k) % n];
      if (p.on) {
        if (ctrl) seg.push({ op: 'Q', cx: ctrl.x, cy: ctrl.y, x: p.x, y: p.y });
        else seg.push({ op: 'L', x: p.x, y: p.y });
        ctrl = null;
      } else {
        if (ctrl) {
          const mid = { x: (ctrl.x + p.x) / 2, y: (ctrl.y + p.y) / 2 };
          seg.push({ op: 'Q', cx: ctrl.x, cy: ctrl.y, x: mid.x, y: mid.y });
        }
        ctrl = p;
      }
    }
    if (ctrl) seg.push({ op: 'Q', cx: ctrl.x, cy: ctrl.y, x: start.x, y: start.y });
    seg.push({ op: 'Z' });
    out.push(...seg);
  }
  return out;
}

function usedGlyphs(font, gids) {
  const keep = new Set([0]);
  const visit = (gid) => {
    if (keep.has(gid) && gid !== 0) return;
    keep.add(gid);
    const data = font.glyphData(gid);
    if (data && data.readInt16BE(0) < 0) for (const c of components(data)) visit(c.gid);
  };
  for (const g of gids) visit(g);
  return keep;
}

function checksum(buf) {
  let sum = 0;
  const padded = Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]);
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

function subset(font, gids) {
  const keep = usedGlyphs(font, gids);
  const { buf, tables, numGlyphs } = font;
  const parts = [];
  const loca = Buffer.alloc((numGlyphs + 1) * 4);
  let at = 0;
  for (let g = 0; g < numGlyphs; g++) {
    loca.writeUInt32BE(at, g * 4);
    const data = keep.has(g) ? font.glyphData(g) : null;
    if (data) {
      const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
      parts.push(padded);
      at += padded.length;
    }
  }
  loca.writeUInt32BE(at, numGlyphs * 4);
  const glyf = Buffer.concat(parts);
  const copy = (tag) => Buffer.from(buf.subarray(tables[tag].offset, tables[tag].offset + tables[tag].length));
  const head = copy('head');
  head.writeUInt32BE(0, 8);
  head.writeInt16BE(1, 50);
  const out = { head, hhea: copy('hhea'), hmtx: copy('hmtx'), maxp: copy('maxp'), loca, glyf };
  for (const tag of ['cvt ', 'fpgm', 'prep', 'OS/2', 'name']) if (tables[tag]) out[tag] = copy(tag);
  const post = Buffer.alloc(32);
  if (tables.post) buf.copy(post, 0, tables.post.offset, tables.post.offset + Math.min(32, tables.post.length));
  post.writeUInt32BE(0x00030000, 0);
  out.post = post;
  const tags = Object.keys(out).sort();
  const n = tags.length;
  let pow = 1;
  let log = 0;
  while (pow * 2 <= n) {
    pow *= 2;
    log += 1;
  }
  const header = Buffer.alloc(12 + n * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(n, 4);
  header.writeUInt16BE(pow * 16, 6);
  header.writeUInt16BE(log, 8);
  header.writeUInt16BE(n * 16 - pow * 16, 10);
  let offset = header.length;
  const bodies = [];
  tags.forEach((tag, i) => {
    const data = out[tag];
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    header.write(tag, 12 + i * 16, 4, 'latin1');
    header.writeUInt32BE(checksum(data), 16 + i * 16);
    header.writeUInt32BE(offset, 20 + i * 16);
    header.writeUInt32BE(data.length, 24 + i * 16);
    bodies.push(padded);
    offset += padded.length;
  });
  const file = Buffer.concat([header, ...bodies]);
  const headAt = header.readUInt32BE(20 + tags.indexOf('head') * 16);
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headAt + 8);
  return file;
}

module.exports = { parseFont, toPath, subset };
