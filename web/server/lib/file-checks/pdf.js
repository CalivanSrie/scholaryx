'use strict';

/**
 * PDF check. A PDF can carry programs and actions; documents for a university office never need them.
 * Refused:
 *   - JavaScript, launching programs, files hidden inside (attachments too), Flash/media, 3D models
 *     (they carry scripts too), XFA forms, sending form data elsewhere, opening other files
 *   - password-locked PDFs (their insides cannot be checked)
 *   - bytes after the final %%EOF (another file glued on)
 * Names are read the way the PDF rules read them: ended by NUL, form feed and the other PDF spaces, with
 * #xx escapes decoded, and also as a lenient reader would take them, cut or stripped at bytes a name
 * should not hold (/JavaScript#00, /JS\x80).
 * Object streams (where PDF writers pack objects) are unpacked and checked too; one that cannot be
 * unpacked, or a stream whose own object cannot be found, is refused. Unpacking has hard limits: at most
 * two filters on a stream, a cap on the bytes one stream and the whole file may unpack, and a cap on the
 * bytes all filters together may read and write. A file that reaches one is refused, never half checked.
 */

const zlib = require('node:zlib');

const BLOCKED_NAMES = new Set([
  'JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'FileAttachment', 'EF', 'RF',
  'RichMedia', 'RichMediaExecute', 'XFA', 'SubmitForm', 'ImportData', 'GoToE', 'GoToR', 'Encrypt',
  '3D', '3DD', '3DA', '3DV', 'OnInstantiate', 'GoTo3DView', 'Rendition',
]);
// Inside raw stream bytes (pictures, fonts) short names like /JS turn up by chance, so only the
// long ones are looked for there. That still catches objects hidden inside stream data, because a
// script needs /S /JavaScript, and packed objects need /ObjStm.
const BLOCKED_IN_STREAM_BYTES = new Set([...BLOCKED_NAMES].filter((n) => n.length >= 4).concat('ObjStm'));
const IMAGE_FILTERS = new Set(['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode', 'DCT', 'CCF']);
const MAX_UNPACKED = 32 * 1024 * 1024; // total bytes we are willing to unpack from object streams
const MAX_STREAM_UNPACKED = 16 * 1024 * 1024;
const MAX_FILTERS = 2;
const MAX_FILTER_WORK = 96 * 1024 * 1024;
const MAX_ODD_NAMES = 400000;

function fail(reason) {
  return { ok: false, reason };
}

class TooLarge extends Error {}

const NAME = /\/([^\0\t\n\f\r /[\]<>(){}%]+)/g;
const PLAIN_BYTE = '[\\x21\\x22\\x24\\x26\\x27\\x2a-\\x2e\\x30-\\x3b\\x3d\\x3f-\\x5a\\x5c\\x5e-\\x7a\\x7c\\x7e]';
const ODD_BYTE = '[\\x01-\\x08\\x0b\\x0e-\\x1f\\x23\\x7f-\\uffff]';
const ODD_IN_NAME = /[^!-~]|[/[\]<>(){}%#]/;
const decodeName = (n) => n.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const isSpace = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;

/**
 * The ways a reader may take one PDF name holding # or bytes a name should not hold: #xx decoded,
 * then also cut at the first such byte and with them stripped (/J#61vaScript#00 → JavaScript).
 */
function nameForms(raw) {
  const plain = raw.includes('#') ? decodeName(raw) : raw;
  return [plain, plain.split(/[^!-~]/, 1)[0], plain.replace(/[^!-~]|#/g, '')];
}

/**
 * One pass over text for the names in `set`: the whole name, or the name cut at a byte a name should
 * not hold, is found by the regex itself; every other name with such bytes or # is read by nameForms.
 */
const finder = (set) => new RegExp(`/(?:${[...set].join('|')})(?!${PLAIN_BYTE}|#)|/(${PLAIN_BYTE}*${ODD_BYTE}(?:${PLAIN_BYTE}|${ODD_BYTE})*)`, 'g');

/**
 * The dictionary of the stream whose keyword is at `at`: from the last `N G obj` header after `from`
 * (the end of the previous stream), with names decoded. Names that decode to odd bytes are kept as
 * written. null if there is no header.
 */
function streamDict(text, from, at) {
  const piece = text.slice(from, at);
  const re = /\b\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj\b/g;
  let start = -1;
  let h;
  while ((h = re.exec(piece))) start = h.index + h[0].length;
  if (start < 0) return null;
  return piece.slice(start).replace(NAME, (whole, n) => {
    const plain = decodeName(n);
    return ODD_IN_NAME.test(plain) ? whole : `/${plain}`;
  });
}

const FIND_BLOCKED = { set: BLOCKED_NAMES, re: finder(BLOCKED_NAMES) };
const FIND_IN_STREAM_BYTES = { set: BLOCKED_IN_STREAM_BYTES, re: finder(BLOCKED_IN_STREAM_BYTES) };
const FIND_OUTSIDE = { set: new Set([...BLOCKED_NAMES, 'ObjStm']), re: finder(new Set([...BLOCKED_NAMES, 'ObjStm'])) };

/**
 * Looks through text for the names in `find`: returns the first one other than ObjStm and how many
 * times ObjStm turned up, or tooMany once the file holds more odd names than left.oddNames allows.
 */
function findNames(text, find, left) {
  const re = new RegExp(find.re);
  let packed = 0;
  let m;
  while ((m = re.exec(text))) {
    let forms = [m[0].slice(1)];
    if (m[1] !== undefined) {
      left.oddNames -= 1;
      if (left.oddNames < 0) return { tooMany: true };
      forms = nameForms(m[1]);
    }
    const hits = forms.filter((n) => find.set.has(n));
    const blocked = hits.find((n) => n !== 'ObjStm');
    if (blocked) return { blocked, packed };
    if (hits.length) packed += 1;
  }
  return { blocked: null, packed };
}

const failFor = (name) => fail(name === 'Encrypt' ? 'locked' : name === 'ObjStm' ? 'odd_object_stream' : 'active_content');

function hexValue(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

function asciiHexDecode(buf, limit) {
  const out = Buffer.allocUnsafe(Math.min(limit, (buf.length + 1) >> 1));
  let n = 0;
  let high = -1;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 62) break;
    if (isSpace(c)) continue;
    const v = hexValue(c);
    if (v < 0) throw new Error('bad hex');
    if (high < 0) {
      high = v;
      continue;
    }
    if (n >= out.length) throw new TooLarge();
    out[n++] = high * 16 + v;
    high = -1;
  }
  if (high >= 0) {
    if (n >= out.length) throw new TooLarge();
    out[n++] = high * 16;
  }
  return out.subarray(0, n);
}

function ascii85Decode(buf, limit) {
  const out = Buffer.allocUnsafe(Math.min(limit, buf.length * 4));
  let n = 0;
  const solid = (from) => {
    let k = from;
    while (k < buf.length && isSpace(buf[k])) k++;
    return k;
  };
  const first = solid(0);
  let i = buf[first] === 60 && buf[solid(first + 1)] === 126 ? solid(first + 1) + 1 : 0;
  let v = 0;
  let count = 0;
  const put = (value, bytes) => {
    if (n + bytes > out.length) throw new TooLarge();
    for (let k = 0; k < bytes; k++) out[n++] = (value >>> (24 - 8 * k)) & 255;
  };
  for (; i < buf.length; i++) {
    const c = buf[i];
    if (isSpace(c)) continue;
    if (c === 126) break;
    if (c === 122 && count === 0) {
      put(0, 4);
      continue;
    }
    const d = c - 33;
    if (d < 0 || d > 84) throw new Error('bad ascii85');
    v = v * 85 + d;
    count += 1;
    if (count === 5) {
      put(v, 4);
      v = 0;
      count = 0;
    }
  }
  if (count) {
    const kept = count - 1;
    while (count < 5) {
      v = v * 85 + 84;
      count += 1;
    }
    put(v, kept);
  }
  return out.subarray(0, n);
}

/** The names in a dictionary from streamDict (already decoded). */
const dictNames = (dict) => (dict.match(NAME) || []).map((n) => n.slice(1));

/** The filter names in a stream dictionary, in order; null when /Filter is given in a form not read here. */
function filtersOf(dict) {
  if (!dictNames(dict).includes('Filter')) return [];
  const m = /\/Filter[\0\t\n\f\r ]*(\[[^\]]*\]|\/[^\0\t\n\f\r /[\]<>(){}%]+)/.exec(dict);
  if (!m) return null;
  if (m[1].startsWith('[') && m[1].slice(1, -1).replace(NAME, '').trim()) return null;
  return dictNames(m[1]);
}

/**
 * Runs one object stream's filters within the limits left (see the header). Returns the unpacked
 * bytes and how much they cost, or a failure.
 */
function unpackStream(data, filters, left) {
  if (filters.length > MAX_FILTERS) return fail('too_complex');
  let unpacked = 0;
  let work = 0;
  let out = data;
  for (const f of filters) {
    const limit = Math.min(MAX_STREAM_UNPACKED - unpacked, left.unpacked - unpacked);
    work += out.length;
    left.done += out.length;
    if (limit <= 0 || work > left.work) return fail('too_complex');
    left.done += limit;
    try {
      if (f === 'FlateDecode' || f === 'Fl') {
        out = zlib.inflateSync(out, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: limit });
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') out = asciiHexDecode(out, limit);
      else if (f === 'ASCII85Decode' || f === 'A85') out = ascii85Decode(out, limit);
      else return fail(IMAGE_FILTERS.has(f) ? 'odd_object_stream' : 'unsupported_packing');
    } catch (err) {
      if (err instanceof TooLarge || (err && err.code === 'ERR_BUFFER_TOO_LARGE')) return fail('too_complex');
      return fail('broken_stream');
    }
    left.done += out.length - limit;
    unpacked += out.length;
    work += out.length;
    if (unpacked >= MAX_STREAM_UNPACKED || unpacked >= left.unpacked || work > left.work) return fail('too_complex');
  }
  return { ok: true, data: out, unpacked, work };
}

/**
 * @param {Buffer} buf
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function checkPdf(buf, meter = {}) {
  const head = buf.toString('latin1', 0, 8);
  if (!/^%PDF-(1\.[0-7]|2\.0)/.test(head)) return fail('not_pdf');

  // Only whitespace may follow the last %%EOF.
  const tail = buf.toString('latin1', Math.max(0, buf.length - 2048));
  const eof = tail.lastIndexOf('%%EOF');
  if (eof < 0) return fail('no_end');
  if (!/^[\s\0]*$/.test(tail.slice(eof + 5))) return fail('data_after_end');

  const text = buf.toString('latin1');
  const streamRe = /stream(\r\n|\n|\r)/g;
  let outside = ''; // everything that is not stream data: the objects and dictionaries
  let from = 0;
  const left = Object.assign(meter, { unpacked: MAX_UNPACKED, work: MAX_FILTER_WORK, oddNames: MAX_ODD_NAMES, done: 0 });
  let objectStreams = 0;
  let m;
  while ((m = streamRe.exec(text))) {
    // Must be the keyword `stream`, not the end of `endstream`.
    if (text.slice(Math.max(0, m.index - 3), m.index) === 'end') continue;
    const dataStart = m.index + m[0].length;
    const dict = streamDict(text, from, m.index);
    if (dict === null) return fail('broken_stream');
    const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let dataEnd = lengthMatch ? dataStart + Number(lengthMatch[1]) : -1;
    if (dataEnd < 0 || dataEnd > text.length || !/^\s*endstream/.test(text.slice(dataEnd, dataEnd + 20))) {
      dataEnd = text.indexOf('endstream', dataStart);
      if (dataEnd < 0) return fail('broken_stream');
    }
    outside += text.slice(from, dataStart);
    from = dataEnd;
    streamRe.lastIndex = dataEnd;
    const raw = text.slice(dataStart, dataEnd);

    // Object streams hold packed objects (including actions), so unpack and check them.
    const keys = dictNames(dict);
    if (!keys.includes('ObjStm')) {
      const hidden = findNames(raw, FIND_IN_STREAM_BYTES, left);
      if (hidden.tooMany) return fail('too_complex');
      if (hidden.blocked || hidden.packed) return failFor(hidden.blocked || 'ObjStm');
      continue;
    }
    objectStreams += 1;
    // A real object stream's dictionary is a line or two; one Filter only, the one a reader would use.
    if (dict.length > 4096 || keys.filter((k) => k === 'Filter').length > 1) return fail('odd_object_stream');
    if (/[^\t\n\f\r -~]|#/.test(dict)) return fail('odd_object_stream');
    if ((keys.includes('DecodeParms') || keys.includes('DP')) && /\/Predictor\s+(?!1\b)\d+/.test(dict)) return fail('unsupported_packing');
    const filters = filtersOf(dict);
    if (filters === null) return fail('unsupported_packing');
    const unpacked = unpackStream(buf.subarray(dataStart, dataEnd), filters, left);
    if (!unpacked.ok) return unpacked;
    left.unpacked -= unpacked.unpacked;
    left.work -= unpacked.work;
    const hit = findNames(unpacked.data.toString('latin1'), FIND_BLOCKED, left);
    if (hit.tooMany) return fail('too_complex');
    if (hit.blocked) return failFor(hit.blocked);
  }
  outside += text.slice(from);

  const found = findNames(outside, FIND_OUTSIDE, left);
  if (found.tooMany) return fail('too_complex');
  if (found.blocked) return failFor(found.blocked);
  // Every object stream named outside the stream data must be one that was unpacked above.
  if (found.packed > objectStreams) return fail('odd_object_stream');
  return { ok: true };
}

module.exports = { checkPdf };
