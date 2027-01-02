'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { fakeSmtp } = require('./mail');

const ADMIN_PW = 'scholaryx-admin';
const ENG = 'คณะวิศวกรรมศาสตร์';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pw = (id) => `Calm-${Buffer.from(id).toString('hex').slice(-10)}-lake-2569`;
const csvOf = (rows) => Buffer.from(`﻿${rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')}\r\n`, 'utf8');
const plainCsv = (text) => Buffer.from(text, 'utf8');
const ACCOUNT_HEAD = ['student_id', 'email', 'name', 'faculty', 'role', 'staff_faculties', 'invite'];

function sheetPart(xml) {
  return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xml}</sheetData></worksheet>`;
}

function craftedXlsx(zipFiles, sheetXml, { extra = [], target = '/xl/worksheets/sheet1.xml' } = {}) {
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipFiles([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="${target}"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
    ...extra,
  ]);
}

function lyingSize(buf, entryName, declared) {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length - 4; i++) {
    const sig = out.readUInt32LE(i);
    if (sig === 0x04034b50 && out.toString('utf8', i + 30, i + 30 + out.readUInt16LE(i + 26)) === entryName) out.writeUInt32LE(declared, i + 22);
    if (sig === 0x02014b50 && out.toString('utf8', i + 46, i + 46 + out.readUInt16LE(i + 28)) === entryName) out.writeUInt32LE(declared, i + 24);
  }
  return out;
}

const PANEL_STUBS = {
  'core/api.js': 'export const api = async () => ({}); export class ApiError extends Error {}',
  'core/app-shell.js': 'export const appHeaders = () => ({});',
  'core/dom.js': 'export const h = () => ({}); export const icon = () => ({});',
  'core/i18n.js': 'export const t = (k) => k; export const getLang = () => "en"; export const hasText = () => true; export const pick = (v) => v; export const enabledLanguages = () => [{ code: "en", label: "English" }, { code: "th", label: "ไทย" }];',
  'core/toast.js': 'export const toast = () => {};',
  'core/errors.js': 'export const errorText = () => "";',
  'core/format.js': 'export const formatNumber = (n) => String(n);',
  'components/proof-dialog.js': 'export const withProof = (fn) => fn({});',
  'components/file-dialog.js': 'export const uploadErrorText = () => "";',
};

async function loadPanel(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-import-panel-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    for (const [file, source] of Object.entries(PANEL_STUBS)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), source);
    }
    fs.copyFileSync(path.join(root, 'public', 'js', 'components', 'import-panel.js'), path.join(dir, 'components', 'import-panel.js'));
    return await import(pathToFileURL(path.join(dir, 'components', 'import-panel.js')).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function unitChecks({ check, root }) {
  const x = require(path.join(root, 'server', 'lib', 'imports', 'xlsx.js'));
  const imports = require(path.join(root, 'server', 'lib', 'imports'));

  await check('imports: a type that compares rows with saved data must say which rows are hidden, unless its right covers the whole university', async () => {
    const def = (over) => ({
      permission: 'academics.manage', name: { en: 'Check', th: 'ตรวจ' }, columns: [{ key: 'code', type: 'text', name: { en: 'Code', th: 'รหัส' } }],
      parseRow: () => ({ value: {} }), commit: () => ({}), exportRows: () => [], ...over,
    });
    for (const [i, over] of [{ isUnchanged: () => true }, { currentRow: () => null }, { isUnchanged: () => true, isHidden: 'yes' }].entries()) {
      assert.throws(() => imports.registerType(`check-hidden-${i}`, def(over)), /isHidden/);
      assert.equal(imports.getType(`check-hidden-${i}`), null);
    }
  });

  await check('imports: the panel tells a wrong first row, a file with nothing valid, and a file of unchanged rows plus wrong rows apart', async () => {
    const { previewNotice } = await loadPanel(root);
    const key = (data) => (previewNotice(data) || {}).key || null;
    const headerError = [{ line: 1, column: 'notes', code: 'unknown_column' }];
    const rowError = [{ line: 3, column: 'email', code: 'bad_email' }];
    assert.equal(key({ token: 'x', total: 2, valid: 2, ready: 2, invalid: 0, unchanged: 0, errors: [] }), null);
    assert.equal(key({ token: null, total: 0, valid: 0, ready: 0, invalid: 0, unchanged: 0, headerErrors: true, errors: headerError }), 'imports.fixHeader');
    assert.equal(key({ token: null, total: 0, valid: 0, invalid: 0, unchanged: 0, errors: headerError }), 'imports.fixHeader', 'older answers without the flag');
    assert.equal(key({ token: null, total: 3, valid: 0, ready: 0, invalid: 3, unchanged: 0, headerErrors: false, errors: rowError }), 'imports.nothingValid');
    assert.equal(key({ token: null, total: 3, valid: 2, ready: 0, invalid: 1, unchanged: 2, headerErrors: false, errors: rowError }), 'imports.onlyUnchangedAndErrors');
    assert.equal(key({ token: null, total: 3, valid: 2, invalid: 1, unchanged: 2, errors: rowError }), 'imports.onlyUnchangedAndErrors', 'older answers without the flag');
    assert.equal(key({ token: null, total: 4, valid: 4, ready: 0, invalid: 0, unchanged: 4, headerErrors: false, errors: [] }), 'imports.nothingNew');
    assert.equal(key({ token: null, total: 0, valid: 0, ready: 0, invalid: 0, unchanged: 0, headerErrors: false, errors: [] }), 'imports.noRows');
    assert.equal(previewNotice({ token: null, total: 0, headerErrors: true, errors: headerError }).error, true);
    assert.equal(previewNotice({ token: null, total: 4, unchanged: 4, invalid: 0, headerErrors: false, errors: [] }).error, false);
    const texts = { en: JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8')), th: JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8')) };
    for (const k of ['imports.fixHeader', 'imports.nothingValid', 'imports.onlyUnchangedAndErrors', 'imports.nothingNew', 'imports.noRows']) for (const lang of ['en', 'th']) assert.ok(texts[lang][k], `${lang} ${k}`);
  });

  await check('imports: the xlsx writer and reader agree (Thai, quotes, markup, leading zeros, empty rows)', async () => {
    const rows = [['a', 'b', 'c'], ['=1+1', 'สมชาย & <ดี> "x"', '00123'], ['', '', ''], ['ใหม่', '', '@SUM(A1)']];
    const buf = x.writeXlsx([{ name: 'Data', rows }, { name: 'Guide', rows: [['only the first sheet is read']] }]);
    assert.deepEqual(x.checkXlsx(buf), { ok: true });
    assert.deepEqual(x.readXlsx(buf), [{ line: 1, cells: rows[0] }, { line: 2, cells: rows[1] }, { line: 4, cells: rows[3] }]);
    const sheet = zlib.inflateRawSync(buf.subarray(buf.indexOf('xl/worksheets/sheet1.xml') + 24)).toString('utf8');
    assert.doesNotMatch(sheet, /<f[ >]/, 'no formulas');
    assert.match(sheet, /<c r="A2" t="inlineStr" s="1">/, 'a value starting like a formula is marked as text (quote prefix)');
    assert.match(sheet, /<c r="C4" t="inlineStr" s="1">/);
    assert.match(sheet, /<c r="B2" t="inlineStr" s="0">/);
  });

  await check('imports: the xlsx writer keeps every value a text cell unless the caller asks for typed cells (only the statistics export does)', async () => {
    const rows = [['n', 'm'], [5, -5], ['007', '=1']];
    const plain = x.writeXlsx([{ name: 'D', rows }]);
    assert.equal(Buffer.compare(plain, x.writeXlsx([{ name: 'D', rows }], { typed: false })), 0);
    const part = (buf, name) => zlib.inflateRawSync(buf.subarray(buf.indexOf(name) + name.length)).toString('utf8');
    const t = (r, s, v) => `<c r="${r}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${v}</t></is></c>`;
    const body = `<sheetData><row r="1">${t('A1', 2, 'n')}${t('B1', 2, 'm')}</row><row r="2">${t('A2', 0, '5')}${t('B2', 1, '-5')}</row><row r="3">${t('A3', 0, '007')}${t('B3', 1, '=1')}</row></sheetData>`;
    assert.ok(part(plain, 'xl/worksheets/sheet1.xml').includes(body), 'numbers from other callers stay text, a leading minus is still quoted');
    const styles = part(plain, 'xl/styles.xml');
    assert.match(styles, /<cellXfs count="3">/);
    assert.doesNotMatch(styles, /numFmtId="2"/);
    const typed = part(x.writeXlsx([{ name: 'D', rows }], { typed: true }), 'xl/worksheets/sheet1.xml');
    assert.ok(typed.includes(`<row r="2"><c r="A2" s="3"><v>5</v></c><c r="B2" s="3"><v>-5</v></c></row><row r="3">${t('A3', 0, '007')}${t('B3', 1, '=1')}</row>`), typed);
  });

  await check('imports: the sheet that is read is the one a person sees first, whatever a sheet is called, and a file two programs could read differently is refused', async () => {
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const cellOf = (text) => `<row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`;
    const book = ({ sheets = '<sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/>', workbook = null, rels = '', first = sheetPart(cellOf('first')) } = {}) => x.zipFiles([
      { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
      { name: '_rels/.rels', data: `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: 'xl/workbook.xml', data: workbook || `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets}</sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/one.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/two.xml"/>${rels}</Relationships>` },
      { name: 'xl/worksheets/one.xml', data: first },
      { name: 'xl/worksheets/two.xml', data: sheetPart(cellOf('second')) },
    ]);
    const read = (options) => x.readXlsx(book(options))[0].cells[0];
    const refused = (options, what) => assert.throws(() => x.readXlsx(book(options)), (err) => err.reason === 'broken_xml', what);
    assert.equal(read(), 'first');
    for (const name of ["a r:id='rId2' b", 'a r:id=&quot;rId2&quot;', "x id='rId2'"]) assert.equal(read({ sheets: `<sheet name="${name}" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/>` }), 'first', name);
    assert.equal(read({ sheets: '<sheet name="A" sheetId="1" state="hidden" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/>' }), 'second', 'a hidden sheet is passed over');
    assert.equal(read({ sheets: '<sheet name="A" sheetId="1" state="veryHidden" r:id="rId1"/>' }), 'first', 'nothing else to read');
    assert.equal(read({ workbook: `<x:workbook xmlns:x="${MAIN}" xmlns:q="${REL}"><x:sheets><x:sheet name="A" id="rId2" q:id="rId1"/></x:sheets></x:workbook>` }), 'first', 'other prefixes for the same names');
    assert.equal(read({ workbook: `<workbook xmlns="${MAIN}" xmlns:r="${REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:AlternateContent><mc:Choice Requires="x15"><x15ac:absPath xmlns:x15ac="http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac" url="C:/a"/></mc:Choice></mc:AlternateContent><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets><extLst><ext uri="u"><sheet name="Z" r:id="rId2"/></ext></extLst></workbook>` }), 'first', 'what Excel itself writes beside the sheets');

    refused({ sheets: '<sheet name="A" sheetId="1" r:id="rId1" r:id="rId2"/>' }, 'one attribute twice');
    refused({ sheets: '<sheet name="A" sheetId="1" xmlns:s="http://purl.oclc.org/ooxml/officeDocument/relationships" r:id="rId1" s:id="rId2"/>' }, 'two links for one sheet');
    refused({ rels: `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/two.xml"/>` }, 'two places under one name');
    refused({ sheets: '<sheet name="A" sheetId="1" r:id=rId1/>' }, 'no quotes');
    refused({ sheets: '<no:sheet name="B" r:id="rId2"/><sheet name="A" sheetId="1" r:id="rId1"/>' }, 'a prefix nobody declared');
    refused({ first: sheetPart(`<z:note xmlns:z="urn:other"><row r="1"><c r="A1" t="inlineStr"><is><t>inside something else</t></is></c></row></z:note>`) }, 'a row inside an element of another kind');
    assert.deepEqual(x.checkXlsx(book({ sheets: '<sheet name="A" sheetId="1" r:id="rId1" r:id="rId2"/>' })), { ok: false, reason: 'broken_xml' }, 'the check of the file says the same as the reader');
  });

  await check('imports: xlsx from other programs: shared strings, numbers, true/false, cells without positions', async () => {
    const strings = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>student_id</t></si><si><r><t>na</t></r><r><t>me</t></r><rPh><t>skip</t></rPh></si><si><t xml:space="preserve">  สมหญิง   ดี </t></si></sst>';
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const buf = x.zipFiles([
      { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
      { name: '_rels/.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: 'xl/workbook.xml', data: `<workbook xmlns:r="${REL}"><sheets><sheet name="S" sheetId="7" r:id="rId3"/><sheet name="T" sheetId="1" r:id="rId1"/></sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/other.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="worksheets/first.xml"/><Relationship Id="rId9" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
      { name: 'xl/sharedStrings.xml', data: strings },
      { name: 'xl/worksheets/first.xml', data: sheetPart('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="3"><c><v>64000001</v></c><c t="s"><v>2</v></c><c r="D3" t="b"><v>1</v></c><c r="E3"><f>1+1</f><v>2</v></c></row>') },
      { name: 'xl/worksheets/other.xml', data: sheetPart('<row r="1"><c r="A1" t="inlineStr"><is><t>wrong sheet</t></is></c></row>') },
    ]);
    assert.deepEqual(x.readXlsx(buf), [{ line: 1, cells: ['student_id', 'name'] }, { line: 3, cells: ['64000001', 'สมหญิง ดี', '', 'true', '2'] }]);
  });

  await check('imports: broken, macro, outside-link and oversized xlsx files are refused before or while reading', async () => {
    const reason = (buf) => {
      const c = x.checkXlsx(buf);
      if (!c.ok) return c.reason;
      try {
        x.readXlsx(buf, { maxRows: 10 });
        return 'ok';
      } catch (err) {
        return err.reason || err.message;
      }
    };
    const good = x.writeXlsx([{ name: 'D', rows: [['a'], ['b']] }]);
    assert.equal(reason(good), 'ok');
    assert.equal(reason(good.subarray(0, good.length - 30)), 'not_zip');
    assert.equal(reason(Buffer.concat([good, Buffer.from('tail')])), 'data_after_end');
    const bomb = craftedXlsx(x.zipFiles, sheetPart('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>'.padEnd(30 * 1024 * 1024, ' ')));
    assert.ok(bomb.length < 1024 * 1024, `the bomb is small (${bomb.length})`);
    assert.equal(reason(bomb), 'too_complex', 'zip bomb (unpacks to 30 MB)');
    const liar = lyingSize(bomb, 'xl/worksheets/sheet1.xml', 4000);
    assert.equal(x.checkXlsx(liar).ok, true, 'the declared size looks small');
    assert.equal(reason(liar), 'too_complex', 'unpacking stops at the declared size');
    const rows = Array.from({ length: 11 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>r${i}</t></is></c></row>`).join('');
    assert.equal(reason(craftedXlsx(x.zipFiles, sheetPart(rows))), 'too_many_rows');
    assert.equal(reason(craftedXlsx(x.zipFiles, sheetPart('<row r="1"><c r="BZ1" t="inlineStr"><is><t>far</t></is></c></row>'))), 'too_many_columns');
    assert.equal(reason(craftedXlsx(x.zipFiles, sheetPart('<!DOCTYPE x [<!ENTITY a "b">]><row/>'))), 'active_content');
    assert.equal(reason(craftedXlsx(x.zipFiles, sheetPart('<row r="1"><c r="A1"><v>1</v></row>'), { extra: [{ name: 'xl/vbaProject.bin', data: 'macro' }] })), 'active_content');
    for (const target of ['file:///etc/passwd', '../../outside.xml', '//server/share/sheet.xml', 'xl\\worksheets\\sheet1.xml']) {
      assert.notEqual(reason(craftedXlsx(x.zipFiles, sheetPart('<row r="1"><c r="A1"><v>1</v></c></row>'), { target })), 'ok', target);
    }
  });

  await check('imports: cell values are read the same way for every type (required, numbers, dates, choices, true/false)', async () => {
    const col = (type, extra = {}) => ({ key: 'k', type, name: { en: 'K' }, ...extra });
    assert.deepEqual(imports.readCell(col('text', { required: true }), ''), { code: 'required' });
    assert.deepEqual(imports.readCell(col('text', { max: 3 }), 'abcd'), { code: 'too_long' });
    assert.deepEqual(imports.readCell(col('email'), 'A@Example.org'), { value: 'a@example.org' });
    assert.deepEqual(imports.readCell(col('email'), 'not-mail'), { code: 'bad_email' });
    assert.deepEqual(imports.readCell(col('int'), '42'), { value: 42 });
    assert.deepEqual(imports.readCell(col('int'), '4.2'), { code: 'bad_number' });
    assert.deepEqual(imports.readCell(col('number'), '1,234.5'), { value: 1234.5 });
    assert.deepEqual(imports.readCell(col('date'), '2026-02-30'), { code: 'bad_date' });
    assert.deepEqual(imports.readCell(col('date'), '2026-11-21'), { value: '2026-11-21' });
    assert.deepEqual(imports.readCell(col('date'), '46347'), { value: '2026-11-21' }, 'an Excel date number');
    assert.deepEqual(imports.readCell(col('enum', { enum: ['student', 'teacher'] }), 'Teacher'), { value: 'teacher' });
    assert.deepEqual(imports.readCell(col('enum', { enum: ['student'] }), 'boss'), { code: 'not_allowed' });
    assert.deepEqual(imports.readCell(col('bool'), 'ใช่'), { value: true });
    assert.deepEqual(imports.readCell(col('bool'), 'FALSE'), { value: false });
    assert.deepEqual(imports.readCell(col('bool'), 'maybe'), { code: 'bad_yes_no' });
    assert.deepEqual(imports.readCell(col('bool'), ''), { value: null });
  });

  await check('imports: a type whose system is off is not listed and its routes answer 404', async () => {
    const { register } = require(path.join(root, 'server', 'api', 'imports.js'));
    const routes = {};
    const access = { can: () => true, require() {}, tree: () => ({ list: [] }), loaded: () => false };
    const ctx = { db: {}, settings: { privateDir: os.tmpdir(), audit() {} }, access, auth: {}, features: { on: (k) => k !== 'accounts' } };
    register((method, url, handler, opts) => { routes[`${method} ${url}`] = { handler, opts }; }, ctx);
    for (const r of Object.values(routes)) assert.equal(r.opts.feature, 'imports');
    assert.equal(routes['POST /api/imports/:type/preview'].opts.upload, 'import');
    const list = await routes['GET /api/imports/types'].handler({ user: { id: 'u' }, query: new URLSearchParams() });
    assert.deepEqual(list.types.map((t) => t.key), ['org-units']);
    for (const key of ['GET /api/imports/:type/template', 'GET /api/imports/:type/export', 'POST /api/imports/:type/commit', 'POST /api/imports/:type/preview']) {
      await assert.rejects(routes[key].handler({ user: { id: 'u' }, params: { type: 'accounts' }, query: new URLSearchParams(), body: key.endsWith('preview') ? Buffer.from('a,b') : {} }), (e) => e.status === 404 && e.code === 'not_found', key);
    }
    const registryFile = path.join(root, 'server', 'lib', 'features.js');
    if (fs.existsSync(registryFile)) {
      const { FEATURES } = require(registryFile);
      const known = new Set((FEATURES || []).map((f) => f.key));
      assert.ok(known.has('imports'), 'the imports system is in the registry');
      for (const type of imports.listTypes()) assert.ok(known.has(type.feature), `${type.key}: ${type.feature} is a known system`);
    }
  });
}

async function importChecks({ check, root }) {
  await unitChecks({ check, root });
  const { previewNotice } = await loadPanel(root);
  const xlsx = require(path.join(root, 'server', 'lib', 'imports', 'xlsx.js'));
  const smtp = await fakeSmtp();
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-imports-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base,
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  let cookie = '';
  async function call(method, url, { body, raw = false, file = null, name = 'list.csv', headers = {} } = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(file ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name) } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: file || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) cookie = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = raw ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
  const signIn = async (identifier, password) => {
    cookie = '';
    const r = await call('POST', '/api/auth/login', { body: { identifier, password } });
    assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.data)}`);
  };
  const asAdmin = () => signIn('admin', ADMIN_PW);
  const preview = (type, file, name = 'list.csv') => call('POST', `/api/imports/${type}/preview`, { file, name });
  const commit = (type, token, extra = {}) => call('POST', `/api/imports/${type}/commit`, { body: { token, ...extra } });
  const account = async (studentId) => {
    await asAdmin();
    return (await call('GET', `/api/admin/users?q=${encodeURIComponent(studentId)}`)).data.users.find((u) => u.studentId === studentId);
  };
  const units = async () => {
    await asAdmin();
    return (await call('GET', '/api/admin/org-units')).data.units;
  };
  const audit = async () => {
    await asAdmin();
    return (await call('GET', '/api/admin/audit')).data.entries;
  };
  async function person(id, role = 'student', faculty = ENG) {
    await asAdmin();
    const made = await call('POST', '/api/admin/users', { body: { studentId: id, email: `${id}@example.org`, name: `Import ${id}`, faculty, role, password: ADMIN_PW } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await signIn(id, made.data.temporaryPassword);
    assert.equal((await call('POST', '/api/me/password', { body: { current: made.data.temporaryPassword, next: pw(id) } })).status, 200);
    return made.data.user;
  }

  try {
    await waitForServer(server, port, () => log);

    const ctx = {};
    await check('imports: set up an account manager (accounts only, no admin rights to give, no organisation)', async () => {
      await asAdmin();
      const role = await call('POST', '/api/admin/roles', { body: { id: 'import_manager', name: { en: 'Account manager' }, permissions: ['requests.own', 'admin.users'], password: ADMIN_PW } });
      assert.equal(role.status, 201, JSON.stringify(role.data));
      const org = (await call('GET', '/api/admin/org-units')).data;
      ctx.root = org.rootId;
      ctx.eng = org.units.find((u) => u.kind === 'faculty' && u.name.th === ENG);
      ctx.campus = org.units.find((u) => u.kind === 'campus');
      const mgr = await person('imp-manager');
      await asAdmin();
      const set = await call('POST', `/api/admin/users/${mgr.id}/roles`, { body: { orgUnitId: ctx.root, roles: [{ roleId: 'import_manager', scopeUnitId: ctx.root }], password: ADMIN_PW } });
      assert.equal(set.status, 200, JSON.stringify(set.data));
      await person('imp-student');
    });
    const asManager = () => signIn('imp-manager', pw('imp-manager'));

    await check('imports: each person sees only the types they may use; others get 403 on every route', async () => {
      await asAdmin();
      const all = (await call('GET', '/api/imports/types?lang=th')).data.types;
      assert.deepEqual(all.map((t) => t.key).sort(), ['accounts', 'org-units']);
      const acc = all.find((t) => t.key === 'accounts');
      assert.deepEqual(acc.columns.map((c) => c.key), ACCOUNT_HEAD);
      assert.equal(acc.columns.find((c) => c.key === 'name').example, 'สมชาย ใจดี');
      await asManager();
      assert.deepEqual((await call('GET', '/api/imports/types')).data.types.map((t) => t.key), ['accounts']);
      assert.equal((await call('GET', '/api/imports/org-units/template')).status, 403);
      await signIn('imp-student', pw('imp-student'));
      assert.deepEqual((await call('GET', '/api/imports/types')).data.types, []);
      for (const type of ['accounts', 'org-units']) {
        assert.equal((await call('GET', `/api/imports/${type}/template?format=xlsx`)).status, 403);
        assert.equal((await call('GET', `/api/imports/${type}/export`)).status, 403);
        assert.equal((await preview(type, csvOf([ACCOUNT_HEAD]))).status, 403);
        assert.equal((await commit(type, 'x'.repeat(43))).status, 403);
      }
      assert.equal((await call('GET', '/api/imports/nothing/template')).status, 404);
      cookie = '';
      assert.equal((await call('GET', '/api/imports/types')).status, 401);
    });

    await check('imports: every template (csv and xlsx, Thai and English) imports back with its example row valid', async () => {
      await asAdmin();
      for (const type of ['accounts', 'org-units']) {
        for (const format of ['csv', 'xlsx']) {
          for (const lang of ['th', 'en']) {
            const file = await call('GET', `/api/imports/${type}/template?format=${format}&lang=${lang}`, { raw: true });
            assert.equal(file.status, 200);
            assert.match(file.headers.get('content-disposition'), new RegExp(`attachment; filename="${type}-template-\\d{4}-\\d{2}-\\d{2}\\.${format}"`));
            assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
            const r = await preview(type, file.data, `t.${format}`);
            assert.equal(r.status, 200, `${type} ${format} ${lang}: ${JSON.stringify(r.data)}`);
            assert.deepEqual(r.data.errors, [], `${type} ${format} ${lang}`);
            assert.equal(r.data.total, 1);
            assert.equal(r.data.valid, 1);
            assert.ok(r.data.token);
            if (format === 'xlsx') {
              const guide = xlsx.readXlsx(file.data);
              assert.equal(guide.length, 2, 'the data sheet: header and example');
              const text = file.data.toString('latin1');
              assert.ok(text.includes('xl/worksheets/sheet2.xml'), 'a Guide sheet');
            }
          }
        }
      }
    });

    await check('imports: wrong rows name their line (as the file shows it) and column, with every reason', async () => {
      await asAdmin();
      const file = plainCsv([
        ACCOUNT_HEAD.join(','),
        'imp-a1,imp.a1@example.org,"Name with\nline break",,student,,',
        'imp-a2,not-an-email,Two,,student,,',
        '',
        'imp-a3,imp.a3@example.org,,,student,,',
        'imp-a4,imp.a4@example.org,Four,,boss,,maybe',
        'imp-a5,imp.a5@example.org,Five,,staff,,',
        'imp-a1,imp.a6@example.org,Six,,student,,',
        'admin,imp.a7@example.org,Seven,,student,,',
        'bad id!,imp.a8@example.org,Eight,,student,,',
        'imp-a9,imp.a9@example.org,Nine,,teacher,,',
      ].join('\n'));
      const r = await preview('accounts', file);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const at = (line) => r.data.errors.filter((e) => e.line === line).map((e) => `${e.column}:${e.code}`).sort();
      assert.deepEqual(at(2), []);
      assert.deepEqual(at(4), ['email:bad_email']);
      assert.deepEqual(at(6), ['name:required']);
      assert.deepEqual(at(7), ['invite:bad_yes_no', 'role:not_allowed']);
      assert.deepEqual(at(8), ['staff_faculties:required']);
      assert.deepEqual(at(9), ['student_id:duplicate_in_file']);
      assert.deepEqual(at(10), ['student_id:student_id_taken']);
      assert.deepEqual(at(11), ['student_id:invalid']);
      assert.deepEqual(at(12), ['faculty:required']);
      assert.equal(r.data.total, 9);
      assert.equal(r.data.valid, 1);
      assert.equal(r.data.invalid, 8);
      assert.equal(r.data.sample[0].cells.name, 'Name with line break');
      assert.deepEqual(r.data.sample.map((s) => s.status), ['ok', ...Array(8).fill('error')]);

      const head = await preview('accounts', csvOf([['รหัสบัญชี', 'Email', 'ชื่อ-นามสกุล', 'notes', 'email'], ['imp-h1', 'h1@example.org', 'H', 'x', 'y']]));
      assert.equal(head.status, 200);
      assert.equal(head.data.token, null, 'no token for a file whose header is wrong');
      assert.deepEqual(head.data.errors.map((e) => `${e.line}:${e.column}:${e.code}`).sort(), ['1:email:duplicate_column', '1:notes:unknown_column', '1:role:missing_column']);
      assert.equal(head.data.headerErrors, true, 'the answer says the first row is wrong');
      assert.deepEqual([head.data.total, head.data.valid, head.data.ready, head.data.invalid, head.data.unchanged], [0, 0, 0, 0, 0]);
      assert.equal(previewNotice(head.data).key, 'imports.fixHeader', 'the panel asks to fix the first row, not "no row can be saved"');
      const missing = await preview('accounts', csvOf([['student_id', 'email', 'name'], ['imp-h2', 'h2@example.org', 'H']]));
      assert.equal(missing.data.headerErrors, true);
      assert.equal(previewNotice(missing.data).key, 'imports.fixHeader', 'a missing column is a first-row problem too');
      const thai = await preview('accounts', csvOf([['รหัสบัญชี', 'Email', 'ชื่อ-นามสกุล', 'บทบาท'], ['imp-h1', 'h1@example.org', 'H', 'student']]));
      assert.deepEqual(thai.data.errors, [], 'Thai and English column names are accepted');
      assert.equal(thai.data.valid, 1);
      assert.equal(thai.data.ready, 1);
      assert.equal(thai.data.headerErrors, false);
      assert.equal(previewNotice(thai.data), null);
      assert.equal(previewNotice(r.data), null, 'a file with one good row can be saved');

      for (const [bytes, code] of [[plainCsv('student_id,email\n"open quote,x\n'), 'unclosed_quote'], [Buffer.from('no commas here at all'), 'file_type_not_allowed'], [Buffer.from('%PDF-1.4 fake'), 'file_type_not_allowed']]) {
        const bad = await preview('accounts', bytes);
        assert.equal(bad.data.error, code);
      }
    });

    await check('imports: a file with wrong rows is saved only when asked to skip them; the token is then used up', async () => {
      await asAdmin();
      const file = csvOf([ACCOUNT_HEAD, ['imp-s1', 'imp.s1@example.org', 'Skip One', ENG, 'student', '', ''], ['imp-s2', 'bad', 'Skip Two', '', 'student', '', ''], ['imp-s3', 'imp.s3@example.org', 'Skip Three', '', 'teacher', '', 'false']]);
      const r = await preview('accounts', file);
      assert.equal(r.data.valid, 1);
      assert.deepEqual(r.data.summary, { create: 1, invite: 0 });
      const refused = await commit('accounts', r.data.token, { password: ADMIN_PW });
      assert.equal(refused.status, 409);
      assert.equal(refused.data.error, 'import_has_errors');
      assert.equal(await account('imp-s1'), undefined, 'nothing was saved');
      const proofless = await commit('accounts', r.data.token, { skipInvalid: true });
      assert.equal(proofless.data.error, 'proof_needed', 'creating accounts asks for the password again');
      assert.equal((await commit('accounts', r.data.token, { skipInvalid: true, password: 'wrong-password-1' })).data.error, 'wrong_password');
      const done = await commit('accounts', r.data.token, { skipInvalid: true, password: ADMIN_PW });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal(done.data.created, 1);
      assert.equal(done.data.skipped, 2);
      assert.equal(done.data.passwords.length, 1);
      const again = await commit('accounts', r.data.token, { skipInvalid: true, password: ADMIN_PW });
      assert.equal(again.status, 404);
      assert.equal(again.data.error, 'import_not_found');
      const made = await account('imp-s1');
      assert.equal(made.mustChangePassword, true);
      assert.equal(made.orgUnitId, ctx.eng.id, 'placed in its faculty');
      await signIn('imp-s1', done.data.passwords[0].temporaryPassword);
      const entries = await audit();
      assert.ok(entries.some((e) => e.action === 'import_committed' && /^accounts: created 1, updated 0, unchanged 0, skipped 2$/.test(e.name)), 'history');
      assert.ok(entries.some((e) => e.action === 'user_created' && e.name === 'imp-s1 (student)'));
    });

    await check('imports: a token works only for the person who uploaded it, and only for an hour', async () => {
      await asManager();
      const file = csvOf([ACCOUNT_HEAD, ['imp-t1', 'imp.t1@example.org', 'Token One', '', 'student', '', '']]);
      const mine = (await preview('accounts', file)).data.token;
      await asAdmin();
      assert.equal((await commit('accounts', mine, { password: ADMIN_PW })).status, 404, 'another person');
      assert.equal((await commit('org-units', mine, { password: ADMIN_PW })).status, 404, 'another type');
      assert.equal((await commit('accounts', 'not a token')).status, 404);
      await asManager();
      const dir = path.join(privateDir, 'imports');
      const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
      for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), old, old);
      const late = await commit('accounts', mine, { password: pw('imp-manager') });
      assert.equal(late.status, 410);
      assert.equal(late.data.error, 'import_expired');
      assert.equal((await commit('accounts', mine, { password: pw('imp-manager') })).status, 404, 'removed once expired');
      const files = fs.readdirSync(dir);
      assert.ok(files.every((f) => !fs.readFileSync(path.join(dir, f)).includes('imp.t1@example.org')), 'stored sealed, not as plain text');
    });

    await check('imports: accounts follow the one-at-a-time rules (admin rights, unknown faculties, staff faculties, similar names)', async () => {
      await asManager();
      const unitsBefore = (await units()).length;
      await asManager();
      const file = csvOf([ACCOUNT_HEAD,
        ['imp-r1', 'imp.r1@example.org', 'Rule Admin', '', 'admin', '', ''],
        ['imp-r2', 'imp.r2@example.org', 'Rule Faculty', 'คณะที่ยังไม่มี', 'student', '', ''],
        ['imp-r3', 'imp.r3@example.org', 'Rule Staff', ENG, 'staff', ENG, ''],
        ['imp-r4', 'imp.r4@example.org', 'อ. ดร. ทดสอบ นำเข้าไฟล์', ENG, 'teacher', '', ''],
      ]);
      const r = await preview('accounts', file);
      const at = (line) => r.data.errors.filter((e) => e.line === line).map((e) => `${e.column}:${e.code}`);
      assert.deepEqual(at(2), ['role:admin_roles_only'], 'an admin account needs the right to grant admin rights');
      assert.deepEqual(at(3), []);
      assert.deepEqual(at(4).filter((e) => e !== 'role:cannot_grant_unheld'), [], 'a teacher enters grades, which the account manager does not hold, so the row may only be refused for that');
      const teacher = (await (async () => { await asAdmin(); return call('GET', '/api/admin/users?role=teacher'); })()).data.users[0];
      await asManager();
      const same = await preview('accounts', csvOf([ACCOUNT_HEAD, ['imp-r5', 'imp.r5@example.org', teacher.name, ENG, 'teacher', '', '']]));
      assert.deepEqual(same.data.errors.map((e) => `${e.column}:${e.code}`), ['name:similar_name', 'role:cannot_grant_unheld'], 'same rule as the form, and a teacher enters grades');
      const again = await preview('accounts', file);
      const done = await commit('accounts', again.data.token, { skipInvalid: true, password: pw('imp-manager') });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal(done.data.created, 2, 'the teacher row is refused when saved');
      assert.equal((await units()).length, unitsBefore, 'someone without admin.org adds no units');
      const r2 = await account('imp-r2');
      assert.equal(r2.orgUnitId, ctx.root, 'unknown faculty: placed at the university, as the form does');
      const r3 = await account('imp-r3');
      assert.deepEqual(r3.roles, [{ roleId: 'staff', scopeUnitId: ctx.eng.id }]);
      assert.deepEqual(r3.staffFaculties, [ENG]);

      await asAdmin();
      const byAdmin = await preview('accounts', csvOf([ACCOUNT_HEAD, ['imp-r6', 'imp.r6@example.org', 'Rule Admin Two', 'คณะใหม่จากไฟล์', 'admin', '', ''], ['imp-r7', 'imp.r7@example.org', 'Rule All', '', 'staff', '*', '']]));
      assert.deepEqual(byAdmin.data.errors, []);
      const made = await commit('accounts', byAdmin.data.token, { password: ADMIN_PW });
      assert.equal(made.data.created, 2);
      const added = (await units()).find((u) => u.name.th === 'คณะใหม่จากไฟล์');
      assert.ok(added && added.kind === 'faculty', 'someone with admin.org adds the faculty, as the form does');
      assert.deepEqual((await account('imp-r6')).roles, [{ roleId: 'admin', scopeUnitId: ctx.root }]);
      assert.equal((await account('imp-r7')).staffFaculties, null, '* = all faculties');
    });

    await check('imports: invitations are sent when email is set up, and refused per row otherwise', async () => {
      await asAdmin();
      const before = smtp.mails.length;
      const r = await preview('accounts', csvOf([ACCOUNT_HEAD, ['imp-i1', 'imp.i1@example.org', 'Invite One', '', 'student', '', 'true']]));
      assert.deepEqual(r.data.summary, { create: 1, invite: 1 });
      const done = await commit('accounts', r.data.token, { password: ADMIN_PW });
      assert.equal(done.data.invited, 1);
      assert.deepEqual(done.data.passwords, [], 'no temporary password for an invited account');
      for (let i = 0; i < 50 && smtp.mails.length <= before; i++) await sleep(100);
      assert.equal(smtp.mails[before].to, 'imp.i1@example.org');
      const invited = await account('imp-i1');
      assert.equal(invited.hasPassword, false);
      assert.ok(invited.invitedAt);
    });

    await check('imports: export marks values that start like a formula, and stays readable', async () => {
      await asAdmin();
      const made = await call('POST', '/api/admin/users', { body: { studentId: 'imp-f1', email: 'imp.f1@example.org', name: '=HYPERLINK("http://x","y")', role: 'student' } });
      assert.equal(made.status, 201);
      const csv = await call('GET', '/api/imports/accounts/export?format=csv&q=imp-f1');
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get('content-disposition'), /attachment; filename="accounts-\d{4}-\d{2}-\d{2}\.csv"/);
      assert.ok(csv.data.includes('"\'=HYPERLINK(""http://x"",""y"")"'), csv.data);
      const book = await call('GET', '/api/imports/accounts/export?format=xlsx&q=imp-f1', { raw: true });
      const rows = xlsx.readXlsx(book.data);
      assert.equal(rows[1].cells[2], '=HYPERLINK("http://x","y")', 'the value itself is kept');
      const sheet = zlib.inflateRawSync(book.data.subarray(book.data.indexOf('xl/worksheets/sheet1.xml') + 24)).toString('utf8');
      assert.match(sheet, /<c r="C2" t="inlineStr" s="1">/, 'marked as text');
      assert.doesNotMatch(sheet, /<f[ >]/);
      const back = await preview('accounts', Buffer.from(csv.data, 'utf8'));
      assert.equal(back.data.unchanged, 1, 'the apostrophe added on export is taken off on import');
    });

    await check('imports: a file of rows already the same plus wrong rows says nothing changed except the rows to fix', async () => {
      await asAdmin();
      const csv = await call('GET', '/api/imports/accounts/export?format=csv&q=imp-student');
      assert.equal(csv.status, 200);
      const mixed = await preview('accounts', Buffer.from(`${csv.data.replace(/\s+$/, '')}\r\nimp-u2,not-an-email,Unchanged Two,,student,,\r\n`, 'utf8'));
      assert.equal(mixed.status, 200, JSON.stringify(mixed.data));
      assert.equal(mixed.data.token, null);
      assert.equal(mixed.data.headerErrors, false, 'the first row is fine');
      assert.deepEqual([mixed.data.total, mixed.data.valid, mixed.data.ready, mixed.data.unchanged, mixed.data.invalid], [2, 1, 0, 1, 1]);
      assert.deepEqual(mixed.data.errors.map((e) => `${e.line}:${e.column}:${e.code}`), ['3:email:bad_email']);
      assert.equal(previewNotice(mixed.data).key, 'imports.onlyUnchangedAndErrors', 'not "fix the first row"');
      const allBad = await preview('accounts', csvOf([ACCOUNT_HEAD, ['imp-u3', 'bad', 'U3', '', 'student', '', ''], ['imp-u4', 'imp.u4@example.org', '', '', 'student', '', '']]));
      assert.equal(allBad.data.headerErrors, false);
      assert.deepEqual([allBad.data.valid, allBad.data.ready, allBad.data.unchanged, allBad.data.invalid], [0, 0, 0, 2]);
      assert.equal(previewNotice(allBad.data).key, 'imports.nothingValid');
      const same = await preview('accounts', Buffer.from(csv.data, 'utf8'));
      assert.equal(previewNotice(same.data).key, 'imports.nothingNew');
      const empty = await preview('accounts', csvOf([ACCOUNT_HEAD]));
      assert.equal(previewNotice(empty.data).key, 'imports.noRows');
    });

    await check('imports: a file exported then imported again changes nothing (accounts and units, csv and xlsx)', async () => {
      for (const type of ['accounts', 'org-units']) {
        for (const format of ['csv', 'xlsx']) {
          await asAdmin();
          const file = await call('GET', `/api/imports/${type}/export?format=${format}`, { raw: true });
          assert.equal(file.status, 200);
          const before = type === 'accounts' ? (await call('GET', '/api/admin/users')).data.users : await units();
          await asAdmin();
          const r = await preview(type, file.data, `e.${format}`);
          assert.equal(r.status, 200, JSON.stringify(r.data));
          assert.deepEqual(r.data.errors, [], `${type} ${format}`);
          assert.ok(r.data.total > 3);
          assert.equal(r.data.unchanged, r.data.total, `${type} ${format}: every row is the same`);
          assert.equal(r.data.token, null, 'nothing to save');
          const after = type === 'accounts' ? (await call('GET', '/api/admin/users')).data.users : await units();
          assert.deepEqual(after, before);
        }
      }
      const entries = await audit();
      assert.ok(entries.some((e) => e.action === 'import_exported'));
    });

    await check('imports: organisation units: a whole branch in one file (any order), changes ask for the password, rules as the form', async () => {
      await asAdmin();
      const head = ['code', 'kind', 'parent_code', 'name_en', 'name_th', 'subtype', 'site_code', 'active'];
      const file = csvOf([head,
        ['imp-prog', 'program', 'imp-dept', 'Program X', 'หลักสูตรเอกซ์', '', '', ''],
        ['imp-dept', 'department', 'imp-fac', 'Department X', 'สาขาเอกซ์', '', '', 'true'],
        ['imp-fac', 'faculty', ctx.campus.code, 'Faculty X', 'คณะเอกซ์', 'institute', '', ''],
        ['imp-bad', 'department', 'no-such-unit', 'Bad', '', '', '', ''],
        ['imp-two', 'university', '', 'Second University', '', '', '', ''],
        [ctx.eng.code, 'campus', ctx.campus.code, 'x', '', '', '', ''],
        ['BAD CODE', 'faculty', ctx.campus.code, 'x', '', '', '', ''],
        ['imp-dept', 'department', 'imp-fac', 'Twice', '', '', '', ''],
        ['imp-site', 'faculty', ctx.campus.code, 'Site X', '', '', 'no-such-site', ''],
      ]);
      const r = await preview('org-units', file);
      const at = (line) => r.data.errors.filter((e) => e.line === line).map((e) => `${e.column}:${e.code}`);
      assert.deepEqual([2, 3, 4].map(at), [[], [], []]);
      assert.deepEqual(at(5), ['parent_code:unknown_parent']);
      assert.deepEqual(at(6), ['kind:one_university']);
      assert.deepEqual(at(7), ['kind:kind_fixed']);
      assert.deepEqual(at(8), ['code:bad_code']);
      assert.deepEqual(at(9), ['code:duplicate_in_file']);
      assert.deepEqual(at(10), ['site_code:unknown_site']);
      assert.deepEqual(r.data.summary, { create: 3, update: 0 });
      assert.equal((await commit('org-units', r.data.token, { skipInvalid: true })).data.error, 'proof_needed', 'a file that changes many rows needs the password');
      const done = await commit('org-units', r.data.token, { skipInvalid: true, password: ADMIN_PW });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal(done.data.created, 3);
      const list = await units();
      const fac = list.find((u) => u.code === 'imp-fac');
      const dept = list.find((u) => u.code === 'imp-dept');
      assert.equal(fac.subtype, 'institute');
      assert.equal(dept.parentId, fac.id);
      assert.equal(list.find((u) => u.code === 'imp-prog').parentId, dept.id);

      await asAdmin();
      const change = await preview('org-units', csvOf([head, ['imp-fac', 'faculty', ctx.campus.code, 'Faculty X renamed', 'คณะเอกซ์', 'institute', '', 'false']]));
      assert.deepEqual(change.data.summary, { create: 0, update: 1 });
      assert.equal((await commit('org-units', change.data.token)).data.error, 'proof_needed');
      const saved = await commit('org-units', change.data.token, { password: ADMIN_PW });
      assert.equal(saved.data.updated, 1);
      const now = (await units()).find((u) => u.code === 'imp-fac');
      assert.equal(now.name.en, 'Faculty X renamed');
      assert.equal(now.active, false);
      await asAdmin();
      const rootCode = (await units()).find((u) => u.id === ctx.root).code;
      await asAdmin();
      const off = await preview('org-units', csvOf([head, [rootCode, 'university', '', 'U', '', '', '', 'false']]));
      assert.deepEqual(off.data.errors.map((e) => `${e.column}:${e.code}`), ['active:root_stays_on']);
      await asManager();
      assert.equal((await preview('org-units', file)).status, 403);
    });

    await check('imports: oversized, bombed and too-long files are refused with a reason', async () => {
      await asAdmin();
      const bomb = craftedXlsx(xlsx.zipFiles, sheetPart('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>'.padEnd(30 * 1024 * 1024, ' ')));
      const r1 = await preview('accounts', bomb, 'bomb.xlsx');
      assert.equal(r1.status, 422);
      assert.equal(r1.data.error, 'file_unsafe');
      const liar = await preview('accounts', lyingSize(bomb, 'xl/worksheets/sheet1.xml', 4000), 'liar.xlsx');
      assert.equal(liar.status, 422);
      assert.equal(liar.data.error, 'file_unsafe');
      const many = xlsx.writeXlsx([{ name: 'D', rows: [ACCOUNT_HEAD, ...Array.from({ length: 5001 }, (_, i) => [`imp-m${i}`, `m${i}@example.org`, `M ${i}`, '', 'student', '', ''])] }]);
      const r2 = await preview('accounts', many, 'many.xlsx');
      assert.equal(r2.status, 422);
      assert.equal(r2.data.error, 'too_many_rows');
      const manyCsv = csvOf([ACCOUNT_HEAD, ...Array.from({ length: 5001 }, (_, i) => [`imp-m${i}`, `m${i}@example.org`, `M ${i}`, '', 'student', '', ''])]);
      assert.equal((await preview('accounts', manyCsv)).data.error, 'too_many_rows');
      const broken = await preview('accounts', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 1)]), 'broken.xlsx');
      assert.equal(broken.status, 422);
      assert.equal(broken.data.error, 'file_broken');
      const big = await preview('accounts', Buffer.alloc(5 * 1024 * 1024 + 1, 0x41));
      assert.equal(big.status, 413);
      assert.equal((await preview('accounts', csvOf([ACCOUNT_HEAD]))).data.error, undefined, 'a header alone is fine');
      assert.equal((await preview('accounts', Buffer.from(' , \r\n,\r\n'))).data.error, 'import_empty');
      assert.equal((await preview('accounts', Buffer.from('a,b'), 'x.csv.js')).data.error, 'file_name_unsafe');
    });
  } finally {
    server.kill();
    smtp.server.close();
    if (/\[server\] unexpected error|\[unhandled\]/.test(log)) console.log(`[imports server]\n${log}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { importChecks };
