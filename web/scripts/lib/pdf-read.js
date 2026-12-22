'use strict';

const zlib = require('node:zlib');

function readPdf(buf) {
  const text = buf.toString('latin1');
  if (!text.startsWith('%PDF-1.')) throw new Error('no PDF header');
  if (!/%%EOF\s*$/.test(text)) throw new Error('no %%EOF at the end');
  const sx = text.lastIndexOf('startxref');
  const xrefAt = Number(text.slice(sx + 9).trim().split(/\s+/)[0]);
  if (text.slice(xrefAt, xrefAt + 4) !== 'xref') throw new Error('startxref does not point at the xref table');
  const head = /^xref\s+0\s+(\d+)\s+/.exec(text.slice(xrefAt));
  if (!head) throw new Error('bad xref header');
  const count = Number(head[1]);
  const entries = text.slice(xrefAt + head[0].length).split('\n').slice(0, count);
  const offsets = entries.map((line) => Number(line.slice(0, 10)));
  if (!entries[0].startsWith('0000000000 65535 f')) throw new Error('xref entry 0 is not free');
  for (let i = 1; i < count; i++) {
    if (!/^\d{10} 00000 n \r?$/.test(entries[i]) && !/^\d{10} 00000 n $/.test(entries[i])) throw new Error(`xref entry ${i} malformed`);
    if (!text.startsWith(`${i} 0 obj`, offsets[i])) throw new Error(`xref entry ${i} does not point at object ${i}`);
  }
  const trailer = text.slice(text.indexOf('trailer', xrefAt));
  const size = Number((/\/Size (\d+)/.exec(trailer) || [])[1]);
  if (size !== count) throw new Error('trailer /Size does not match the xref');
  const root = Number((/\/Root (\d+) 0 R/.exec(trailer) || [])[1]);
  if (!root) throw new Error('trailer has no /Root');
  const objects = new Map();
  for (let i = 1; i < count; i++) {
    const start = offsets[i];
    const end = text.indexOf('endobj', start);
    const body = text.slice(start, end);
    const dictEnd = body.indexOf('\nstream\n');
    if (dictEnd >= 0) {
      const dict = body.slice(0, dictEnd);
      const length = Number((/\/Length (\d+)/.exec(dict) || [])[1]);
      const from = start + dictEnd + 8;
      let data = buf.subarray(from, from + length);
      if (text.slice(from + length, from + length + 10) !== '\nendstream') throw new Error(`object ${i}: /Length does not end at endstream`);
      if (/\/Filter \/FlateDecode/.test(dict)) data = zlib.inflateSync(data);
      objects.set(i, { dict, data });
    } else objects.set(i, { dict: body });
  }
  return { objects, root, count };
}

function cmapOf(data) {
  const map = new Map();
  const s = data.toString('latin1');
  for (const block of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]*)>/g)) {
      let out = '';
      for (let i = 0; i < m[2].length; i += 4) out += String.fromCharCode(parseInt(m[2].slice(i, i + 4), 16));
      map.set(parseInt(m[1], 16), out);
    }
  }
  return map;
}

function extractText(pdf) {
  const { objects } = pdf;
  const ref = (dict, key) => Number((new RegExp(`/${key} (\\d+) 0 R`).exec(dict) || [])[1]);
  const pages = [...objects.entries()].filter(([, o]) => /\/Type \/Page\b/.test(o.dict)).map(([n]) => n);
  const out = [];
  for (const n of pages) {
    const page = objects.get(n).dict;
    const fonts = new Map();
    const fontBlock = /\/Font << ([^>]*) >>/.exec(page);
    if (fontBlock) {
      for (const m of fontBlock[1].matchAll(/\/(F\d+) (\d+) 0 R/g)) {
        const font = objects.get(Number(m[2]));
        const cmap = objects.get(ref(font.dict, 'ToUnicode'));
        fonts.set(m[1], cmap ? cmapOf(cmap.data) : new Map());
      }
    }
    const content = objects.get(ref(page, 'Contents')).data.toString('latin1');
    const lines = [];
    for (const bt of content.matchAll(/BT\n([\s\S]*?)\nET/g)) {
      let font = null;
      let line = '';
      for (const tok of bt[1].matchAll(/\/(F\d+) [\d.]+ Tf|<([0-9A-F]+)>/g)) {
        if (tok[1]) font = fonts.get(tok[1]);
        else if (font) for (let i = 0; i < tok[2].length; i += 4) line += font.get(parseInt(tok[2].slice(i, i + 4), 16)) ?? '�';
      }
      lines.push(line);
    }
    out.push(lines);
  }
  return out;
}

module.exports = { readPdf, extractText, cmapOf };
