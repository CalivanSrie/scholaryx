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
const { pdfNames } = require('./details');

const BLOCKED_NAMES = new Set([
  'JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'FileAttachment', 'EF', 'RF',
  'RichMedia', 'RichMediaExecute', 'XFA', 'SubmitForm', 'ImportData', 'GoToE', 'GoToR', 'Encrypt',
  '3D', '3DD', '3DA', '3DV', 'OnInstantiate', 'GoTo3DView', 'Rendition',
]);
// Inside raw stream bytes (pictures, fonts) short names like /JS turn up by chance, so only the
// long ones are looked for there, unless the bytes also hold an object header or a trailer.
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

const decodeDict = (piece) => piece.replace(NAME, (whole, n) => {
  const plain = decodeName(n);
  return ODD_IN_NAME.test(plain) ? whole : `/${plain}`;
});

const REGULAR = 0;
const WHITE = 1;
const DELIMITER = 2;
const BYTE_KIND = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) BYTE_KIND[c] = WHITE;
for (const c of '()<>[]{}/%') BYTE_KIND[c.charCodeAt(0)] = DELIMITER;
const MAX_NESTING = 500;
const IN_DICT = 1;
const IN_ARRAY = 2;
const NO_OBJECT = 0;
const AFTER_HEADER = 1;
const INSIDE_DICT = 2;
const AFTER_DICT = 3;
const NOT_ENDING = 0;
const AFTER_STARTXREF = 1;
const AFTER_OFFSET = 2;
const OBJECT_WORD = /^[\d.+-]*obj\d*$/;
const HIDDEN_TRAILER = /trailer[\0\t\n\f\r ]*[<%]/;
const COMMENT_AFTER_NUMBER = /(?:^|[\d.+-])[\0\t\f ]*%/;

const isLineEnd = (c) => c === 10 || c === 13;
const isNumberByte = (c) => (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46;

function headerEndsAt(text, at) {
  let i = at - 1;
  let newLine = false;
  const skipWhite = () => {
    newLine = false;
    for (; i >= 0 && isSpace(text.charCodeAt(i)); i--) if (isLineEnd(text.charCodeAt(i))) newLine = true;
  };
  skipWhite();
  if (i >= 0 && isNumberByte(text.charCodeAt(i))) {
    while (i >= 0 && isNumberByte(text.charCodeAt(i))) i--;
    if (i >= 0 && !isSpace(text.charCodeAt(i))) return false;
    skipWhite();
    if (i >= 0 && isNumberByte(text.charCodeAt(i))) return true;
  }
  if (i < 0) return true;
  if (!newLine) return false;
  let start = i;
  while (start >= 0 && !isLineEnd(text.charCodeAt(start))) start--;
  return COMMENT_AFTER_NUMBER.test(text.slice(start + 1, i + 1));
}

function holdsHeader(text) {
  for (let at = text.indexOf('obj'); at >= 0; at = text.indexOf('obj', at + 3)) if (headerEndsAt(text, at)) return true;
  return false;
}

const hidesObject = (text) => text.length > 6 && (HIDDEN_TRAILER.test(text) || holdsHeader(text));
const objectInStream = (raw) => raw.includes('trailer') || holdsHeader(raw);

function stringEnd(buf, from) {
  let level = 1;
  for (let i = from; i < buf.length; i++) {
    const c = buf[i];
    if (c === 92) i++;
    else if (c === 40) level++;
    else if (c === 41) {
      level--;
      if (!level) return i + 1;
    }
  }
  return buf.length;
}

function streamFinder(buf, text) {
  const size = buf.length;
  const open = new Uint8Array(MAX_NESTING);
  let odd = false;
  return function next(from) {
    let depth = 0;
    let stage = NO_OBJECT;
    let ending = NOT_ENDING;
    let numbers = 0;
    let dictStart = 0;
    let dictEnd = 0;
    let i = from;
    while (i < size) {
      const c = buf[i];
      const kind = BYTE_KIND[c];
      if (kind === WHITE) {
        i += 1;
        continue;
      }
      let to = i + 1;
      if (c === 37) {
        if (ending === AFTER_OFFSET && text.startsWith('%%EOF', i)) {
          ending = NOT_ENDING;
          i += 5;
          continue;
        }
        while (to < size && !isLineEnd(buf[to])) to++;
        if (hidesObject(text.slice(i, to))) odd = true;
        i = to;
        continue;
      }
      if (kind === REGULAR) {
        let digits = c >= 48 && c <= 57;
        for (; to < size && BYTE_KIND[buf[to]] === REGULAR; to++) if (buf[to] < 48 || buf[to] > 57) digits = false;
        if (digits) {
          numbers += 1;
          if (!depth) stage = NO_OBJECT;
          ending = ending === AFTER_STARTXREF ? AFTER_OFFSET : NOT_ENDING;
          i = to;
          continue;
        }
        const length = to - i;
        ending = !depth && length === 9 && text.startsWith('startxref', i) ? AFTER_STARTXREF : NOT_ENDING;
        if (length === 6 && text.startsWith('stream', i)) {
          while (to < size && isSpace(buf[to]) && !isLineEnd(buf[to])) to++;
          if (odd || depth || stage !== AFTER_DICT || !isLineEnd(buf[to])) return { odd: true };
          return { dict: text.slice(dictStart, dictEnd), dataStart: to + (buf[to] === 13 && buf[to + 1] === 10 ? 2 : 1) };
        }
        const header = OBJECT_WORD.test(text.slice(i, to));
        if (depth && (header || (length === 6 && text.startsWith('endobj', i)))) odd = true;
        if (!depth) stage = header && length === 3 && numbers >= 2 ? AFTER_HEADER : NO_OBJECT;
        numbers = 0;
        i = to;
        continue;
      }
      numbers = 0;
      ending = NOT_ENDING;
      const twin = buf[to] === c;
      if (c === 47) {
        while (to < size && BYTE_KIND[buf[to]] === REGULAR) to++;
        if (!depth) stage = NO_OBJECT;
      } else if (c === 40) {
        to = stringEnd(buf, to);
        if (hidesObject(text.slice(i, to))) odd = true;
        if (!depth) stage = NO_OBJECT;
      } else if ((c === 60 && twin) || c === 91) {
        if (depth >= MAX_NESTING) return { odd: true };
        if (c === 60) to += 1;
        if (!depth) {
          stage = c === 60 && stage === AFTER_HEADER ? INSIDE_DICT : NO_OBJECT;
          dictStart = i;
        }
        open[depth++] = c === 60 ? IN_DICT : IN_ARRAY;
      } else if ((c === 62 && twin) || c === 93) {
        if (c === 62) to += 1;
        if (depth && open[depth - 1] === (c === 62 ? IN_DICT : IN_ARRAY)) {
          depth--;
          if (!depth && stage === INSIDE_DICT) {
            stage = AFTER_DICT;
            dictEnd = to;
          }
        } else if (depth) odd = true;
        else stage = NO_OBJECT;
      } else if (c === 60) {
        while (to < size && (isSpace(buf[to]) || hexValue(buf[to]) >= 0)) to++;
        if (buf[to] === 62) to += 1;
        else odd = true;
        if (!depth) stage = NO_OBJECT;
      } else {
        if (c === 62) odd = true;
        if (!depth) stage = NO_OBJECT;
      }
      i = to;
    }
    return null;
  };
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

function asciiHexDecode(buf, limit, needsEnd) {
  const out = Buffer.allocUnsafe(Math.min(limit, (buf.length + 1) >> 1));
  let n = 0;
  let high = -1;
  let i = 0;
  for (; i < buf.length; i++) {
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
  if (needsEnd && i >= buf.length) throw new Error('no end');
  if (high >= 0) {
    if (n >= out.length) throw new TooLarge();
    out[n++] = high * 16;
  }
  return out.subarray(0, n);
}

function ascii85Decode(buf, limit, needsEnd) {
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
  if (needsEnd && i >= buf.length) throw new Error('no end');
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

/** The names in a dictionary from decodeDict (already decoded). */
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
function unpackStream(data, filters, left, sureEnd) {
  if (filters.length > MAX_FILTERS) return fail('too_complex');
  let whole = sureEnd;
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
        out = zlib.inflateSync(out, { finishFlush: whole ? zlib.constants.Z_SYNC_FLUSH : zlib.constants.Z_FINISH, maxOutputLength: limit });
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') out = asciiHexDecode(out, limit, !whole);
      else if (f === 'ASCII85Decode' || f === 'A85') out = ascii85Decode(out, limit, !whole);
      else return fail(IMAGE_FILTERS.has(f) ? 'odd_object_stream' : 'unsupported_packing');
    } catch (err) {
      if (err instanceof TooLarge || (err && err.code === 'ERR_BUFFER_TOO_LARGE')) return fail('too_complex');
      return fail('broken_stream');
    }
    whole = true;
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
  const nextStream = streamFinder(buf, text);
  let outside = ''; // everything that is not stream data: the objects and dictionaries
  let from = 0;
  const left = Object.assign(meter, { unpacked: MAX_UNPACKED, work: MAX_FILTER_WORK, oddNames: MAX_ODD_NAMES, done: 0 });
  let objectStreams = 0;
  let details = false;
  let stream;
  while ((stream = nextStream(from))) {
    if (stream.odd) return fail('broken_stream');
    const { dataStart } = stream;
    const dict = decodeDict(stream.dict);
    const lengthMatch = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
    let dataEnd = lengthMatch ? dataStart + Number(lengthMatch[1]) : -1;
    const sureEnd = dataEnd >= 0 && dataEnd <= text.length && /^\s*endstream/.test(text.slice(dataEnd, dataEnd + 20));
    if (!sureEnd) {
      dataEnd = text.indexOf('endstream', dataStart);
      if (dataEnd < 0) return fail('broken_stream');
    }
    outside += text.slice(from, dataStart);
    from = dataEnd;
    const raw = text.slice(dataStart, dataEnd);

    // Object streams hold packed objects (including actions), so unpack and check them.
    const keys = dictNames(dict);
    const typed = keys.includes('ObjStm');
    if (!typed && !(keys.includes('N') && keys.includes('First'))) {
      const hidden = findNames(raw, objectInStream(raw) ? FIND_OUTSIDE : FIND_IN_STREAM_BYTES, left);
      if (hidden.tooMany) return fail('too_complex');
      if (hidden.blocked || hidden.packed) return failFor(hidden.blocked || 'ObjStm');
      details = details || (raw.includes('<dc:creator') && pdfNames(raw));
      continue;
    }
    if (typed) objectStreams += 1;
    // A real object stream's dictionary is a line or two; one Filter only, the one a reader would use.
    if (dict.length > 4096 || ['Filter', 'Length'].some((name) => keys.filter((k) => k === name).length > 1)) return fail('odd_object_stream');
    if (/[^\t\n\f\r -~]|#/.test(dict) || /[<>()%]/.test(dict.replace(/<<|>>/g, ''))) return fail('odd_object_stream');
    if (/\d\s+\d+\s+R\b/.test(dict.replace(/\/(?:Extends|Length)\s+\d+\s+\d+\s+R\b/g, ''))) return fail('unsupported_packing');
    if ((keys.includes('DecodeParms') || keys.includes('DP')) && /\/Predictor\s+(?!1\b)\d+/.test(dict)) return fail('unsupported_packing');
    const filters = filtersOf(dict);
    if (filters === null) return fail('unsupported_packing');
    const unpacked = unpackStream(buf.subarray(dataStart, dataEnd), filters, left, sureEnd);
    if (!unpacked.ok) return unpacked;
    left.unpacked -= unpacked.unpacked;
    left.work -= unpacked.work;
    const objects = unpacked.data.toString('latin1');
    const hit = findNames(objects, FIND_BLOCKED, left);
    if (hit.tooMany) return fail('too_complex');
    if (hit.blocked) return failFor(hit.blocked);
    details = details || pdfNames(objects);
  }
  outside += text.slice(from);

  const found = findNames(outside, FIND_OUTSIDE, left);
  if (found.tooMany) return fail('too_complex');
  if (found.blocked) return failFor(found.blocked);
  // Every object stream named outside the stream data must be one that was unpacked above.
  if (found.packed > objectStreams) return fail('odd_object_stream');
  return details || pdfNames(outside) ? { ok: true, details: true } : { ok: true };
}

module.exports = { checkPdf };
