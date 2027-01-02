'use strict';

/**
 * Word (.docx) check. A .docx is a zip of XML files. Refused:
 *   - macros (.docm, vbaProject.bin), embedded objects/programs, ActiveX, add-ins
 *   - links that make Word fetch something from the internet or another computer when opened
 *     (remote templates, linked pictures, file:// and \\server paths)
 *   - DDE / INCLUDETEXT / INCLUDEPICTURE field codes (can run commands or fetch files), whatever
 *     namespace prefix they use and with XML entities decoded
 *   - other files Word would import when opening (altChunk: RTF, HTML, MHT), sub-documents, frames
 *   - DOCTYPE in any XML part (entity tricks against programs that read the file later), unfinished tags,
 *     XML that is not valid UTF-8 or UTF-16, or that declares another encoding than its bytes have
 *   - a main document that is not where _rels/.rels points or not of the Word document type
 *   - broken, password-protected or oversized zips (zip bombs), odd file paths, duplicate entries,
 *     and bytes before or after the zip
 * Every part that is XML is checked, whatever its name or folder.
 */

const zlib = require('node:zlib');
const { isAscii, isUtf8 } = require('node:buffer');
const { wordNames } = require('./details');

const MAX_ENTRIES = 2000;
const MAX_TOTAL_UNPACKED = 100 * 1024 * 1024;
const MAX_RATIO = 200; // unpacked size / packed size for one entry
const MAX_XML_PART = 32 * 1024 * 1024; // one XML part of a form is far smaller
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const BLOCKED_PATH = /(^|\/)(vbaProject\.bin|vbaData\.xml|activeX\/|embeddings\/)|\.(bin|exe|dll|com|scr|msi|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta|jar|lnk|docm|dotm|xlsm|pptm)$/i;
const BLOCKED_FIELDS = /^\s*(DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK|AUTOTEXTLIST)\b/i;
const BLOCKED_RELATIONSHIPS = new Set([
  'afchunk', 'oleobject', 'package', 'control', 'activexcontrol', 'activexcontrolbinary', 'subdocument', 'frame',
  'vbaproject', 'wordvbadata', 'keymapcustomizations', 'attachedtoolbars', 'webextension', 'webextensiontaskpanes',
]);
const BLOCKED_ELEMENTS = new Set(['altChunk', 'OLEObject', 'subDoc']);
const XML_START = /^[ \t\r\n]*<(\?|!--|!DOCTYPE|[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?[ \t\r\n/>])/i;
const XML_TYPE = /[/+]xml[ \t]*(;|$)/i;
const DECLARATION_START = /^[ \t\r\n]*<\?xml[ \t\r\n]/;
const DECLARATION = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"[\w.-]*"|'[\w.-]*')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"([\w.-]+)"|'([\w.-]+)'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"[a-z]*"|'[a-z]*'))?[ \t\r\n]*\?>/;
const ENCODINGS = { utf8: /^utf-?8$/i, le: /^utf-?16(le)?$/i, be: /^utf-?16(be)?$/i };

function fail(reason) {
  return { ok: false, reason };
}

function findEndRecord(buf) {
  const stop = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/** Reads the zip's table of contents. Returns entries or a failure. */
function readZip(buf) {
  if (buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) return fail('not_zip');
  const eocd = findEndRecord(buf);
  if (eocd < 0) return fail('not_zip');
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const commentLength = buf.readUInt16LE(eocd + 20);
  if (disk || cdDisk || count !== buf.readUInt16LE(eocd + 8)) return fail('broken_zip');
  if (count === 0xffff || cdOffset === 0xffffffff) return fail('broken_zip'); // zip64 is never needed here
  if (eocd + 22 + commentLength !== buf.length) return fail('data_after_end');
  if (count > MAX_ENTRIES) return fail('too_complex');
  if (cdOffset + cdSize !== eocd) return fail('broken_zip');

  const entries = [];
  const seen = new Set();
  let pos = cdOffset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > eocd || buf.readUInt32LE(pos) !== 0x02014b50) return fail('broken_zip');
    const kind = (buf.readUInt32LE(pos + 38) >>> 28) & 0xf;
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const packed = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLength);
    pos += 46 + nameLength + extraLength + commentLen;

    if (flags & 0x41) return fail('locked'); // encrypted
    if (method !== 0 && method !== 8) return fail('broken_zip');
    if (!name || name.length > 255 || /[\\:\0]|^\/|(^|\/)\.\.(\/|$)/.test(name)) return fail('bad_path');
    if (![0, 4, 8].includes(kind)) return fail('bad_path');
    const key = name.toLowerCase();
    if (seen.has(key)) return fail('duplicate_entry');
    seen.add(key);
    total += size;
    if (total > MAX_TOTAL_UNPACKED) return fail('too_complex');
    if (size > 1024 * 1024 && size / Math.max(packed, 1) > MAX_RATIO) return fail('too_complex');

    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) return fail('broken_zip');
    const localNameLength = buf.readUInt16LE(localOffset + 26);
    const localExtra = buf.readUInt16LE(localOffset + 28);
    if (buf.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength) !== name) return fail('broken_zip');
    const dataStart = localOffset + 30 + localNameLength + localExtra;
    if (dataStart + packed > cdOffset) return fail('broken_zip');
    entries.push({ name, method, crc, packed, size, dataStart });
  }
  if (pos !== eocd) return fail('broken_zip');
  return { ok: true, entries };
}

function unpack(buf, entry) {
  const raw = buf.subarray(entry.dataStart, entry.dataStart + entry.packed);
  const data = entry.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: entry.size + 1 });
  if (data.length !== entry.size || zlib.crc32(data) !== entry.crc) throw new Error('crc');
  return data;
}

const ENTITIES = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
const decodeXml = (s) => s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|quot|apos|amp|lt|gt);/g, (whole, e) => {
  if (e[0] !== '#') return ENTITIES[e];
  const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

/** Where the tag starting at `from` ends ('>' outside quoted values), or -1 if it never does. */
function tagEnd(xml, from) {
  let quote = '';
  for (let i = from; i < xml.length; i++) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
    else if (c === '<') return -1;
  }
  return -1;
}

class BrokenXml extends Error {}

/**
 * A part's text when the part is XML by its name (.xml, .rels), its content type or its content (UTF-8,
 * or UTF-16 with or without its mark), or null when it is not XML (pictures and other binary parts).
 * Throws BrokenXml for XML in any other encoding, or whose bytes and declared encoding do not match.
 */
function xmlText(data, named) {
  if (data.length >= 8) {
    for (const read of ['readUInt32BE', 'readUInt32LE']) {
      if ([0xfeff, 0x3c].includes(data[read](0)) && data[read](4) < 0x80) throw new BrokenXml();
    }
  }
  const [a, b, c, d] = data;
  if (a === 0x4c && b === 0x6f && c === 0xa7 && d === 0x94) throw new BrokenXml();
  const decoders = {
    utf8: (part) => part.toString('utf8'),
    le: (part) => part.toString('utf16le'),
    be: (part) => Buffer.from(part.subarray(0, part.length & ~1)).swap16().toString('utf16le'),
  };
  let kind = 'utf8';
  let skip = a === 0xef && b === 0xbb && c === 0xbf ? 3 : 0;
  if (a === 0xff && b === 0xfe) [kind, skip] = ['le', 2];
  else if (a === 0xfe && b === 0xff) [kind, skip] = ['be', 2];
  else if (a !== 0 && b === 0) kind = 'le';
  else if (a === 0 && b !== 0) kind = 'be';
  const body = data.subarray(skip);
  if (!named && !/^[ \t\r\n]*(<|$)/.test(decoders[kind](body.subarray(0, 64)))) return null;
  const text = decoders[kind](body);
  if (!named && !XML_START.test(text)) return null;
  const valid = kind === 'utf8' ? isUtf8(body) : body.length % 2 === 0 && text.isWellFormed();
  if (!valid || text.includes('\0') || !/^[ \t\r\n]*(<|$)/.test(text)) throw new BrokenXml();
  if (DECLARATION_START.test(text)) {
    const declaration = DECLARATION.exec(text);
    if (!declaration) throw new BrokenXml();
    const encoding = declaration[1] ?? declaration[2];
    const plainAscii = kind === 'utf8' && /^(us-)?ascii$/i.test(encoding || '') && isAscii(body);
    if (encoding && !plainAscii && !ENCODINGS[kind].test(encoding)) throw new BrokenXml();
  }
  return text;
}

/**
 * An XML part as pieces, in one pass (regexes here could be made to backtrack for seconds):
 * { text } for character data, { name, tag, closing, empty } for element tags (name without its namespace prefix).
 * Throws BrokenXml for an unfinished tag, comment or CDATA section.
 */
function* xmlPieces(xml) {
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt !== pos) yield { text: decodeXml(xml.slice(pos, lt < 0 ? xml.length : lt)) };
    if (lt < 0) return;
    const special = [['<![CDATA[', ']]>'], ['<!--', '-->'], ['<?', '?>']].find(([start]) => xml.startsWith(start, lt));
    if (special) {
      const end = xml.indexOf(special[1], lt + special[0].length);
      if (end < 0) throw new BrokenXml();
      if (special[0] === '<![CDATA[') yield { text: xml.slice(lt + 9, end) };
      pos = end + special[1].length;
      continue;
    }
    const gt = tagEnd(xml, lt + 1);
    if (gt < 0) throw new BrokenXml();
    const tag = xml.slice(lt + 1, gt);
    const closing = tag.startsWith('/');
    const qname = tag.slice(closing ? 1 : 0).split(/[\s/]/, 1)[0];
    yield { name: qname.slice(qname.indexOf(':') + 1), tag, closing, empty: tag.endsWith('/') };
    pos = gt + 1;
  }
}

function* tags(xml) {
  for (const piece of xmlPieces(xml)) if (piece.tag !== undefined) yield piece;
}

const TAG_NAME = /^\/?[^\s/=]+/;
const NEXT_ATTRIBUTE = /[\s/]*([^\s/="'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TAG_REST = /[\s/]*$/y;

function attributes(tag) {
  const out = new Map();
  let at = (TAG_NAME.exec(tag) || [''])[0].length;
  for (;;) {
    NEXT_ATTRIBUTE.lastIndex = at;
    const m = NEXT_ATTRIBUTE.exec(tag);
    if (!m) break;
    if (out.has(m[1])) throw new BrokenXml();
    out.set(m[1], m[2] ?? m[3]);
    at = NEXT_ATTRIBUTE.lastIndex;
  }
  TAG_REST.lastIndex = at;
  if (!TAG_REST.test(tag)) throw new BrokenXml();
  return out;
}

function attr(tag, name) {
  let value = null;
  for (const [key, given] of attributes(tag)) {
    if (key.slice(key.indexOf(':') + 1) !== name) continue;
    if (value !== null) throw new BrokenXml();
    value = decodeXml(given);
  }
  return value ?? '';
}

/**
 * Every field code in a Word XML part: fldSimple instructions, and complex fields with their
 * instrText pieces (split over runs) joined from fldChar "begin" to "separate"/"end".
 */
function fieldCodes(xml) {
  const codes = [];
  const open = []; // complex fields, innermost last: { code, reading }
  let inInstr = false;
  for (const piece of xmlPieces(xml)) {
    const top = open[open.length - 1];
    if (piece.tag === undefined) {
      if (inInstr && top && top.reading) top.code += piece.text;
      continue;
    }
    if (/instr\s*=/.test(piece.tag)) codes.push(attr(piece.tag, 'instr'));
    if (piece.name === 'instrText') inInstr = !piece.closing && !piece.empty;
    if (piece.name !== 'fldChar') continue;
    const type = attr(piece.tag, 'fldCharType').trim();
    if (type === 'begin') open.push({ code: '', reading: true });
    else if (top && (type === 'separate' || type === 'end')) {
      if (top.reading) codes.push(top.code);
      top.reading = false;
      if (type === 'end') open.pop();
    }
  }
  return codes.concat(open.filter((f) => f.reading).map((f) => f.code));
}

/**
 * A relationship target as a part name inside the zip (percent-escapes decoded, . and .. resolved
 * from the package root), or null if it cannot be one.
 */
function partName(target) {
  let path;
  try {
    path = decodeURIComponent(target.trim());
  } catch {
    return null;
  }
  const parts = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return /[\\:]/.test(path) || !parts.length ? null : parts.join('/');
}

/** A lookup of the content type [Content_Types].xml gives a part: its Override, else the Default for its extension. */
function contentTypes(types) {
  const overrides = new Map();
  const defaults = new Map();
  for (const { name, tag } of tags(types)) {
    if (name === 'Override') {
      const key = partName(attr(tag, 'PartName'))?.toLowerCase();
      if (key && !overrides.has(key)) overrides.set(key, attr(tag, 'ContentType').trim());
    } else if (name === 'Default') defaults.set(attr(tag, 'Extension').trim().toLowerCase(), attr(tag, 'ContentType').trim());
  }
  return (part) => {
    const key = part.toLowerCase();
    if (overrides.has(key)) return overrides.get(key);
    const dot = key.lastIndexOf('.');
    return (dot > key.lastIndexOf('/') && defaults.get(key.slice(dot + 1))) || '';
  };
}

/** The main document is the one part _rels/.rels points to, it exists, and it has the Word document type. */
function mainDocumentOk(rootRels, typeOf, names) {
  const main = [...tags(rootRels)].filter((t) => t.name === 'Relationship' && /\/officeDocument$/i.test(attr(t.tag, 'Type').trim()));
  if (main.length !== 1) return false;
  const part = partName(attr(main[0].tag, 'Target'));
  return Boolean(part) && names.has(part.toLowerCase()) && typeOf(part) === MAIN_TYPE;
}

/**
 * @param {Buffer} buf
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function checkDocx(buf) {
  const zip = readZip(buf);
  if (!zip.ok) return zip;
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  for (const required of ['[Content_Types].xml', '_rels/.rels']) {
    if (!byName.has(required)) return fail('not_word');
  }

  let rootRels = '';
  let details = false;
  let typeOf = () => '';
  const typesPart = byName.get('[Content_Types].xml');
  for (const entry of [typesPart, ...zip.entries.filter((e) => e !== typesPart)]) {
    if (BLOCKED_PATH.test(entry.name)) return fail('active_content');
    let text;
    try {
      text = xmlText(unpack(buf, entry), /\.(xml|rels)$/i.test(entry.name) || XML_TYPE.test(typeOf(entry.name)));
    } catch (err) {
      return fail(err instanceof BrokenXml ? 'broken_xml' : 'broken_zip');
    }
    if (text === null) continue;
    if (entry.size > MAX_XML_PART) return fail('too_complex');
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return fail('active_content');

    if (entry === typesPart) {
      if (/macroEnabled|vbaProject|activeX|oleObject/i.test(text)) return fail('active_content');
      if (!text.includes(MAIN_TYPE)) return fail('not_word');
    }
    if (entry.name === '_rels/.rels') rootRels = text;
    if (wordNames(entry.name, text)) details = true;

    try {
      const found = checkPart(text);
      if (found) return found;
      if (entry === typesPart) typeOf = contentTypes(text);
    } catch (err) {
      if (err instanceof BrokenXml) return fail('broken_xml');
      throw err;
    }
  }
  const names = new Set(zip.entries.map((e) => e.name.toLowerCase()));
  if (!mainDocumentOk(rootRels, typeOf, names)) return fail('not_word');
  return details ? { ok: true, details } : { ok: true };
}

/**
 * In any XML part: outside links and dangerous kinds of relationship, elements that import or embed
 * other files, and dangerous field codes; null if none.
 */
function checkPart(text) {
  for (const { name, tag } of tags(text)) {
    if (BLOCKED_ELEMENTS.has(name)) return fail('active_content');
    if (name !== 'Relationship') continue;
    const target = attr(tag, 'Target').trim();
    const type = attr(tag, 'Type').trim();
    if (/^(file:|\\\\|\/\/|mhtml:|ms-|search-ms:)/i.test(target)) return fail('outside_link');
    if (/^external$/i.test(attr(tag, 'TargetMode').trim()) && !/\/relationships\/hyperlink$/.test(type)) return fail('outside_link');
    if (BLOCKED_RELATIONSHIPS.has(type.slice(type.lastIndexOf('/') + 1).toLowerCase())) return fail('active_content');
  }
  if (fieldCodes(text).some((code) => BLOCKED_FIELDS.test(code))) return fail('active_content');
  return null;
}

module.exports = { checkDocx, readZip, xmlText, attributes, BrokenXml };
