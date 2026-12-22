// Small lossless WebP (VP8L) encoder. Loaded only when the browser cannot make WebP itself
// (Safari / iPhone). Uses the subtract-green step, one gradient predictor for the whole picture
// and Huffman codes; no back-references. Bitstream: https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const PREDICTOR_BLOCK_BITS = 9; // one predictor for every 512 × 512 block
const GRADIENT = 12; // predictor mode: clamp(left + top - top-left)

class BitWriter {
  constructor(size) {
    this.buf = new Uint8Array(Math.max(1024, size));
    this.pos = 0;
    this.acc = 0;
    this.n = 0;
  }

  write(value, count) {
    if (!count) return;
    this.acc |= value << this.n;
    this.n += count;
    while (this.n >= 8) {
      if (this.pos >= this.buf.length) {
        const bigger = new Uint8Array(this.buf.length * 2);
        bigger.set(this.buf);
        this.buf = bigger;
      }
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.n -= 8;
    }
  }

  finish() {
    if (this.n > 0) this.write(0, 8 - this.n);
    return this.buf.subarray(0, this.pos);
  }
}

/** Huffman code lengths for a histogram, no longer than maxLen. */
function codeLengths(hist, maxLen) {
  let counts = Array.from(hist);
  for (;;) {
    const lengths = new Uint8Array(counts.length);
    let nodes = [];
    counts.forEach((c, sym) => {
      if (c > 0) nodes.push({ c, syms: [sym] });
    });
    if (nodes.length === 1) {
      lengths[nodes[0].syms[0]] = 1;
      return lengths;
    }
    while (nodes.length > 1) {
      nodes.sort((a, b) => a.c - b.c);
      const [a, b] = nodes;
      for (const s of a.syms) lengths[s] += 1;
      for (const s of b.syms) lengths[s] += 1;
      nodes = [{ c: a.c + b.c, syms: a.syms.concat(b.syms) }, ...nodes.slice(2)];
    }
    if (Math.max(...lengths) <= maxLen) return lengths;
    counts = counts.map((c) => (c ? Math.max(1, c >> 1) : 0));
  }
}

const reverseBits = (code, len) => {
  let r = 0;
  for (let i = 0; i < len; i++) r = (r << 1) | ((code >> i) & 1);
  return r;
};

/** Canonical codes (bit-reversed for the least-significant-bit-first writer). */
function canonicalCodes(lengths) {
  const count = new Array(16).fill(0);
  for (const l of lengths) if (l) count[l] += 1;
  const next = new Array(16).fill(0);
  let code = 0;
  for (let len = 1; len < 16; len++) {
    code = (code + count[len - 1]) << 1;
    next[len] = code;
  }
  const codes = new Uint16Array(lengths.length);
  lengths.forEach((l, sym) => {
    if (l) codes[sym] = reverseBits(next[l]++, l);
  });
  return codes;
}

/**
 * Writes one prefix code and returns { lengths, codes } for writing symbols with it.
 * A code with one symbol takes no bits per symbol.
 */
function writePrefixCode(bw, hist) {
  const used = [];
  hist.forEach((c, sym) => {
    if (c > 0) used.push(sym);
  });
  if (used.length === 0) used.push(0);
  const size = hist.length;

  if (used.length <= 2 && used.every((s) => s < 256)) {
    bw.write(1, 1); // simple code
    bw.write(used.length - 1, 1);
    if (used[0] <= 1) {
      bw.write(0, 1);
      bw.write(used[0], 1);
    } else {
      bw.write(1, 1);
      bw.write(used[0], 8);
    }
    if (used.length === 2) bw.write(used[1], 8);
    const lengths = new Uint8Array(size);
    if (used.length === 2) {
      lengths[used[0]] = 1;
      lengths[used[1]] = 1;
    }
    return { lengths, codes: canonicalCodes(lengths) };
  }

  const lengths = codeLengths(hist, 15);

  // Code lengths as tokens: 0–15 literal, 17 = 3–10 zeros, 18 = 11–138 zeros.
  const tokens = [];
  for (let i = 0; i < size;) {
    if (lengths[i] === 0) {
      let run = 1;
      while (i + run < size && lengths[i + run] === 0 && run < 138) run += 1;
      if (run >= 11) tokens.push([18, run - 11, 7]);
      else if (run >= 3) tokens.push([17, run - 3, 3]);
      else for (let k = 0; k < run; k++) tokens.push([0, 0, 0]);
      i += run;
    } else {
      tokens.push([lengths[i], 0, 0]);
      i += 1;
    }
  }
  const clHist = new Array(19).fill(0);
  for (const [t] of tokens) clHist[t] += 1;
  if (clHist.filter(Boolean).length === 1) clHist[clHist[0] ? 1 : 0] = 1; // a code needs two symbols
  const clLengths = codeLengths(clHist, 7);
  const clCodes = canonicalCodes(clLengths);

  let numCodes = 19;
  while (numCodes > 4 && clLengths[CODE_LENGTH_ORDER[numCodes - 1]] === 0) numCodes -= 1;
  bw.write(0, 1); // normal code
  bw.write(numCodes - 4, 4);
  for (let i = 0; i < numCodes; i++) bw.write(clLengths[CODE_LENGTH_ORDER[i]], 3);
  bw.write(0, 1); // code lengths cover the whole alphabet
  for (const [t, extra, bits] of tokens) {
    bw.write(clCodes[t], clLengths[t]);
    bw.write(extra, bits);
  }
  return { lengths, codes: canonicalCodes(lengths) };
}

function writeSingleSymbolCodes(bw, green) {
  // Green, red, blue, alpha, distance: one symbol each.
  [green, 0, 0, 0, 0].forEach((sym) => {
    bw.write(1, 1);
    bw.write(0, 1);
    if (sym <= 1) {
      bw.write(0, 1);
      bw.write(sym, 1);
    } else {
      bw.write(1, 1);
      bw.write(sym, 8);
    }
  });
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * @param {ImageData} image RGBA pixels
 * @returns {Blob} image/webp
 */
export function encodeLosslessWebp({ width, height, data }) {
  if (width < 1 || height < 1 || width > 16384 || height > 16384) throw new Error('bad size');
  const n = width * height;

  // Channels after subtract-green, kept separately for the predictor.
  const A = new Uint8Array(n);
  const R = new Uint8Array(n);
  const G = new Uint8Array(n);
  const B = new Uint8Array(n);
  let hasAlpha = false;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const g = data[p + 1];
    R[i] = (data[p] - g) & 255;
    G[i] = g;
    B[i] = (data[p + 2] - g) & 255;
    A[i] = data[p + 3];
    if (A[i] !== 255) hasAlpha = true;
  }

  // Residuals: top-left from black, top row from the left, left column from above, the rest gradient.
  const rA = new Uint8Array(n);
  const rR = new Uint8Array(n);
  const rG = new Uint8Array(n);
  const rB = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let pa;
      let pr;
      let pg;
      let pb;
      if (y === 0 && x === 0) {
        pa = 255; pr = 0; pg = 0; pb = 0;
      } else if (y === 0) {
        pa = A[i - 1]; pr = R[i - 1]; pg = G[i - 1]; pb = B[i - 1];
      } else if (x === 0) {
        pa = A[i - width]; pr = R[i - width]; pg = G[i - width]; pb = B[i - width];
      } else {
        const l = i - 1;
        const t = i - width;
        const tl = t - 1;
        pa = clamp(A[l] + A[t] - A[tl]);
        pr = clamp(R[l] + R[t] - R[tl]);
        pg = clamp(G[l] + G[t] - G[tl]);
        pb = clamp(B[l] + B[t] - B[tl]);
      }
      rA[i] = (A[i] - pa) & 255;
      rR[i] = (R[i] - pr) & 255;
      rG[i] = (G[i] - pg) & 255;
      rB[i] = (B[i] - pb) & 255;
    }
  }

  const hG = new Array(280).fill(0);
  const hR = new Array(256).fill(0);
  const hB = new Array(256).fill(0);
  const hA = new Array(256).fill(0);
  for (let i = 0; i < n; i++) {
    hG[rG[i]] += 1;
    hR[rR[i]] += 1;
    hB[rB[i]] += 1;
    hA[rA[i]] += 1;
  }

  const bw = new BitWriter(n * 2);
  bw.write(0x2f, 8);
  bw.write(width - 1, 14);
  bw.write(height - 1, 14);
  bw.write(hasAlpha ? 1 : 0, 1);
  bw.write(0, 3);

  bw.write(1, 1); // transform: subtract green
  bw.write(2, 2);
  bw.write(1, 1); // transform: predictor
  bw.write(0, 2);
  bw.write(PREDICTOR_BLOCK_BITS - 2, 3);
  bw.write(0, 1); // predictor picture: no colour cache
  writeSingleSymbolCodes(bw, GRADIENT); // every block uses the gradient; zero bits per block
  bw.write(0, 1); // no more transforms

  bw.write(0, 1); // no colour cache
  bw.write(0, 1); // one set of prefix codes for the whole picture
  const cG = writePrefixCode(bw, hG);
  const cR = writePrefixCode(bw, hR);
  const cB = writePrefixCode(bw, hB);
  const cA = writePrefixCode(bw, hA);
  writePrefixCode(bw, new Array(40).fill(0)); // distances: unused

  for (let i = 0; i < n; i++) {
    bw.write(cG.codes[rG[i]], cG.lengths[rG[i]]);
    bw.write(cR.codes[rR[i]], cR.lengths[rR[i]]);
    bw.write(cB.codes[rB[i]], cB.lengths[rB[i]]);
    bw.write(cA.codes[rA[i]], cA.lengths[rA[i]]);
  }
  const payload = bw.finish();

  const pad = payload.length % 2;
  const out = new Uint8Array(20 + payload.length + pad);
  const view = new DataView(out.buffer);
  const ascii = (s, at) => [...s].forEach((ch, k) => { out[at + k] = ch.charCodeAt(0); });
  ascii('RIFF', 0);
  view.setUint32(4, out.length - 8, true);
  ascii('WEBP', 8);
  ascii('VP8L', 12);
  view.setUint32(16, payload.length, true);
  out.set(payload, 20);
  return new Blob([out], { type: 'image/webp' });
}
