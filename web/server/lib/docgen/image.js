'use strict';

const zlib = require('node:zlib');

const MAX_PIXELS = 4000 * 4000;

function readPng(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let at = 8;
  let header = null;
  const idat = [];
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!header || header.depth !== 8 || header.interlace !== 0 || ![0, 2, 4, 6].includes(header.color)) return null;
  const { width, height } = header;
  if (!width || !height || width * height > MAX_PIXELS) return null;
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[header.color];
  const stride = width * channels;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height + 1 });
  } catch {
    return null;
  }
  if (raw.length < (stride + 1) * height) return null;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 0xff;
    }
  }
  const colors = channels >= 3 ? 3 : 1;
  const hasAlpha = channels === 2 || channels === 4;
  const pixels = Buffer.alloc(width * height * colors);
  const alpha = hasAlpha ? Buffer.alloc(width * height) : null;
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < colors; k++) pixels[i * colors + k] = out[i * channels + k];
    if (alpha) alpha[i] = out[i * channels + channels - 1];
  }
  return { kind: 'png', width, height, colors, pixels, alpha };
}

function readJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < buf.length) {
    if (buf[at] !== 0xff) return null;
    const marker = buf[at + 1];
    const len = buf.readUInt16BE(at + 2);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      const height = buf.readUInt16BE(at + 5);
      const width = buf.readUInt16BE(at + 7);
      const colors = buf[at + 9];
      if (!width || !height || width * height > MAX_PIXELS || ![1, 3, 4].includes(colors)) return null;
      return { kind: 'jpeg', width, height, colors, data: buf };
    }
    at += 2 + len;
  }
  return null;
}

function readImage(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  return readPng(buf) || readJpeg(buf);
}

module.exports = { readImage };
