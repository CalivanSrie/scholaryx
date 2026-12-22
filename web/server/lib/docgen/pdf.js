'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { subset, toPath } = require('./ttf');

const num = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');

function utf16Hex(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) out += hex4(text.charCodeAt(i));
  return out;
}

const textString = (text) => `<FEFF${utf16Hex(String(text))}>`;

function pdfDate(iso) {
  const d = new Date(iso);
  const t = Number.isNaN(d.getTime()) ? new Date(0) : d;
  const p = (n) => String(n).padStart(2, '0');
  return `D:${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}Z`;
}

function fontUse(font) {
  return { font, cids: new Map(), list: [{ gid: 0, text: '' }] };
}

function cidOf(use, gid, text) {
  const key = `${gid}\u0000${text}`;
  let cid = use.cids.get(key);
  if (cid === undefined) {
    cid = use.list.length;
    if (cid > 0xfffe) throw new Error('pdf: too many glyphs');
    use.cids.set(key, cid);
    use.list.push({ gid, text });
  }
  return cid;
}

function pathOps(font, gid) {
  const ops = [];
  let last = [0, 0];
  for (const s of toPath(font.outline(gid))) {
    if (s.op === 'M') {
      ops.push(`${num(s.x)} ${num(s.y)} m`);
      last = [s.x, s.y];
    } else if (s.op === 'L') {
      ops.push(`${num(s.x)} ${num(s.y)} l`);
      last = [s.x, s.y];
    } else if (s.op === 'Q') {
      const c1 = [last[0] + (2 / 3) * (s.cx - last[0]), last[1] + (2 / 3) * (s.cy - last[1])];
      const c2 = [s.x + (2 / 3) * (s.cx - s.x), s.y + (2 / 3) * (s.cy - s.y)];
      ops.push(`${num(c1[0])} ${num(c1[1])} ${num(c2[0])} ${num(c2[1])} ${num(s.x)} ${num(s.y)} c`);
      last = [s.x, s.y];
    } else ops.push('h');
  }
  return ops.join('\n');
}

function contentFor(items, height, uses, fonts, names) {
  const out = [];
  for (const item of items) {
    if (item.t === 'rect') {
      out.push(`${num(item.gray || 0)} g ${num(item.x)} ${num(height - item.y - item.h)} ${num(item.w)} ${num(item.h)} re f`);
    } else if (item.t === 'line') {
      out.push(`q ${num(item.gray || 0)} G ${num(item.w || 0.5)} w ${item.dash ? '[2 2] 0 d ' : ''}${num(item.x1)} ${num(height - item.y1)} m ${num(item.x2)} ${num(height - item.y2)} l S Q`);
    } else if (item.t === 'image') {
      out.push(`q ${num(item.w)} 0 0 ${num(item.h)} ${num(item.x)} ${num(height - item.y - item.h)} cm /${names.images[item.name]} Do Q`);
    } else if (item.t === 'text') {
      const font = fonts[item.font];
      const use = uses[item.font];
      const scale = item.size / font.unitsPerEm;
      const shapes = [];
      const parts = ['BT', `/${names.fonts[item.font]} ${num(item.size)} Tf`, `${num(item.gray || 0)} g`];
      let run = null;
      let expectX = 0;
      let runY = null;
      const close = () => {
        if (run) parts.push(`[${run.join('')}] TJ`);
        run = null;
      };
      for (const g of item.glyphs) {
        if (!g.text) {
          shapes.push(g);
          continue;
        }
        const cid = cidOf(use, g.gid, g.text);
        const py = height - g.y;
        if (run && runY === py) {
          const gap = g.x - expectX;
          if (Math.abs(gap) > 0.0005) run.push(` ${num((-gap * 1000) / item.size)} `);
          run.push(`<${hex4(cid)}>`);
        } else {
          close();
          parts.push(`1 0 0 1 ${num(g.x)} ${num(py)} Tm`);
          run = [`<${hex4(cid)}>`];
          runY = py;
        }
        expectX = g.x + font.advance(g.gid) * scale;
      }
      close();
      parts.push('ET');
      out.push(parts.join('\n'));
      for (const g of shapes) {
        out.push(`q ${num(item.gray || 0)} g ${num(scale)} 0 0 ${num(scale)} ${num(g.x)} ${num(height - g.y)} cm\n${pathOps(font, g.gid)}\nf Q`);
      }
    }
  }
  return out.join('\n');
}

function toUnicode(use) {
  const entries = use.list.map((e, cid) => [cid, e.text]).filter(([cid, text]) => cid > 0 && text);
  const blocks = [];
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    blocks.push(`${part.length} beginbfchar\n${part.map(([cid, text]) => `<${hex4(cid)}> <${utf16Hex(text)}>`).join('\n')}\nendbfchar`);
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...blocks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
}

function subsetTag(use) {
  const h = crypto.createHash('sha256').update(use.list.map((e) => `${e.gid}:${e.text}`).join('|')).digest();
  return [...h.subarray(0, 6)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
}

function writePdf(layout, { fonts, images = {}, info = {} }) {
  const objects = [];
  const reserve = () => objects.push(null);
  const set = (n, body) => {
    objects[n - 1] = body;
  };
  const add = (body) => objects.push(body);
  const stream = (dict, data, { compress = true } = {}) => {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
    const body = compress ? zlib.deflateSync(raw) : raw;
    return { dict: `${dict}${compress ? ' /Filter /FlateDecode' : ''} /Length ${body.length} >>`, data: body };
  };

  const catalog = reserve();
  const pagesRef = reserve();
  const uses = {};
  for (const key of Object.keys(fonts)) uses[key] = fontUse(fonts[key]);
  const names = { fonts: {}, images: {} };
  Object.keys(fonts).forEach((key, i) => { names.fonts[key] = `F${i + 1}`; });
  const imageRefs = {};
  Object.entries(images).forEach(([key, img], i) => {
    names.images[key] = `Im${i + 1}`;
    let smask = null;
    if (img.alpha) smask = add(stream(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8`, img.alpha));
    const space = img.colors === 1 ? '/DeviceGray' : '/DeviceRGB';
    if (img.kind === 'jpeg') {
      imageRefs[key] = add(stream(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${img.colors === 4 ? '/DeviceCMYK' : space} /BitsPerComponent 8 /Filter /DCTDecode`, img.data, { compress: false }));
    } else {
      imageRefs[key] = add(stream(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${space} /BitsPerComponent 8${smask ? ` /SMask ${smask} 0 R` : ''}`, img.pixels));
    }
  });

  const pageRefs = [];
  const contents = layout.pages.map((items) => contentFor(items, layout.height, uses, fonts, names));
  const fontRefs = {};
  for (const [key, use] of Object.entries(uses)) {
    if (use.list.length <= 1 && !layout.pages.some((items) => items.some((it) => it.t === 'text' && it.font === key))) continue;
    const font = use.font;
    const tag = subsetTag(use);
    const base = `${tag}+${font.postscriptName}`;
    const scale = 1000 / font.unitsPerEm;
    const file = subset(font, use.list.map((e) => e.gid));
    const fileRef = add(stream(`<< /Length1 ${file.length}`, file));
    const descriptor = add({ dict: `<< /Type /FontDescriptor /FontName /${base} /Flags 32 /FontBBox [${font.bbox.map((v) => num(v * scale)).join(' ')}] /ItalicAngle ${num(font.italicAngle)} /Ascent ${num(font.ascender * scale)} /Descent ${num(font.descender * scale)} /CapHeight ${num(font.capHeight * scale)} /StemV ${key === 'bold' ? 140 : 80} /FontFile2 ${fileRef} 0 R >>` });
    const map = Buffer.alloc(use.list.length * 2);
    use.list.forEach((e, cid) => map.writeUInt16BE(e.gid, cid * 2));
    const mapRef = add(stream('<<', map));
    const widths = use.list.map((e) => num(font.advance(e.gid) * scale)).join(' ');
    const cidFont = add({ dict: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 0 /W [0 [${widths}]] /CIDToGIDMap ${mapRef} 0 R >>` });
    const cmapRef = add(stream('<<', toUnicode(use)));
    fontRefs[key] = add({ dict: `<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${cmapRef} 0 R >>` });
  }
  const fontDict = Object.entries(fontRefs).map(([key, ref]) => `/${names.fonts[key]} ${ref} 0 R`).join(' ');
  const imageDict = Object.entries(imageRefs).map(([key, ref]) => `/${names.images[key]} ${ref} 0 R`).join(' ');
  for (const content of contents) {
    const contentRef = add(stream('<<', content));
    pageRefs.push(add({ dict: `<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${num(layout.width)} ${num(layout.height)}] /Resources << /ProcSet [/PDF /Text /ImageC /ImageB] /Font << ${fontDict} >>${imageDict ? ` /XObject << ${imageDict} >>` : ''} >> /Contents ${contentRef} 0 R >>` }));
  }
  set(pagesRef, { dict: `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>` });
  const lang = info.lang ? ` /Lang ${textString(info.lang)}` : '';
  set(catalog, { dict: `<< /Type /Catalog /Pages ${pagesRef} 0 R${lang} >>` });
  const when = pdfDate(info.date || 0);
  const infoRef = add({ dict: `<< /Title ${textString(info.title || '')} /Subject ${textString(info.subject || '')} /Producer ${textString('Scholaryx')} /Creator ${textString('Scholaryx')} /CreationDate (${when}) /ModDate (${when}) >>` });

  const chunks = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(offset);
    const head = Buffer.from(`${i + 1} 0 obj\n${obj.dict}\n`, 'latin1');
    const parts = obj.data ? [head, Buffer.from('stream\n', 'latin1'), obj.data, Buffer.from('\nendstream\nendobj\n', 'latin1')] : [head, Buffer.from('endobj\n', 'latin1')];
    for (const p of parts) {
      chunks.push(p);
      offset += p.length;
    }
  });
  const id = crypto.createHash('md5').update(String(info.id || info.title || '')).digest('hex').toUpperCase();
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${infoRef} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

module.exports = { writePdf, textString, utf16Hex };
