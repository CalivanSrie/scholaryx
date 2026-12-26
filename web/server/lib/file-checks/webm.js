'use strict';

/**
 * Strict WebM check for clips on the public university pages. Walks the file's structure (EBML):
 *   - the header must say DocType "webm" (not Matroska or anything else);
 *   - then exactly one Segment, holding only the parts a video needs (SeekHead, Info, Tracks,
 *     Cluster, Cues, Chapters, Tags, Void, CRC-32): Attachments (files hidden inside) and unknown
 *     parts are refused;
 *   - every track uses an open web codec (VP8, VP9, AV1 video; Opus or Vorbis audio), with at
 *     least one video track;
 *   - nothing is glued on after the end of the Segment.
 * Clusters of unknown size (what a browser's recorder writes) are followed block by block.
 */

const EBML = 0x1a45dfa3;
const DOCTYPE = 0x4282;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const CODEC_ID = 0x86;
const CLUSTER = 0x1f43b675;
const VOID = 0xec;
const SEGMENT_PARTS = new Set([0x114d9b74, 0x1549a966, TRACKS, CLUSTER, 0x1c53bb6b, 0x1043a770, 0x1254c367, VOID, 0xbf]);
// Timestamp, SilentTracks, Position, PrevSize, SimpleBlock, BlockGroup, EncryptedBlock, Void, CRC-32
const CLUSTER_PARTS = new Set([0xe7, 0x5854, 0xa7, 0xab, 0xa3, 0xa0, 0xaf, VOID, 0xbf]);
const CODECS = new Set(['V_VP8', 'V_VP9', 'V_AV1', 'A_OPUS', 'A_VORBIS']);

const MAX_PARTS = 10000;

const fail = (reason) => ({ ok: false, reason });

/** An element ID (1–4 bytes, marker bit kept). */
function readId(b, pos) {
  const first = b[pos];
  if (first === undefined || first === 0) return null;
  let len = 1;
  for (let mask = 0x80; !(first & mask); mask >>= 1) len += 1;
  if (len > 4 || pos + len > b.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[pos + i];
  return { id, len };
}

/** An element size (1–8 bytes). size null = "unknown" (all value bits set). */
function readSize(b, pos) {
  const first = b[pos];
  if (first === undefined || first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (!(first & mask)) {
    mask >>= 1;
    len += 1;
  }
  if (pos + len > b.length) return null;
  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[pos + i];
    if (b[pos + i] !== 0xff) allOnes = false;
  }
  return { size: allOnes ? null : value, len };
}

/** id, where its data starts, and its size (null = unknown). */
function readElement(b, pos) {
  const id = readId(b, pos);
  if (!id) return null;
  const size = readSize(b, pos + id.len);
  if (!size) return null;
  return { id: id.id, start: pos + id.len + size.len, size: size.size };
}

/** Children of a known-size element, as [{ id, start, size }]. null when broken. */
function children(b, start, end) {
  const out = [];
  for (let p = start; p < end;) {
    const el = readElement(b, p);
    if (!el || el.size === null || el.start + el.size > end) return null;
    if (out.length >= MAX_PARTS) return null;
    out.push(el);
    p = el.start + el.size;
  }
  return out;
}

/** A short text element (DocType, CodecID) without NUL padding; '' when longer than any real one. */
const shortText = (b, el) => (el.size > 64 ? '' : b.toString('latin1', el.start, el.start + el.size).replace(/\0+$/, ''));

function checkWebm(buf) {
  const head = readElement(buf, 0);
  if (!head || head.id !== EBML || head.size === null || head.start + head.size > buf.length) return fail('not_webm');
  const headParts = children(buf, head.start, head.start + head.size);
  const docType = headParts && headParts.find((e) => e.id === DOCTYPE);
  if (!docType || shortText(buf, docType) !== 'webm') return fail('not_webm');

  let pos = head.start + head.size;
  let seg = readElement(buf, pos);
  while (seg && seg.id === VOID && seg.size !== null) {
    pos = seg.start + seg.size;
    seg = readElement(buf, pos);
  }
  if (!seg || seg.id !== SEGMENT) return fail('not_webm');
  const segEnd = seg.size === null ? buf.length : seg.start + seg.size;
  if (segEnd > buf.length) return fail('file_broken');
  if (segEnd !== buf.length) return fail('data_after_end');

  const codecs = [];
  let clusters = 0;
  for (let p = seg.start; p < segEnd;) {
    const el = readElement(buf, p);
    if (!el) return fail('file_broken');
    if (!SEGMENT_PARTS.has(el.id)) return fail('extra_features');
    if (el.size === null) {
      // Only a Cluster may run to "wherever the next part starts".
      if (el.id !== CLUSTER) return fail('file_broken');
      clusters += 1;
      let q = el.start;
      while (q < segEnd) {
        const child = readElement(buf, q);
        if (!child) return fail('file_broken');
        if (!CLUSTER_PARTS.has(child.id)) break; // the next part of the Segment starts here
        if (child.size === null || child.start + child.size > segEnd) return fail('file_broken');
        q = child.start + child.size;
      }
      p = q;
      continue;
    }
    if (el.start + el.size > segEnd) return fail('file_broken');
    if (el.id === CLUSTER) clusters += 1;
    if (el.id === TRACKS) {
      const entries = children(buf, el.start, el.start + el.size);
      if (!entries) return fail('file_broken');
      for (const entry of entries.filter((e) => e.id === TRACK_ENTRY)) {
        const parts = children(buf, entry.start, entry.start + entry.size);
        const codec = parts && parts.find((e) => e.id === CODEC_ID);
        if (!codec) return fail('file_broken');
        codecs.push(shortText(buf, codec));
      }
    }
    p = el.start + el.size;
  }

  if (!codecs.length || !clusters) return fail('file_broken');
  if (codecs.some((c) => !CODECS.has(c))) return fail('unsupported_codec');
  if (!codecs.some((c) => c.startsWith('V_'))) return fail('no_video');
  return { ok: true, codecs };
}

module.exports = { checkWebm };
