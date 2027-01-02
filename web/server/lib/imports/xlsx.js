'use strict';

const zlib = require('node:zlib');
const { readZip, xmlText, attributes, BrokenXml } = require('../file-checks/docx');
const { withoutLongMarks } = require('../long-marks');

const MB = 1024 * 1024;
const LIMITS = { entries: 300, declared: 64 * MB, part: 24 * MB, unpacked: 40 * MB, columns: 76, cells: 600000, strings: 600000, spaces: 200 };
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const SHEET_SPACES = new Set([NS, 'http://purl.oclc.org/ooxml/spreadsheetml/main']);
const REL_SPACES = new Set([REL, 'http://purl.oclc.org/ooxml/officeDocument/relationships']);
const PACKAGE_SPACES = new Set(['http://schemas.openxmlformats.org/package/2006/relationships']);
const READ_ELEMENTS = new Set(['Relationship', 'sheet', 'si', 'row', 'c', 'v', 'is', 't', 'rPh']);

class Broken extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const ENTITIES = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
const decodeXml = (s) => s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|quot|apos|amp|lt|gt);/g, (whole, e) => {
  if (e[0] !== '#') return ENTITIES[e];
  const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const decodeEscapes = (s) => s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const PLAIN_TAG = /[^"'<>]*>/y;

function tagEnd(xml, from) {
  PLAIN_TAG.lastIndex = from;
  if (PLAIN_TAG.test(xml)) return PLAIN_TAG.lastIndex - 1;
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

const strict = (read) => (given) => {
  try {
    return read(given);
  } catch (err) {
    throw err instanceof BrokenXml ? new Broken('broken_xml') : err;
  }
};
const textOf = strict((data) => xmlText(data, true));
const attributesOf = strict(attributes);
const valueOf = (attrs, name) => decodeXml(attrs.get(name) ?? '');

const SPECIAL = [['<![CDATA[', ']]>'], ['<!--', '-->'], ['<?', '?>']];
const NAME = /[^\s/]*/y;

function scopeOf(tag, up, depth) {
  let spaces = null;
  for (const [key, value] of attributesOf(tag)) {
    if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
    if (!spaces) spaces = new Map(up.spaces);
    spaces.set(key.slice(6), decodeXml(value));
    if (spaces.size > LIMITS.spaces) throw new Broken('too_complex');
  }
  return spaces ? { spaces, up, depth } : up;
}

function* pieces(xml, own) {
  let pos = 0;
  let depth = 0;
  let scope = { spaces: new Map([['', ''], ['xml', 'xml']]), up: null, depth: 0 };
  let passing = 0;
  let foreign = false;
  let declared = xml.indexOf('xmlns');
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt !== pos && !passing) yield { text: decodeXml(xml.slice(pos, lt < 0 ? xml.length : lt)) };
    if (lt < 0) return;
    const mark = xml[lt + 1];
    const special = mark === '!' || mark === '?' ? SPECIAL.find(([start]) => xml.startsWith(start, lt)) : null;
    if (special) {
      const end = xml.indexOf(special[1], lt + special[0].length);
      if (end < 0) throw new Broken('broken_xml');
      if (special[0] === '<![CDATA[' && !passing) yield { text: xml.slice(lt + 9, end) };
      pos = end + special[1].length;
      continue;
    }
    if (mark === '!') throw new Broken('active_content');
    const gt = tagEnd(xml, lt + 1);
    if (gt < 0) throw new Broken('broken_xml');
    const tag = xml.slice(lt + 1, gt);
    const closing = tag.startsWith('/');
    NAME.lastIndex = closing ? 1 : 0;
    const qname = NAME.exec(tag)[0];
    const empty = tag.endsWith('/');
    const colon = qname.indexOf(':');
    const name = qname.slice(colon + 1);
    if (declared >= 0 && declared < lt) declared = xml.indexOf('xmlns', lt);
    const here = !closing && declared >= 0 && declared < gt ? scopeOf(tag, scope, depth + 1) : scope;
    const space = here.spaces.get(colon < 0 ? '' : qname.slice(0, colon));
    if (space === undefined) throw new Broken('broken_xml');
    const known = space === '' || own.has(space);
    const read = known && name !== 'extLst';
    if (!passing) {
      if (read) yield { name, tag, closing, empty, spaces: here.spaces };
    } else if (foreign && known && READ_ELEMENTS.has(name)) throw new Broken('broken_xml');
    if (closing) {
      if (passing === depth) passing = 0;
      if (scope.up && scope.depth === depth) scope = scope.up;
      depth -= 1;
    } else if (!empty) {
      depth += 1;
      scope = here;
      if (!passing && !read) {
        passing = depth;
        foreign = !known;
      }
    }
    pos = gt + 1;
  }
}

function openZip(buf) {
  const zip = readZip(buf);
  if (!zip.ok) throw new Broken(zip.reason);
  if (zip.entries.length > LIMITS.entries) throw new Broken('too_complex');
  if (zip.entries.reduce((n, e) => n + e.size, 0) > LIMITS.declared) throw new Broken('too_complex');
  const byName = new Map();
  for (const e of zip.entries) byName.set(e.name.toLowerCase(), e);
  let unpacked = 0;
  const entry = (name) => byName.get(String(name).toLowerCase()) || null;
  function part(name) {
    const e = entry(name);
    if (!e) return null;
    if (e.size > LIMITS.part) throw new Broken('too_complex');
    unpacked += e.size;
    if (unpacked > LIMITS.unpacked) throw new Broken('too_complex');
    const raw = buf.subarray(e.dataStart, e.dataStart + e.packed);
    let data;
    try {
      data = e.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: e.size + 1 });
    } catch (err) {
      throw new Broken(err && err.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_complex' : 'broken_zip');
    }
    if (data.length !== e.size) throw new Broken(data.length > e.size ? 'too_complex' : 'broken_zip');
    if (zlib.crc32(data) !== e.crc) throw new Broken('broken_zip');
    const text = textOf(data);
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Broken('active_content');
    return text;
  }
  return { entry, part, names: [...byName.keys()] };
}

function relationships(xml) {
  const out = new Map();
  for (const p of pieces(xml, PACKAGE_SPACES)) {
    if (p.name !== 'Relationship' || p.closing) continue;
    const attrs = attributesOf(p.tag);
    const id = valueOf(attrs, 'Id');
    if (out.has(id)) throw new Broken('broken_xml');
    out.set(id, { id, type: valueOf(attrs, 'Type'), target: valueOf(attrs, 'Target'), mode: valueOf(attrs, 'TargetMode') });
  }
  return [...out.values()];
}

function relationOf(attrs, spaces) {
  const found = [...attrs].filter(([key]) => key.endsWith(':id') && REL_SPACES.has(spaces.get(key.slice(0, -3))));
  if (found.length > 1) throw new Broken('broken_xml');
  return found.length ? decodeXml(found[0][1]) : '';
}

function firstSheet(workbook) {
  let first = null;
  for (const p of pieces(workbook, SHEET_SPACES)) {
    if (p.name !== 'sheet' || p.closing) continue;
    const attrs = attributesOf(p.tag);
    const id = relationOf(attrs, p.spaces);
    if (!/^(?:h|veryH)idden$/.test(valueOf(attrs, 'state'))) return id;
    first ??= id;
  }
  return first || '';
}

function resolvePath(base, target) {
  let t;
  try {
    t = decodeURIComponent(String(target).trim());
  } catch {
    throw new Broken('bad_path');
  }
  if (/^[a-z][\w+.-]*:|^\/\/|\\/i.test(t)) throw new Broken('bad_path');
  const parts = t.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) throw new Broken('bad_path');
      parts.pop();
    } else parts.push(seg);
  }
  if (!parts.length) throw new Broken('bad_path');
  return parts.join('/');
}

const relsOf = (partPath) => {
  const at = partPath.lastIndexOf('/');
  return `${partPath.slice(0, at + 1)}_rels/${partPath.slice(at + 1)}.rels`;
};

function locate(zip) {
  const types = zip.part('[Content_Types].xml');
  if (!types) throw new Broken('not_xlsx');
  if (/macroEnabled|vbaProject/i.test(types) || zip.names.some((n) => /(^|\/)vbaproject\.bin$/.test(n))) throw new Broken('active_content');
  if (!types.includes(MAIN_TYPE)) throw new Broken('not_xlsx');
  const rootRels = zip.part('_rels/.rels');
  if (!rootRels) throw new Broken('not_xlsx');
  const main = relationships(rootRels).filter((r) => /\/officeDocument$/.test(r.type));
  if (main.length !== 1) throw new Broken('not_xlsx');
  const workbookPath = resolvePath('', main[0].target);
  const workbook = zip.part(workbookPath);
  if (!workbook) throw new Broken('not_xlsx');
  const sheetId = firstSheet(workbook);
  if (!sheetId) throw new Broken('not_xlsx');
  const wbRels = zip.part(relsOf(workbookPath));
  if (!wbRels) throw new Broken('not_xlsx');
  const rels = relationships(wbRels);
  const sheet = rels.find((r) => r.id === sheetId && /\/worksheet$/.test(r.type));
  if (!sheet || /^external$/i.test(sheet.mode)) throw new Broken('not_xlsx');
  const strings = rels.find((r) => /\/sharedStrings$/.test(r.type) && !/^external$/i.test(r.mode));
  const sheetPath = resolvePath(workbookPath, sheet.target);
  if (!zip.entry(sheetPath)) throw new Broken('not_xlsx');
  return { sheetPath, stringsPath: strings ? resolvePath(workbookPath, strings.target) : '' };
}

function sharedStrings(xml) {
  const out = [];
  let cur = null;
  let inT = false;
  let skip = 0;
  for (const p of pieces(xml, SHEET_SPACES)) {
    if (p.text !== undefined) {
      if (cur !== null && inT && !skip) cur += p.text;
      continue;
    }
    if (p.name === 'si') {
      if (p.empty) out.push('');
      else if (p.closing) {
        out.push(cur || '');
        cur = null;
      } else cur = '';
      if (out.length > LIMITS.strings) throw new Broken('too_complex');
    } else if (p.name === 't') inT = !p.closing && !p.empty;
    else if (p.name === 'rPh' && !p.empty) skip += p.closing ? -1 : 1;
  }
  return out;
}

function columnIndex(ref) {
  const m = /^([A-Za-z]{1,4})\d*$/.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const clean = (s) => withoutLongMarks(s).normalize('NFC').replace(/\s+/g, ' ').trim();

function cellValue(cell, strings) {
  const text = cell.text;
  if (cell.type === 's') {
    const i = Number(text.trim());
    return Number.isInteger(i) && i >= 0 && i < strings.length ? decodeEscapes(strings[i]) : '';
  }
  if (cell.type === 'b') return text.trim() === '1' ? 'true' : 'false';
  if (cell.type === 'e') return '';
  if (cell.type === 'inlineStr' || cell.type === 'str') return decodeEscapes(text);
  return text;
}

function sheetRows(xml, strings, { maxRows }) {
  const rows = [];
  let row = null;
  let cell = null;
  let rowNo = 0;
  let inV = false;
  let inIs = false;
  let inT = false;
  let skip = 0;
  let cells = 0;
  const endCell = () => {
    const value = clean(cellValue(cell, strings));
    if (value !== '') {
      if (cell.col < 0 || cell.col >= LIMITS.columns) throw new Broken('too_many_columns');
      cells += 1;
      if (cells > LIMITS.cells) throw new Broken('too_complex');
      row.cells[cell.col] = value;
    }
    row.next = cell.col + 1;
    cell = null;
  };
  const endRow = () => {
    if (row.cells.some((c) => c)) {
      rows.push({ line: row.line, cells: Array.from(row.cells, (c) => c || '') });
      if (rows.length > maxRows) throw new Broken('too_many_rows');
    }
    row = null;
  };
  for (const p of pieces(xml, SHEET_SPACES)) {
    if (p.text !== undefined) {
      if (cell && !skip && (inV || (inIs && inT))) cell.text += p.text;
      continue;
    }
    if (p.name === 'row') {
      if (p.closing) {
        if (row) endRow();
        continue;
      }
      if (row) endRow();
      const r = Number(valueOf(attributesOf(p.tag), 'r'));
      rowNo = Number.isInteger(r) && r > rowNo && r <= 1048576 ? r : rowNo + 1;
      row = { line: rowNo, cells: [], next: 0 };
      if (p.empty) endRow();
    } else if (p.name === 'c' && row) {
      if (p.closing) {
        if (cell) endCell();
        continue;
      }
      if (cell) endCell();
      const attrs = attributesOf(p.tag);
      const ref = valueOf(attrs, 'r');
      cell = { col: ref ? columnIndex(ref) : row.next, type: valueOf(attrs, 't'), text: '' };
      if (p.empty) endCell();
    } else if (p.name === 'v') inV = !p.closing && !p.empty;
    else if (p.name === 'is') inIs = !p.closing && !p.empty;
    else if (p.name === 't') inT = !p.closing && !p.empty;
    else if (p.name === 'rPh' && !p.empty) skip += p.closing ? -1 : 1;
  }
  if (row) endRow();
  return rows;
}

function readXlsx(buf, { maxRows = 20001 } = {}) {
  const zip = openZip(buf);
  const { sheetPath, stringsPath } = locate(zip);
  const strings = stringsPath && zip.entry(stringsPath) ? sharedStrings(zip.part(stringsPath)) : [];
  return sheetRows(zip.part(sheetPath), strings, { maxRows });
}

function checkXlsx(buf) {
  try {
    const zip = openZip(buf);
    const { sheetPath, stringsPath } = locate(zip);
    for (const name of [sheetPath, stringsPath]) {
      const e = name ? zip.entry(name) : null;
      if (e && e.size > LIMITS.part) return { ok: false, reason: 'too_complex' };
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof Broken) return { ok: false, reason: err.reason };
    throw err;
  }
}

const XML_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
const esc = (s) => String(s == null ? '' : s).replace(XML_BAD, '').replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const RISKY = /^[=+\-@\t\r]/;

function columnName(i) {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const NUMBER_TEXT = /^-?\d{1,17}(\.\d{1,10})?$/;

function numberOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? { text: String(v), style: 3 } : null;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const text = typeof v.number === 'number' && Number.isFinite(v.number) ? String(v.number) : typeof v.number === 'string' ? v.number : '';
    if (!NUMBER_TEXT.test(text)) return null;
    return { text, style: v.decimals === 2 ? 4 : 3 };
  }
  return null;
}

const shownText = (v, typed) => {
  if (typed && v && typeof v === 'object' && !Array.isArray(v)) return v.number == null ? '' : String(v.number);
  return String(v == null ? '' : v);
};

function sheetXml(rows, { typed = false } = {}) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const widths = Array.from({ length: width }, (_, i) => Math.min(60, Math.max(10, ...rows.slice(0, 500).map((r) => shownText(r[i], typed).length + 2))));
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" style="0" customWidth="1"/>`).join('');
  const body = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
    const num = typed && y > 0 ? numberOf(v) : null;
    if (num) return `<c r="${columnName(x)}${y + 1}" s="${num.style}"><v>${num.text}</v></c>`;
    const text = shownText(v, typed);
    const style = y === 0 ? 2 : RISKY.test(text.replace(XML_BAD, '')) ? 1 : 0;
    return `<c r="${columnName(x)}${y + 1}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" quotePrefix="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const TYPED_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" quotePrefix="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" quotePrefix="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function zipFiles(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = Buffer.from(f.data, 'utf8');
    const packed = zlib.deflateRawSync(data);
    const name = Buffer.from(f.name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt16LE(0, 12);
    head.writeUInt16LE(33, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(head, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function writeXlsx(sheets, { typed = false } = {}) {
  const list = sheets.map((s, i) => ({ ...s, n: i + 1, name: String(s.name).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}` }));
  const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${MAIN_TYPE}"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list.map((s) => `<Override PartName="/xl/worksheets/sheet${s.n}.xml" ContentType="${sheetType}"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${list.map((s) => `<sheet name="${esc(s.name)}" sheetId="${s.n}" r:id="rId${s.n}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((s) => `<Relationship Id="rId${s.n}" Type="${REL}/worksheet" Target="worksheets/sheet${s.n}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: typed === true ? TYPED_STYLES : STYLES },
    ...list.map((s) => ({ name: `xl/worksheets/sheet${s.n}.xml`, data: sheetXml(s.rows, { typed: typed === true }) })),
  ];
  return zipFiles(files);
}

module.exports = { readXlsx, writeXlsx, checkXlsx, zipFiles, Broken, LIMITS, RISKY };
