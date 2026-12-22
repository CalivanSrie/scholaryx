// Turns a photo into a WebP picture in the browser, before anything is sent.
// Drawing the photo again keeps only the pixels: location, camera details and anything hidden
// in the original file are left behind, and the original never leaves the device.

const QUALITIES = [0.85, 0.75, 0.6];
const LOSSLESS_MAX_SIDE = 1600; // the fallback encoder makes bigger files, so keep its pictures smaller

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Older Safari: fall through to <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasFor(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

const toBlob = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));

/**
 * Keeps only the picture itself. Some browsers add a colour profile (ICCP) chunk; canvas pixels are
 * plain sRGB, which is what a picture without a profile means, so dropping it changes nothing visible.
 * The server refuses any extra chunk, so this must run before sending.
 */
async function pictureOnly(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(b.buffer);
  const chunks = [];
  for (let p = 12; p + 8 <= b.length;) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    const size = view.getUint32(p + 4, true);
    chunks.push({ id, data: b.subarray(p + 8, p + 8 + size) });
    p += 8 + size + (size % 2);
  }
  const keep = chunks.filter((c) => ['VP8X', 'ALPH', 'VP8 ', 'VP8L'].includes(c.id));
  if (keep.length === chunks.length) return blob;
  const hasAlpha = keep.some((c) => c.id === 'ALPH');
  const parts = hasAlpha ? keep : keep.filter((c) => c.id !== 'VP8X');
  const vp8x = parts.find((c) => c.id === 'VP8X');
  if (vp8x) {
    vp8x.data = vp8x.data.slice();
    vp8x.data[0] = 0x10; // only "has transparency"
  }
  const length = 12 + parts.reduce((n, c) => n + 8 + c.data.length + (c.data.length % 2), 0);
  const out = new Uint8Array(length);
  const ov = new DataView(out.buffer);
  out.set(b.subarray(0, 12));
  ov.setUint32(4, length - 8, true);
  let p = 12;
  for (const c of parts) {
    for (let k = 0; k < 4; k++) out[p + k] = c.id.charCodeAt(k);
    ov.setUint32(p + 4, c.data.length, true);
    out.set(c.data, p + 8);
    p += 8 + c.data.length + (c.data.length % 2);
  }
  return new Blob([out], { type: 'image/webp' });
}

/** Size to draw at, keeping the shape, no side longer than maxSide. */
function fit(w, h, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * @param {File} file a photo the browser can open (JPEG, PNG, WebP, HEIC on iPhone…)
 * @param {{ maxSide: number, maxBytes: number, square?: boolean }} options
 *        square: crop the middle to a square (profile pictures)
 * @returns {Promise<File>} a new .webp file
 */
export async function toWebp(file, { maxSide, maxBytes, square = false }) {
  let picture;
  try {
    picture = await decode(file);
  } catch {
    const err = new Error('image_unreadable');
    err.code = 'image_unreadable';
    throw err;
  }
  const srcW = picture.width;
  const srcH = picture.height;
  const crop = square
    ? { x: (srcW - Math.min(srcW, srcH)) / 2, y: (srcH - Math.min(srcW, srcH)) / 2, w: Math.min(srcW, srcH), h: Math.min(srcW, srcH) }
    : { x: 0, y: 0, w: srcW, h: srcH };

  const draw = (side) => {
    const size = fit(crop.w, crop.h, side);
    const canvas = canvasFor(size.width, size.height);
    const ctx = canvas.getContext('2d', { alpha: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(picture, crop.x, crop.y, crop.w, crop.h, 0, 0, size.width, size.height);
    return canvas;
  };

  const name = `${(file.name || 'photo').replace(/\.[^.]*$/, '') || 'photo'}.webp`;
  try {
    let side = maxSide;
    for (let attempt = 0; attempt < 4; attempt++) {
      const canvas = draw(side);
      for (const q of QUALITIES) {
        const made = await toBlob(canvas, q);
        const blob = made && made.type === 'image/webp' ? await pictureOnly(made) : made;
        if (!blob || blob.type !== 'image/webp') {
          // This browser cannot make WebP: use the built-in encoder (loaded only now).
          canvas.width = 0;
          const small = draw(Math.min(side, LOSSLESS_MAX_SIDE));
          const ctx = small.getContext('2d');
          const { encodeLosslessWebp } = await import('./webp-lossless.js');
          const out = encodeLosslessWebp(ctx.getImageData(0, 0, small.width, small.height));
          small.width = 0;
          if (out.size <= maxBytes) return new File([out], name, { type: 'image/webp' });
          break;
        }
        if (blob.size <= maxBytes) {
          canvas.width = 0;
          return new File([blob], name, { type: 'image/webp' });
        }
      }
      canvas.width = 0; // free the memory now, not at garbage collection
      side = Math.round(side * 0.75);
    }
  } finally {
    if (picture.close) picture.close();
  }
  const err = new Error('file_too_large');
  err.code = 'file_too_large';
  throw err;
}

export async function openPhoto(file) {
  try {
    return await decode(file);
  } catch {
    const err = new Error('image_unreadable');
    err.code = 'image_unreadable';
    throw err;
  }
}

export async function cropToWebp(picture, { crop, sizes, maxBytes, name = 'photo.webp' }) {
  for (const [width, height] of sizes) {
    const canvas = canvasFor(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(picture, crop.x, crop.y, crop.w, crop.h, 0, 0, width, height);
    for (const q of QUALITIES) {
      const made = await toBlob(canvas, q);
      if (!made || made.type !== 'image/webp') {
        const { encodeLosslessWebp } = await import('./webp-lossless.js');
        const out = encodeLosslessWebp(ctx.getImageData(0, 0, width, height));
        canvas.width = 0;
        if (out.size <= maxBytes) return new File([out], name, { type: 'image/webp' });
        break;
      }
      const blob = await pictureOnly(made);
      if (blob.size <= maxBytes) {
        canvas.width = 0;
        return new File([blob], name, { type: 'image/webp' });
      }
    }
    canvas.width = 0;
  }
  const err = new Error('file_too_large');
  err.code = 'file_too_large';
  throw err;
}
