'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { readPdf, extractText } = require('../lib/pdf-read');

const W = (text) => String(text).replace(/\s+/g, '');
const glyphBox = (font, gid) => {
  const d = font.glyphData(gid);
  return d ? { xMin: d.readInt16BE(2), yMin: d.readInt16BE(4), xMax: d.readInt16BE(6), yMax: d.readInt16BE(8) } : null;
};

function anchorPair(font, baseGid, markGid, types) {
  for (const lookup of font.layout.gpos.lookups) {
    for (const sub of lookup.subs) {
      if (!types.includes(sub.type) || !sub.markCov.has(markGid) || !sub.baseCov.has(baseGid)) continue;
      const mark = sub.marks[sub.markCov.get(markGid)];
      const base = sub.bases[sub.baseCov.get(baseGid)][mark.cls];
      if (base) return { x: base.x - mark.anchor.x, y: base.y - mark.anchor.y };
    }
  }
  return null;
}

const UPPER = /[\u0E31\u0E34-\u0E37\u0E47]/;
const TONE = /[\u0E48-\u0E4E]/;
const LOWER = /[\u0E38-\u0E3A]/;
const isMark = (g) => !g.text || UPPER.test(g.text) || TONE.test(g.text) || LOWER.test(g.text);

function pngPixels(png) {
  const zlib = require('node:zlib');
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'a PNG file');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const parts = [];
  for (let at = 8; at < png.length;) {
    const len = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  return { width, height, raw: zlib.inflateSync(Buffer.concat(parts)) };
}

function inkOf(layout, fonts, keep, scale) {
  const { createCanvas, flatten } = require('../lib/raster');
  const { toPath } = require('../../server/lib/docgen/ttf');
  const canvas = createCanvas(Math.round(layout.width * scale), Math.round(layout.height * scale));
  for (const item of layout.pages[0]) {
    if (item.t !== 'text') continue;
    const font = fonts[item.font];
    const s = item.size / font.unitsPerEm;
    for (const g of item.glyphs) if (keep(g)) canvas.fill(flatten(toPath(font.outline(g.gid)), (x, y) => [(g.x + x * s) * scale, (g.y - y * s) * scale]));
  }
  const { width, height, raw } = pngPixels(canvas.png());
  const dark = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) dark[y * width + x] = raw[y * (width * 3 + 1) + 1 + x * 3] < 128 ? 1 : 0;
  return dark;
}

const overlap = (a, b) => a.reduce((n, v, i) => n + (v && b[i] ? 1 : 0), 0);
const inked = (a) => a.reduce((n, v) => n + v, 0);

function blockTexts(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === 'heading' || b.type === 'paragraph' || b.type === 'qr') out.push(b.text);
    else if (b.type === 'fields') b.rows.forEach((r) => out.push(r.label, r.value));
    else if (b.type === 'signature') out.push(b.name ? `(${b.name})` : '', b.title);
    else if (b.type === 'table') out.push(...b.columns.map((c) => c.label), ...b.rows.flat());
  }
  return out.join('');
}

async function unitChecks({ check, root }) {
  const vault = require('../../server/lib/vault');
  vault.initVault({ secret: () => 'docgen-check-key', setSecret() {} });
  const docgen = require('../../server/lib/docgen');
  const { shape } = require('../../server/lib/docgen/shape');
  const { layoutDocument, wrap, createShaper, STYLES } = require('../../server/lib/docgen/layout');
  const { writePdf } = require('../../server/lib/docgen/pdf');
  const { pageSvg } = require('../../server/lib/docgen/svg');
  const T = require('../../server/lib/docgen/templates');
  const fonts = docgen.loadFonts();
  const font = fonts.regular;
  const gid = (ch) => font.glyphId(ch.codePointAt(0));
  const glyphsOf = (text) => shape(font, text).glyphs;

  await check('docgen: Thai vowels and tone marks sit on the font anchors (mark to base, mark to mark)', async () => {
    for (const [word, base, mark] of [['กิ', 'ก', 'ิ'], ['กุ', 'ก', 'ุ'], ['นั', 'น', 'ั'], ['ก่', 'ก', '่']]) {
      const [b, m] = glyphsOf(word);
      assert.equal(b.gid, gid(base));
      const a = anchorPair(font, b.gid, m.gid, [4]);
      assert.ok(a, `${word}: the font has an anchor`);
      assert.deepEqual([m.x - b.x, m.y - b.y], [a.x, a.y], `${word}: mark on the base anchor`);
    }
    const [b, v, tone] = glyphsOf('กี่');
    const a = anchorPair(font, v.gid, tone.gid, [6]);
    assert.ok(a, 'the font stacks a tone on an upper vowel');
    assert.deepEqual([tone.x - v.x, tone.y - v.y], [a.x, a.y], 'tone on the vowel anchor');
    assert.equal(b.text + v.text + tone.text, 'กี่');
  });

  await check('docgen: stacked marks never overlap, and marks move left of tall consonants (ป ฝ ฟ)', async () => {
    for (const word of ['กี่', 'ปี่', 'กั้', 'ปั้', 'ฝั่', 'ฟื้', 'ที่', 'ชื่']) {
      const [, v, tone] = glyphsOf(word);
      const vb = glyphBox(font, v.gid);
      const tb = glyphBox(font, tone.gid);
      assert.ok(tone.y + tb.yMin >= v.y + vb.yMax - 15, `${word}: the tone sits above the vowel`);
    }
    const right = (g) => g.x + font.advance(g.gid);
    for (const tall of ['ป', 'ฝ', 'ฟ']) {
      const [kb, km] = glyphsOf('ก่');
      const [tb, tm] = glyphsOf(`${tall}่`);
      const kTone = glyphBox(font, km.gid);
      const tTone = glyphBox(font, tm.gid);
      assert.ok((tm.x + tTone.xMax) - right(tb) < (km.x + kTone.xMax) - right(kb) - 40, `${tall}: the tone moves left of the tail`);
      const [pb, pv] = glyphsOf(`${tall}ิ`);
      const vBox = glyphBox(font, pv.gid);
      assert.ok(pv.x + vBox.xMax <= right(pb) - 20, `${tall}: the upper vowel ends before the tail`);
    }
  });

  await check('docgen: sara am, mai han-akat with a tone, and consonants that lose their tail above a lower vowel', async () => {
    for (const word of ['น้ำ', 'ค่ำ', 'ทำ', 'ปล้ำ']) {
      const gs = glyphsOf(word);
      assert.equal(gs.map((g) => g.text).join(''), word, `${word} reads back the same`);
      assert.equal(gs[gs.length - 1].text, 'ำ', `${word}: sara am is the last glyph`);
    }
    const tam = glyphsOf('ทำ');
    const ring = tam.find((g) => g.text === '');
    assert.ok(ring && ring.gid === gid('ํ'), 'the nikhahit of sara am is drawn on its own');
    assert.ok(ring.x >= tam[0].x && ring.x <= tam[tam.length - 1].x + 1, 'over the consonant');
    const [, nik] = glyphsOf('ค่ำ');
    assert.notEqual(nik.gid, gid('่'), 'a tone with sara am is raised over the ring');
    const kh = glyphsOf('กั้');
    const hb = glyphBox(font, kh[1].gid);
    const tb = glyphBox(font, kh[2].gid);
    assert.ok(kh[2].y + tb.yMin >= kh[1].y + hb.yMax - 15, 'tone above mai han-akat');
    assert.notEqual(glyphsOf('ญู')[0].gid, gid('ญ'), 'ญ loses its tail above sara uu');
    assert.notEqual(glyphsOf('ฐุ')[0].gid, gid('ฐ'), 'ฐ loses its tail above sara u');
    assert.equal(glyphsOf('ญา')[0].gid, gid('ญ'), 'ญ keeps its tail otherwise');
  });

  await check('docgen: Thai lines break only between words (Intl.Segmenter), never inside one', async () => {
    const text = 'หนังสือฉบับนี้ให้ไว้เพื่อรับรองว่านักศึกษาผู้นี้กำลังศึกษาอยู่ในมหาวิทยาลัยและมีความประพฤติเรียบร้อยตลอดระยะเวลาที่ศึกษา';
    const bounds = new Set([0]);
    for (const s of new Intl.Segmenter('th', { granularity: 'word' }).segment(text)) bounds.add(s.index + s.segment.length);
    const lines = wrap(createShaper(fonts), fonts, STYLES.paragraph, text, 120);
    assert.ok(lines.length >= 4, 'it wraps');
    let at = 0;
    for (const line of lines) {
      at += line.pieces.map((p) => p.run.glyphs.map((g) => g.text).join('')).join('').length;
      assert.ok(bounds.has(at), `break at ${at} is a word boundary`);
      assert.ok(line.width <= 120.01);
    }
    assert.equal(at, text.length);
  });

  await check('docgen: a template with an unknown placeholder or table source is refused; known ones pass', async () => {
    const base = T.DEFAULT_TEMPLATES[0];
    const bad = JSON.parse(JSON.stringify(base));
    bad.body.th.push({ type: 'paragraph', text: 'ค่า {{subject.salary}} และ {{field.nope}}' });
    assert.throws(() => T.cleanTemplate(bad, { key: base.key }), (e) => e.code === 'unknown_placeholder' && e.detail.includes('subject.salary') && e.detail.includes('field.nope'));
    const table = JSON.parse(JSON.stringify(base));
    table.body.en.push({ type: 'table', columns: [{ label: 'A' }], source: 'grades.table' });
    assert.throws(() => T.cleanTemplate(table, { key: base.key }), (e) => e.code === 'unknown_placeholder');
    assert.doesNotThrow(() => T.cleanTemplate(table, { key: base.key, tableSources: ['grades.table'] }));
    assert.equal(T.cleanTemplate(base, { key: base.key }).key, 'student_status');
    assert.throws(() => T.cleanTemplate({ ...base, body: { en: [{ type: 'html', text: '<b>' }], th: [] } }, { key: base.key }), (e) => e.code === 'invalid_fields');
    assert.throws(() => T.cleanTemplate(base, { key: 'Bad Key' }), (e) => e.code === 'invalid_fields');
  });

  const { createDb, ConflictError } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-docgen-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  const engine = docgen.createDocgen({ db, access: null, settings: { get: () => ({}) }, branding: { institution: { name: 'Example University', nameLocal: 'มหาวิทยาลัยตัวอย่าง' } } });
  const student = await db.findUserByLogin('64000001');
  const hostile = ') \\ ( <</Type /Page>> endstream %%EOF {{subject.name}} <script>x</script> \u0000';

  await check('docgen: the student status template makes valid PDFs in Thai and English whose text reads back exactly (ToUnicode)', async () => {
    for (const lang of ['th', 'en']) {
      const made = await engine.issue({ templateKey: 'student_status', subjectUserId: student.id, lang, fields: { purpose: hostile }, issuedBy: { id: 'u-demo-staff' }, origin: 'https://docs.example.edu' });
      assert.match(made.document.code, docgen.CODE);
      const pdf = readPdf(made.pdf);
      assert.ok(pdf.count > 10);
      const lines = extractText(pdf)[0];
      const snapshot = engine.openSnapshot(made.document);
      assert.equal(snapshot.lang, lang);
      assert.equal(W(lines.join('')), W(blockTexts(snapshot.blocks)), `${lang}: every character reads back`);
      assert.ok(lines.join(' ').includes(lang === 'th' ? 'หนังสือรับรองการเป็นนักศึกษา' : 'Student Status Certificate'));
      assert.ok(W(lines.join('')).includes(W(hostile.replace('\u0000', ''))), 'the odd value is plain text, the placeholder in it is not filled in');
      assert.ok(!lines.join('').includes('จิรายุใจดี<script>'), 'values are never filled in twice');
      assert.equal(docgen.fingerprintOf(snapshot), made.document.fingerprint, 'the fingerprint is the substituted data');
      const again = await engine.pdfOf(made.document);
      assert.ok(again.equals(made.pdf), 'printing again gives the same file');
      const text = made.pdf.toString('latin1');
      assert.ok(!text.includes('<script>') && !text.includes('<</Type /Page>> endstream'), 'no value reaches the file as PDF syntax');
      assert.match(text, /\/ToUnicode \d+ 0 R/);
      assert.match(text, /\/FontFile2 \d+ 0 R/);
    }
  });

  await check('docgen: the same layout drawn as SVG uses the same glyph positions', async () => {
    const snapshot = engine.openSnapshot((await db.listIssuedDocuments({ subjectUserId: student.id, limit: 1 }))[0]);
    const { layout } = await engine.render(snapshot);
    const svg = pageSvg(layout, 0, fonts);
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    const texts = layout.pages[0].filter((i) => i.t === 'text');
    assert.equal((svg.match(/<path /g) || []).length, texts.length);
    const g = texts[0].glyphs[0];
    const scale = texts[0].size / fonts[texts[0].font].unitsPerEm;
    const first = require('../../server/lib/docgen/ttf').toPath(fonts[texts[0].font].outline(g.gid))[0];
    assert.ok(svg.includes(`M${Math.round((g.x + first.x * scale) * 100) / 100} ${Math.round((g.y - first.y * scale) * 100) / 100}`));
    assert.ok(layout.pages[0].some((i) => i.t === 'rect'), 'the QR code is drawn');
  });

  await check('docgen: drawn headless, no vowel or tone mark touches its consonant, tones clear the vowel below, and lower vowels clear ญ ฐ ฎ ฏ', async () => {
    const words = 'ปี่ ป่า ปู่ ฟ้า ฟื้น ฟิ์ ฝิ ฝ่ ที่ ชื่อ น้ำ ค่ำ ปล้ำ กุ้ง กั้น ศักดิ์ ตุ๊ จิ๋ว ญู ฐุ ฎุ ฏู ญาติ ฤๅษี';
    const layout = layoutDocument({ page: { margins: { top: 5, right: 5, bottom: 5, left: 5 } }, blocks: [{ type: 'heading', level: 1, text: words, align: 'left' }], fonts });
    const scale = 8;
    const bases = inkOf(layout, fonts, (g) => !isMark(g), scale);
    const marks = inkOf(layout, fonts, isMark, scale);
    const uppers = inkOf(layout, fonts, (g) => UPPER.test(g.text), scale);
    const tones = inkOf(layout, fonts, (g) => !g.text || TONE.test(g.text), scale);
    const lowers = inkOf(layout, fonts, (g) => LOWER.test(g.text), scale);
    assert.ok(inked(uppers) > 1000 && inked(tones) > 1000 && inked(lowers) > 1000, 'every kind of mark is drawn');
    assert.equal(overlap(bases, marks), 0, 'no mark is drawn over a consonant');
    assert.equal(overlap(uppers, tones), 0, 'no tone is drawn over an upper vowel');
    assert.equal(overlap(lowers, uppers), 0);
  });

  await check('docgen: the sample script writes each page as PDF, SVG and PNG from the same layout, ready to look at', async () => {
    const { execFileSync } = require('node:child_process');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-docgen-look-'));
    execFileSync(process.execPath, [path.join(root, 'scripts', 'docgen-sample.js'), out], { cwd: root, stdio: 'pipe' });
    for (const name of ['student_status-th', 'student_status-en', 'thai-marks']) {
      assert.equal(readPdf(fs.readFileSync(path.join(out, `${name}.pdf`))).count > 5, true, `${name}.pdf`);
      assert.match(fs.readFileSync(path.join(out, `${name}.svg`), 'utf8'), /^<svg [^>]*viewBox="0 0 595.28 841.89"/);
      const { width, height, raw } = pngPixels(fs.readFileSync(path.join(out, `${name}.png`)));
      assert.ok(width > 300 && height > 400, `${name}.png size`);
      let darkCount = 0;
      for (let i = 0; i < raw.length; i++) if (raw[i] < 100) darkCount += 1;
      assert.ok(darkCount > 1000, `${name}.png is not blank`);
    }
    fs.rmSync(out, { recursive: true, force: true });
  });

  await check('docgen: limits: at most 20 pages and 2,000 table rows', async () => {
    const page = { margins: { top: 20, right: 20, bottom: 20, left: 20 } };
    const long = Array.from({ length: 900 }, (_, i) => ({ type: 'paragraph', text: `บรรทัดที่ ${i}` }));
    assert.throws(() => layoutDocument({ page, blocks: long, fonts }), (e) => e.code === 'too_many_pages');
    const rows = Array.from({ length: 2001 }, (_, i) => [`${i}`, 'x']);
    assert.throws(() => layoutDocument({ page, blocks: [{ type: 'table', columns: [{ label: 'n' }, { label: 'v' }], rows }], fonts }), (e) => e.code === 'too_many_rows');
    const ok = layoutDocument({ page, blocks: [{ type: 'table', columns: [{ label: 'n' }, { label: 'ค่า' }], rows: rows.slice(0, 150) }], fonts });
    assert.ok(ok.pages.length > 1 && ok.pages.length <= 20, 'a long table goes on to more pages');
    const pdf = readPdf(writePdf(ok, { fonts, info: { title: 'x' } }));
    assert.equal(extractText(pdf).length, ok.pages.length);
  });

  await check('docgen: issued documents in the json database: by code, by unit, revoke once, codes are unique', async () => {
    const list = await db.listIssuedDocuments({ subjectUserId: student.id });
    assert.equal(list.length, 2);
    const one = list[0];
    assert.equal((await db.getIssuedDocumentByCode(one.code)).id, one.id);
    assert.equal((await db.listIssuedDocuments({ unitIds: ['nowhere'] })).length, 0);
    await assert.rejects(db.createIssuedDocument({ ...one, id: 'doc_another0001' }), (e) => e instanceof ConflictError && e.field === 'code');
    const r = await db.revokeIssuedDocument(one.id, { by: 'x', reason: 'ผิด', at: '2026-11-22T01:00:00.000Z' });
    assert.equal(r.revokedAt, '2026-11-22T01:00:00.000Z');
    const r2 = await db.revokeIssuedDocument(one.id, { by: 'y', reason: 'again' });
    assert.equal(r2.revokedBy, 'x', 'revoked only once');
    assert.ok(!one.snapshot.includes('จิรายุ') && !Buffer.from(one.snapshot, 'base64').toString('utf8').includes('จิรายุ'), 'the snapshot is sealed');
    await db.saveDocTemplate({ ...T.DEFAULT_TEMPLATES[0], key: 'x_letter', updatedBy: 'a' });
    assert.equal((await db.getDocTemplate('x_letter')).updatedBy, 'a');
    assert.ok((await db.listDocTemplates()).some((t) => t.key === 'x_letter'));
  });

  await check('docgen: the PostgreSQL adapter, schema and json-to-postgres copy cover templates and issued documents', async () => {
    const pg = fs.readFileSync(path.join(root, 'server', 'db', 'adapters', 'postgres.js'), 'utf8');
    for (const m of ['getDocTemplate', 'listDocTemplates', 'saveDocTemplate', 'createIssuedDocument', 'getIssuedDocument', 'getIssuedDocumentByCode', 'listIssuedDocuments', 'revokeIssuedDocument']) {
      assert.ok(pg.includes(`async ${m}(`), m);
      assert.equal(typeof db[m], 'function', m);
    }
    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS scx_doc_templates/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS scx_issued_documents/);
    assert.match(schema, /UNIQUE INDEX IF NOT EXISTS scx_issued_documents_code_key/);
    const copy = fs.readFileSync(path.join(root, 'scripts', 'json-to-postgres.js'), 'utf8');
    assert.ok(copy.includes('scx_doc_templates') && copy.includes('scx_issued_documents'));
  });

  await check('docgen: a language that is off, or that a template lacks, falls back to a language that is on', async () => {
    const thaiOnly = docgen.createDocgen({ db, access: null, settings: { get: () => ({ languages: { enabled: ['th'], default: 'th' } }) }, branding: {} });
    const made = await thaiOnly.issue({ templateKey: 'student_status', subjectUserId: student.id, lang: 'en', fields: {}, issuedBy: { id: 'x' } });
    assert.equal(made.document.lang, 'th');
    assert.ok(W(extractText(readPdf(made.pdf))[0].join('')).includes(W('หนังสือรับรองการเป็นนักศึกษา')));
    const englishOnly = JSON.parse(JSON.stringify(T.DEFAULT_TEMPLATES[0]));
    englishOnly.key = 'x_english';
    englishOnly.body.th = [];
    await engine.saveTemplate('x_english', englishOnly, { name: 'Check' });
    const en = await thaiOnly.issue({ templateKey: 'x_english', subjectUserId: student.id, lang: 'th', fields: {}, issuedBy: { id: 'x' } });
    assert.equal(en.document.lang, 'en', 'the template has English only');
    assert.match(docgen.formatDate('2026-11-22T00:00:00Z', 'th'), /2569/);
    assert.match(docgen.formatDate('2026-11-22T00:00:00Z', 'en'), /2026/);
  });

  await check('docgen: other systems add placeholders; the QR code uses the shared browser module', async () => {
    const name = `checks.x${Date.now().toString(36)}`;
    docgen.registerSource(name, { feature: 'docgen', describe: { en: 'Check', th: 'ทดสอบ' }, resolve: (subject) => `<${subject.studentId}>` });
    assert.throws(() => docgen.registerSource('subject.other', { resolve: () => '' }));
    assert.throws(() => docgen.registerSource(name, { resolve: () => '' }));
    const t = JSON.parse(JSON.stringify(T.DEFAULT_TEMPLATES[0]));
    t.key = 'x_source';
    t.body.en = [{ type: 'paragraph', text: `Value {{${name}}}` }];
    const saved = await engine.saveTemplate('x_source', t, { name: 'Check' });
    const made = await engine.issue({ templateKey: saved.key, subjectUserId: student.id, lang: 'en', fields: {}, issuedBy: { id: 'x' } });
    assert.ok(W(extractText(readPdf(made.pdf))[0].join('')).includes('Value<64000001>'));
    const m = await docgen.qrMatrix('https://docs.example.edu/verify?code=ABCD-EFGH-JKMN');
    assert.ok(Array.isArray(m) && m.length >= 21 && m.every((r) => r.length === m.length));
    const browser = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'qr.js'), 'utf8');
    assert.match(browser, /from '\.\/qr-matrix\.js'/);
  });
}

async function httpChecks({ check, call, signIn }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asFacultyStaff = () => signIn('staff-002', 'scholaryx-staff2');
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asTeacher = () => signIn('teacher-001', 'scholaryx-teacher');
  const state = {};

  await check('docgen http: admins list, check, preview and save templates with the password; others cannot', async () => {
    await asAdmin();
    const list = await call('GET', '/api/admin/docgen/templates');
    assert.equal(list.status, 200, JSON.stringify(list.data));
    const base = list.data.templates.find((t) => t.key === 'student_status');
    assert.ok(base && base.builtIn && base.langs.includes('th') && base.langs.includes('en'));
    const full = (await call('GET', '/api/admin/docgen/templates/student_status')).data.template;
    const bad = { ...full, body: { ...full.body, en: [...full.body.en, { type: 'paragraph', text: '{{subject.secret}}' }] } };
    const refused = await call('POST', '/api/admin/docgen/templates/student_status', { body: { template: bad, password: 'scholaryx-admin' } });
    assert.equal(refused.status, 400);
    assert.equal(refused.data.error, 'unknown_placeholder');
    assert.match(refused.data.detail, /subject\.secret/);
    assert.equal((await call('POST', '/api/admin/docgen/templates/student_status', { body: { template: full } })).data.error, 'proof_needed');
    const changed = { ...full, fields: [...full.fields, { key: 'year', name: { en: 'Year', th: 'ชั้นปี' }, type: 'number' }] };
    const saved = await call('POST', '/api/admin/docgen/templates/student_status', { body: { template: changed, password: 'scholaryx-admin' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.template.custom, true);
    const audit = await call('GET', '/api/admin/audit/search?action=doc_template_changed&limit=5');
    assert.ok(audit.data.entries.length >= 1);
    const preview = await call('POST', '/api/admin/docgen/templates/student_status/preview', { body: { lang: 'th' }, raw: true });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(preview.data).subarray(0, 5).toString(), '%PDF-');
    assert.equal((await call('GET', '/api/admin/docgen/templates/no_such')).status, 404);
    await asStudent();
    assert.equal((await call('GET', '/api/admin/docgen/templates')).status, 403);
    assert.equal((await call('POST', '/api/docgen/issue', { body: { templateKey: 'student_status', subjectUserId: 'u-demo-student' } })).status, 403);
    await asStaff();
    assert.equal((await call('GET', '/api/admin/docgen/templates')).status, 403);
  });

  await check('docgen http: the template preview comes back as page pictures (SVG) for the editor, without any code issued', async () => {
    await asAdmin();
    const full = (await call('GET', '/api/admin/docgen/templates/student_status')).data.template;
    const r = await call('POST', '/api/admin/docgen/templates/preview/preview', { body: { template: { ...full, key: 'preview' }, lang: 'en', format: 'svg' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.pages, 1);
    assert.equal(r.data.svg.length, 1);
    assert.match(r.data.svg[0], /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.ok(!/<script|<foreignObject|href=/i.test(r.data.svg[0]), 'only shapes');
    const bad = await call('POST', '/api/admin/docgen/templates/preview/preview', { body: { template: { ...full, body: { en: [{ type: 'paragraph', text: '{{nope.x}}' }], th: [] } }, format: 'svg' } });
    assert.equal(bad.data.error, 'unknown_placeholder');
    assert.equal((await call('GET', '/api/admin/docgen/templates/preview')).status, 404, 'a preview saves nothing');
  });

  await check('docgen http: the Certificates page is for those who issue; the menu shows it to them only', async () => {
    await asStaff();
    const page = await call('GET', '/certificates');
    assert.equal(page.status, 200);
    assert.match(page.data, /lazy\.js\?page=certificates/);
    await asStudent();
    assert.equal((await call('GET', '/certificates')).status, 302);
    await asAdmin();
    assert.equal((await call('GET', '/certificates')).status, 302, 'admins edit templates; issuing is staff work');
    const menus = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'core', 'menus.js'), 'utf8');
    const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(menus).toString('base64')}`);
    const hrefs = (permissions) => menuFor({ permissions }).items.map((i) => i.href);
    assert.ok(hrefs(['requests.own', 'staff.requests', 'docgen.issue']).includes('/certificates'));
    assert.ok(!hrefs(['requests.own', 'staff.requests']).includes('/certificates'));
    assert.ok(!hrefs(['requests.own']).includes('/certificates'));
    assert.ok(!menuFor({ permissions: ['requests.own', 'staff.requests', 'docgen.issue'] }, { featureOn: (k) => k !== 'docgen' }).items.some((i) => i.href === '/certificates'));
  });

  await check('docgen http: staff issue a certificate in their scope with the password; out of scope is not found', async () => {
    await asAdmin();
    const other = await call('POST', '/api/admin/users', { body: { studentId: '66000999', name: 'ปัณณ์ ต่างคณะ', email: 'pan.other@example.org', role: 'student', faculty: 'คณะบริหารธุรกิจ' } });
    assert.equal(other.status, 201, JSON.stringify(other.data));
    state.otherId = other.data.user.id;
    await asStaff();
    const found = await call('GET', '/api/docgen/students?q=64000001');
    assert.ok(found.data.students.some((s) => s.id === 'u-demo-student'));
    const templates = await call('GET', '/api/docgen/templates');
    assert.ok(templates.data.templates.some((t) => t.key === 'student_status'));
    const body = { templateKey: 'student_status', subjectUserId: 'u-demo-student', lang: 'th', fields: { purpose: 'ขอทุน (ภาค 2) \\ <x>', year: '3' } };
    assert.equal((await call('POST', '/api/docgen/issue', { body })).data.error, 'proof_needed');
    assert.equal((await call('POST', '/api/docgen/issue', { body: { ...body, fields: { year: 'สาม' }, password: 'scholaryx-staff' } })).status, 400);
    const made = await call('POST', '/api/docgen/issue', { body: { ...body, password: 'scholaryx-staff' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    state.doc = made.data.document;
    assert.match(state.doc.code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const pdf = await call('GET', `/api/docgen/documents/${state.doc.id}/pdf`, { raw: true });
    assert.equal(pdf.status, 200);
    const lines = extractText(readPdf(Buffer.from(pdf.data)))[0].join('');
    assert.ok(W(lines).includes(W('ขอทุน (ภาค 2) \\ <x>')));
    assert.ok(W(lines).includes(state.doc.code));
    await asFacultyStaff();
    assert.equal((await call('POST', '/api/docgen/issue', { body: { ...body, subjectUserId: state.otherId, password: 'scholaryx-staff2' } })).status, 404, 'a student of another faculty');
    assert.ok(!(await call('GET', '/api/docgen/students?q=66000999')).data.students.length);
    const listed = await call('GET', '/api/docgen/documents?subjectUserId=u-demo-student');
    assert.ok(listed.data.documents.some((d) => d.id === state.doc.id && d.canRevoke));
    const audit = await asAdmin().then(() => call('GET', '/api/admin/audit/search?action=document_issued&limit=5'));
    assert.ok(audit.data.entries.length >= 1);
  });

  await check('docgen http: the student sees and downloads their own document; others get not found', async () => {
    await asStudent();
    const mine = await call('GET', '/api/docgen/documents');
    assert.equal(mine.status, 200);
    assert.ok(mine.data.documents.some((d) => d.id === state.doc.id));
    assert.equal((await call('GET', `/api/docgen/documents/${state.doc.id}/pdf`, { raw: true })).status, 200);
    assert.equal((await call('GET', '/api/docgen/documents?subjectUserId=u-demo-staff')).status, 403);
    await asTeacher();
    assert.equal((await call('GET', `/api/docgen/documents/${state.doc.id}/pdf`)).status, 404);
    assert.equal((await call('GET', '/api/docgen/documents/doc_nope00000000/pdf')).status, 404);
    assert.equal((await call('POST', `/api/docgen/documents/${state.doc.id}/revoke`, { body: { reason: 'x' } })).status, 403);
  });

  await check('docgen http: /verify shows a valid document, then "revoked" after staff revoke it with a reason and the password', async () => {
    const seen = await call('GET', `/api/verify/${state.doc.code}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.data));
    assert.equal(seen.data.status, 'valid');
    assert.equal(seen.data.document.th, 'หนังสือรับรองการเป็นนักศึกษา');
    assert.equal(seen.data.student.number, '6400****');
    assert.ok(!seen.data.student.name.includes('ใจดี'), 'the family name is hidden');
    assert.equal((await call('GET', `/api/verify/${state.doc.code.replace(/-/g, '').toLowerCase()}`)).data.reference, state.doc.code);
    assert.equal((await call('GET', '/api/verify/ABCD-EFGH-JKMN')).status, 404);
    await asStaff();
    assert.equal((await call('POST', `/api/docgen/documents/${state.doc.id}/revoke`, { body: { password: 'scholaryx-staff' } })).status, 400);
    assert.equal((await call('POST', `/api/docgen/documents/${state.doc.id}/revoke`, { body: { reason: 'ออกผิดฉบับ' } })).data.error, 'proof_needed');
    const done = await call('POST', `/api/docgen/documents/${state.doc.id}/revoke`, { body: { reason: 'ออกผิดฉบับ', password: 'scholaryx-staff' } });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.ok(done.data.document.revokedAt);
    assert.equal((await call('POST', `/api/docgen/documents/${state.doc.id}/revoke`, { body: { reason: 'อีก', password: 'scholaryx-staff' } })).status, 409);
    const after = await call('GET', `/api/verify/${state.doc.code}`);
    assert.equal(after.data.status, 'revoked');
    assert.equal(after.data.valid, false);
    assert.ok(after.data.revokedAt);
    await asStudent();
    assert.equal((await call('GET', `/api/docgen/documents/${state.doc.id}/pdf`)).status, 404, 'a revoked document is not handed out again');
    const mine = (await call('GET', '/api/docgen/documents?subjectUserId=u-demo-student')).data.documents.find((d) => d.id === state.doc.id);
    assert.ok(mine && mine.revokedAt, 'the student still sees it, marked as revoked');
    assert.equal(mine.revokeReason, undefined, 'the reason stays with staff');
    await asAdmin();
    assert.ok((await call('GET', '/api/admin/audit/search?action=document_revoked&limit=5')).data.entries.length >= 1);
  });
}

async function docgenChecks({ check, root, call, signIn }) {
  await unitChecks({ check, root });
  if (call) await httpChecks({ check, call, signIn });
}

module.exports = { docgenChecks };
