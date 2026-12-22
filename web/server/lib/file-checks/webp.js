'use strict';

/**
 * Strict WebP check. Accepts only a plain still picture, exactly as a browser's encoder writes it:
 *   VP8 (lossy) or VP8L (lossless) alone, or VP8X + optional ALPH + VP8/VP8L.
 * Refused: animation, colour profiles, EXIF/XMP metadata (location, camera), unknown chunks,
 * bytes after the end of the picture (hidden files glued on), and sizes outside the limits.
 */

const ALLOWED_VP8X_FLAGS = 0x10; // only the "has transparency" flag

function fail(reason) {
  return { ok: false, reason };
}

/** Reads the picture size from a VP8 (lossy) frame header. */
function vp8Size(data) {
  if (data.length < 10) return null;
  const tag = data[0] | (data[1] << 8) | (data[2] << 16);
  const keyFrame = (tag & 1) === 0;
  const version = (tag >> 1) & 7;
  const firstPartSize = tag >> 5;
  if (!keyFrame || version > 3 || firstPartSize === 0 || firstPartSize > data.length) return null;
  if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
  return { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
}

/** Reads the picture size from a VP8L (lossless) header. */
function vp8lSize(data) {
  if (data.length < 5 || data[0] !== 0x2f) return null;
  const bits = data.readUInt32LE(1);
  const version = bits >>> 29;
  if (version !== 0) return null;
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: Boolean((bits >>> 28) & 1) };
}

/**
 * @param {Buffer} buf
 * @param {{ maxSide?: number }} limits
 * @returns {{ ok: true, width: number, height: number } | { ok: false, reason: string }}
 */
function checkWebp(buf, { maxSide = 4096 } = {}) {
  if (buf.length < 20) return fail('too_short');
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return fail('not_webp');
  // The RIFF size must cover the file exactly: nothing may follow the picture.
  const declared = buf.readUInt32LE(4) + 8;
  if (declared < buf.length) return fail('data_after_end');
  if (declared > buf.length) return fail('size_mismatch');

  const chunks = [];
  let pos = 12;
  while (pos < buf.length) {
    if (pos + 8 > buf.length) return fail('broken_chunk');
    const id = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const end = pos + 8 + size;
    if (end > buf.length) return fail('broken_chunk');
    if (size % 2 === 1 && end < buf.length && buf[end] !== 0) return fail('bad_padding');
    chunks.push({ id, data: buf.subarray(pos + 8, end) });
    pos = end + (size % 2);
    if (chunks.length > 4) return fail('too_many_chunks');
  }
  if (pos !== buf.length) return fail('size_mismatch');

  const ids = chunks.map((c) => c.id).join(',');
  let image;
  let canvas = null;
  if (ids === 'VP8 ' || ids === 'VP8L') {
    image = chunks[0];
  } else if (ids === 'VP8X,VP8 ' || ids === 'VP8X,VP8L' || ids === 'VP8X,ALPH,VP8 ') {
    const x = chunks[0].data;
    if (x.length !== 10) return fail('bad_vp8x');
    if (x[0] & ~ALLOWED_VP8X_FLAGS) return fail('extra_features'); // animation, profile, EXIF, XMP
    if (x[1] || x[2] || x[3]) return fail('bad_vp8x');
    canvas = { width: x.readUIntLE(4, 3) + 1, height: x.readUIntLE(7, 3) + 1 };
    image = chunks[chunks.length - 1];
    const alph = chunks.find((c) => c.id === 'ALPH');
    if (alph) {
      if (!(x[0] & 0x10)) return fail('bad_vp8x');
      if (alph.data.length < 2 || (alph.data[0] & 0xc0) || (alph.data[0] & 0x03) > 1) return fail('bad_alpha');
    }
  } else {
    return fail('extra_chunks');
  }

  const size = image.id === 'VP8L' ? vp8lSize(image.data) : vp8Size(image.data);
  if (!size || !size.width || !size.height) return fail('bad_frame');
  if (canvas && (canvas.width !== size.width || canvas.height !== size.height)) return fail('size_mismatch');
  if (size.width > maxSide || size.height > maxSide) return fail('too_large');
  return { ok: true, width: size.width, height: size.height };
}

module.exports = { checkWebp };
