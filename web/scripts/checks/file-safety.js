'use strict';

/**
 * Upload and download safety: each upload accepts only its own file types, files built to carry
 * something harmful are refused, changed files are not sent, and profile pictures replace cleanly.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

async function fileSafetyChecks({ check, call, upload, signIn, uploadDir, formsDir, files }) {
  const { WEBP, PDF, DOCX, PNG, JPEG, makeWebp } = files;
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asTeacher = () => signIn('teacher-001', 'scholaryx-teacher');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  // Every stored file as its storeId (path inside the upload folder, with / separators).
  const stored = () => new Set(fs.existsSync(uploadDir)
    ? fs.readdirSync(uploadDir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.relative(uploadDir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    : []);
  const newIn = (before) => [...stored()].filter((n) => !before.has(n));

  let requestId = '';
  await check('upload rules: a new request for the checks below', async () => {
    await asStudent();
    const forms = await call('GET', '/api/items?kind=form&sort=name');
    // The demo student already has open requests for some forms; use the first one that is free.
    for (const item of forms.data.items) {
      const created = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } });
      if (created.status === 201) {
        requestId = created.data.request.id;
        break;
      }
    }
    assert.ok(requestId, 'no free form to request');
  });
  const studentUpload = (bytes, name = 'file') => upload(`/api/requests/${requestId}/files`, bytes, name);

  await check('upload names: a code extension anywhere is refused; stacked extensions are dropped', async () => {
    await asStudent();
    for (const name of ['photo.jpg.json.js', 'cv.html.pdf', 'scan.pdf.exe', 'x.svg', 'report.php.pdf', encodeURIComponent('ใบสมัคร.js.pdf')]) {
      const r = await studentUpload(PDF.ok, name);
      assert.equal(r.status, 422, name);
      assert.equal(r.data.error, 'file_name_unsafe', name);
    }
    const ok = await studentUpload(PDF.ok, 'scan.jpg.pdf');
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.file.name, 'scan.pdf', 'only the real extension is kept');
    const dotted = await studentUpload(PDF.ok, 'ใบสมัคร v1.2 final.pdf');
    assert.equal(dotted.data.file.name, 'ใบสมัคร v1-2 final.pdf');
  });

  await check('upload names: a long name ending in an emoji is cut whole, and the file still downloads', async () => {
    // 119 Thai letters then an emoji: cutting at 120 code units would leave half the emoji.
    const longName = `${'ก'.repeat(119)}😀 ฟอร์ม.pdf`;
    await asStudent();
    const sent = await studentUpload(PDF.ok, longName);
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    assert.ok(sent.data.file.name.isWellFormed(), 'no half characters in the name');
    const got = await call('GET', `/api/files/${sent.data.file.id}`, { raw: true });
    assert.equal(got.status, 200);
    assert.ok(got.headers.get('content-disposition').includes("filename*=UTF-8''"));
    // The same for a blank form staff upload: every student download used to fail.
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `แบบฟอร์มชื่อยาว ${Date.now()}`, titleEn: `Long name form ${Date.now()}` } });
    assert.equal((await upload(`/api/staff/items/${made.data.item.id}/file`, PDF.ok, longName)).status, 200);
    await asStudent();
    const blank = await call('GET', `/api/items/${made.data.item.id}/download`, { raw: true });
    assert.equal(blank.status, 200);
    await asStaff();
    assert.equal((await call('POST', `/api/staff/items/${made.data.item.id}/delete`, { body: {} })).status, 200);
  });

  await check('downloads: a name kept with half an emoji (from before names were cut whole) still downloads', async () => {
    const { downloadHeaders } = require('../../server/lib/uploads');
    const head = downloadHeaders({ mime: 'application/pdf', size: 1, name: 'scan\uD83D.pdf' });
    assert.equal(head['Content-Disposition'], "attachment; filename=\"scan_.pdf\"; filename*=UTF-8''scan%EF%BF%BD.pdf");
    assert.ok(downloadHeaders({ mime: 'application/pdf', size: 1, name: "a'b (1)*.pdf" })['Content-Disposition'].endsWith("filename*=UTF-8''a%27b%20%281%29%2A.pdf"), 'only the characters RFC 8187 allows stay as they are');
  });

  await check('upload rules: pictures are accepted only as WebP (PNG and JPEG are refused)', async () => {
    await asStudent();
    assert.equal((await studentUpload(PNG, 'photo.png')).data.error, 'file_type_not_allowed');
    assert.equal((await studentUpload(JPEG, 'photo.jpg')).data.error, 'file_type_not_allowed');
    assert.equal((await studentUpload(DOCX.ok, 'form.docx')).data.error, 'file_type_not_allowed');
  });

  await check('upload rules: WebP with location data, animation or a file glued on is refused', async () => {
    for (const [name, bytes] of [['exif', WEBP.withExif], ['animated', WEBP.animated], ['tail', WEBP.withTail]]) {
      const r = await studentUpload(bytes, `${name}.webp`);
      assert.equal(r.status, 422, name);
      assert.equal(r.data.error, 'file_unsafe', name);
    }
  });

  await check('upload rules: PDFs with scripts, programs, hidden files, locks or a glued-on file are refused', async () => {
    const before = stored();
    const cases = {
      javascript: 'file_unsafe',
      hiddenName: 'file_unsafe',
      launch: 'file_unsafe',
      attachment: 'file_unsafe',
      packed: 'file_unsafe',
      hiddenInPicture: 'file_unsafe',
      withTail: 'file_unsafe',
      nulAfterName: 'file_unsafe',
      fileAttachment: 'file_unsafe',
      stackedFilters: 'file_unsafe',
      locked: 'file_locked',
    };
    for (const [name, code] of Object.entries(cases)) {
      const r = await studentUpload(PDF[name], `${name}.pdf`);
      assert.equal(r.status, 422, `${name}: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, code, name);
    }
    assert.equal(newIn(before).length, 0, 'refused files are never stored');
  });

  await check('upload names: hidden right-to-left characters and folders are removed', async () => {
    const r = await studentUpload(PDF.ok, '../../evil‮fdp.txt');
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.file.name, 'evilfdp.pdf');
    // The same trick with a program extension is refused outright.
    assert.equal((await studentUpload(PDF.ok, '../../evil‮fdp.exe')).data.error, 'file_name_unsafe');
  });

  await check('downloads: safe headers, and a stored file changed on disk is not sent', async () => {
    const before = stored();
    const up = await studentUpload(WEBP.lossless, 'card.webp');
    assert.equal(up.status, 201);
    const [storeId] = newIn(before);
    const ok = await call('GET', `/api/files/${up.data.file.id}`, { raw: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/webp');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(ok.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(ok.headers.get('content-disposition'), /^attachment;/);
    fs.writeFileSync(path.join(uploadDir, storeId), '<html><script>alert(1)</script>');
    assert.equal((await call('GET', `/api/files/${up.data.file.id}`)).status, 404);
  });

  await check('upload rules: documents the university issues must be PDF', async () => {
    await asStaff();
    assert.equal((await upload(`/api/staff/requests/${requestId}/files`, WEBP.lossy, 'scan.webp')).data.error, 'file_type_not_allowed');
    assert.equal((await upload(`/api/staff/requests/${requestId}/files`, DOCX.ok, 'letter.docx')).data.error, 'file_type_not_allowed');
    assert.equal((await upload(`/api/staff/requests/${requestId}/files`, PDF.javascript, 'letter.pdf')).data.error, 'file_unsafe');
  });

  await check('upload rules: Word forms with macros, outside links, commands, tricks or zip bombs are refused', async () => {
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบความปลอดภัย', titleEn: 'Safety check form' } });
    const id = made.data.item.id;
    const formUpload = (bytes) => upload(`/api/staff/items/${id}/file`, bytes, 'form.docx');
    for (const name of ['macro', 'macroType', 'remoteTemplate', 'uncPath', 'dde', 'doctype', 'pathTrick', 'bomb', 'withTail',
      'mainElsewhere', 'fieldOutsideWord', 'fieldInUtf16', 'altChunk', 'oleObject']) {
      const r = await formUpload(DOCX[name]);
      assert.equal(r.status, 422, `${name}: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, 'file_unsafe', name);
    }
    assert.equal((await formUpload(WEBP.lossy)).data.error, 'file_type_not_allowed');
    assert.equal((await formUpload(DOCX.ok)).status, 200);
    assert.equal((await call('POST', `/api/staff/items/${id}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: a script packed in an object stream is found however its dictionary is dressed up; 3D scripts are refused', async () => {
    const { checkPdf } = require('../../server/lib/file-checks/pdf');
    const pdf = (objects) => Buffer.from(`%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
    const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`;
    const packed = (dict, objects) => stream(`/Type /ObjStm /N 1 /First 4 ${dict} /Filter /FlateDecode`, zlib.deflateSync(Buffer.from(objects)));
    const script = '4 0 << /S /JavaScript /JS (app.alert(1)) >>';
    const opens = '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>';
    const pages = '<< /Type /Pages /Kids [] /Count 0 >>';
    const refused = {
      madeUpKey: pdf([opens, pages, packed('/Xobj 1', script)]),
      stringObj: pdf([opens, pages, packed('/Note (obj)', script)]),
      fakeHeader: pdf([opens, pages, packed('/Note (5 0 obj)', script)]),
      escapedNames: pdf([opens, pages, stream('/Type /Obj#53tm /N 1 /First 4 /Fil#74er /Fl#61teDecode', zlib.deflateSync(Buffer.from(script)))]),
      twoFilters: pdf([opens, pages, packed('/Filter /ASCIIHexDecode', script)]),
      threeD: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, stream('/Type /3D /Subtype /U3D /OnInstantiate 4 0 R', Buffer.from('U3D'))]),
      threeDAnnot: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, '<< /Type /Annot /Subtype /3D /3DD 4 0 R /3DA << /A /PO >> >>']),
      noObject: Buffer.from('%PDF-1.7\n<< /Type /ObjStm /Length 3 >>\nstream\nabc\nendstream\ntrailer\n<< >>\n%%EOF\n', 'latin1'),
    };
    for (const [name, bytes] of Object.entries(refused)) assert.equal(checkPdf(bytes).ok, false, name);
    const normal = pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, packed('', '4 0 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')]);
    assert.deepEqual(checkPdf(normal), { ok: true }, 'a normal object stream still passes');
    for (const n of fs.readdirSync(formsDir).filter((f) => f.endsWith('.pdf'))) assert.deepEqual(checkPdf(fs.readFileSync(path.join(formsDir, n))), { ok: true }, n);
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบ PDF', titleEn: 'PDF check form' } });
    const r = await upload(`/api/staff/items/${made.data.item.id}/file`, refused.madeUpKey, 'form.pdf');
    assert.equal(r.status, 422, JSON.stringify(r.data));
    assert.equal(r.data.error, 'file_unsafe');
    assert.equal((await call('POST', `/api/staff/items/${made.data.item.id}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: Word files and clips built to make the checks crawl are answered in well under a second', async () => {
    const { checkDocx } = require('../../server/lib/file-checks/docx');
    const { checkWebm } = require('../../server/lib/file-checks/webm');
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
    const docx = (body, extra = []) => files.zip([
      { name: '[Content_Types].xml', data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${main}"/></Types>` },
      { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
      { name: 'word/document.xml', data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>` },
      ...extra,
    ]);
    const quick = (name, fn) => {
      const start = process.hrtime.bigint();
      const result = fn();
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.ok(ms < 300, `${name} took ${ms.toFixed(0)} ms`);
      return result;
    };
    const slow = docx('<w:fldChar w:fldCharType="begin" '.repeat(5000));
    assert.equal(quick('5000 unfinished fldChar tags', () => checkDocx(slow)).ok, false);
    quick('5000 unfinished instrText tags', () => checkDocx(docx('<w:instrText '.repeat(5000))));
    quick('5000 unfinished relationships', () => checkDocx(docx('', [{ name: 'word/_rels/document.xml.rels', data: '<Relationship '.repeat(5000) }])));
    const deep = docx('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'.repeat(20000) + '<w:r><w:instrText>DDE x</w:instrText></w:r>');
    assert.equal(quick('20000 open fields', () => checkDocx(deep)).reason, 'active_content');
    const tricks = {
      entity: '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>&#68;DEAUTO c:\\\\cmd.exe</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>',
      bracketInValue: '<w:r><w:fldChar w:x="a>b" w:fldCharType="begin"/></w:r><w:r><w:instrText>DDE x</w:instrText></w:r>',
      singleQuotes: "<w:fldSimple w:instr='INCLUDETEXT \"http://x\"'/>",
    };
    for (const [name, body] of Object.entries(tricks)) assert.equal(checkDocx(docx(body)).reason, 'active_content', name);
    assert.deepEqual(checkDocx(docx('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>')), { ok: true });

    const el = (id, data) => {
      const size = Buffer.alloc(8);
      size[0] = 1;
      size.writeUIntBE(data.length, 2, 6);
      return Buffer.concat([Buffer.from(id.toString(16).padStart(id > 0xffffff ? 8 : 4, '0'), 'hex'), size, data]);
    };
    const padded = el(0x1a45dfa3, el(0x4282, Buffer.concat([Buffer.alloc(200000), Buffer.from('x')])));
    assert.equal(quick('a DocType of 200 000 NULs', () => checkWebm(padded)).reason, 'not_webm');

    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบเวลา', titleEn: 'Timing check form' } });
    const start = Date.now();
    assert.equal((await upload(`/api/staff/items/${made.data.item.id}/file`, slow, 'form.docx')).data.error, 'file_broken');
    assert.ok(Date.now() - start < 1000, 'the server answers at once');
    assert.equal((await call('POST', `/api/staff/items/${made.data.item.id}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: PDF names ended by NUL or a form feed, or holding #00 or odd bytes, are still found; attachments in every form are refused', async () => {
    const { checkPdf } = require('../../server/lib/file-checks/pdf');
    const pdf = (objects) => Buffer.from(`%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
    const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`;
    const pages = '<< /Type /Pages /Kids [] /Count 0 >>';
    const opens = (action) => pdf([`<< /Type /Catalog /Pages 2 0 R /OpenAction << ${action} >> >>`, pages]);
    const refused = {
      nul: opens('/S /JavaScript\0/JS\0(app.alert(1))'),
      formFeed: opens('/S /JavaScript\f/JS\f(app.alert(1))'),
      escapedNul: opens('/S /JavaScript#00 /JS#00 (app.alert(1))'),
      highByte: opens('/S /JavaScript\x80 /JS\x80 (app.alert(1))'),
      loneHash: opens('/S /JavaScript# /JS# (app.alert(1))'),
      launchNul: opens('/S /Launch\0/F (cmd.exe)'),
      packedTypeNul: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, stream('/Type /ObjStm\0 /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('4 0 << /S /JavaScript /JS (x) >>')))]),
      packedTypeEscaped: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, stream('/Type /ObjStm#00 /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('4 0 << /S /JavaScript /JS (x) >>')))]),
      filterByReference: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, stream('/Type /ObjStm /N 1 /First 4 /Filter 4 0 R', zlib.deflateSync(Buffer.from('4 0 << /S /JavaScript /JS (x) >>'))), '/FlateDecode']),
      fileAttachment: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, '<< /Type /Annot /Subtype /FileAttachment /FS 4 0 R >>', '<< /Type /Filespec /F (a.exe) >>']),
      filespecWithEF: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, '<< /Type /Filespec /F (a.exe) /EF << /F 4 0 R >> >>', stream('', Buffer.from('MZ'))]),
      relatedFiles: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, '<< /Type /Filespec /F (a.exe) /R#46 4 0 R >>']),
      attachmentPacked: pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('4 0 << /Type /Filespec /EF << /F 5 0 R >> >>')))]),
    };
    for (const [name, bytes] of Object.entries(refused)) assert.equal(checkPdf(bytes).ok, false, name);
    const fine = pdf(['<< /Type /Catalog /Pages 2 0 R >>', pages, '<< /Type /Font /Subtype /TrueType /BaseFont /Times#20New#20Roman /Name /F1\0>>']);
    assert.deepEqual(checkPdf(fine), { ok: true }, 'escaped font names and NUL spacing still pass');
  });

  await check('upload rules: PDF filters stacked or packed to eat time or memory are refused at once, and normal two-filter streams still pass', async () => {
    const { checkPdf } = require('../../server/lib/file-checks/pdf');
    const pdf = (objects) => Buffer.concat([Buffer.from('%PDF-1.7\n'), ...objects.map((o, i) => Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o, 'latin1'), Buffer.from('\nendobj\n')])), Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n')]);
    const stream = (dict, data) => `<< ${dict} /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`;
    const base = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>'];
    const packed = (filters, data) => stream(`/Type /ObjStm /N 1 /First 4 /Filter [${filters}]`, data);
    const zeros = zlib.deflateSync(zlib.deflateSync(Buffer.alloc(48 * 1024 * 1024, 'z'), { level: 9 }), { level: 9 });
    const hex = zlib.deflateSync(Buffer.alloc(24 * 1024 * 1024, '0'), { level: 9 });
    const names = zlib.deflateSync(Buffer.from('/A#41'.repeat(3 * 1024 * 1024)), { level: 9 });
    const attacks = {
      threeFilters: pdf([...base, packed('/FlateDecode /FlateDecode /ASCII85Decode', zeros)]),
      ascii85Zeros: pdf([...base, packed('/FlateDecode /ASCII85Decode', zlib.deflateSync(Buffer.alloc(8 * 1024 * 1024, 'z')))]),
      flateTwice: pdf([...base, packed('/FlateDecode /FlateDecode', zeros)]),
      hexBig: pdf([...base, packed('/FlateDecode /ASCIIHexDecode', hex)]),
      fiftyStreams: pdf([...base, ...Array.from({ length: 50 }, () => packed('/FlateDecode /ASCII85Decode', zlib.deflateSync(Buffer.alloc(1200 * 1024, 'z'))))]),
      oddNames: pdf([...base, packed('/FlateDecode', names), packed('/FlateDecode', names)]),
    };
    for (const [name, bytes] of Object.entries(attacks)) {
      const spent = {};
      assert.deepEqual(checkPdf(bytes, spent), { ok: false, reason: 'too_complex' }, name);
      const mb = spent.done / (1024 * 1024);
      assert.ok(mb <= 48, `${name} read and unpacked ${mb.toFixed(1)} MB before it was refused`);
      assert.ok(spent.oddNames >= -1, `${name} stopped at the first odd name over the limit`);
    }
    const a85 = (data) => {
      let out = '';
      for (let i = 0; i < data.length; i += 4) {
        const chunk = Buffer.alloc(4);
        data.copy(chunk, 0, i, i + 4);
        let v = chunk.readUInt32BE(0);
        const digits = [];
        for (let k = 0; k < 5; k++, v = Math.floor(v / 85)) digits.unshift(String.fromCharCode((v % 85) + 33));
        out += digits.join('').slice(0, Math.min(4, data.length - i) + 1);
      }
      return Buffer.from(`<~${out}~>`);
    };
    const font = zlib.deflateSync(Buffer.from('4 0 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
    assert.deepEqual(checkPdf(pdf([...base, packed('/ASCII85Decode /FlateDecode', a85(font))])), { ok: true }, 'ASCII85 + Flate');
    assert.deepEqual(checkPdf(pdf([...base, packed('/AHx /Fl', Buffer.from(`${font.toString('hex')}>`))])), { ok: true }, 'ASCIIHex + Flate');
    const script = zlib.deflateSync(Buffer.from('4 0 << /S /JavaScript /JS (x) >>'));
    assert.equal(checkPdf(pdf([...base, packed('/ASCII85Decode /FlateDecode', a85(script))])).reason, 'active_content', 'a script behind two filters is still found');
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบ filter', titleEn: 'Filter check form' } });
    const r = await upload(`/api/staff/items/${made.data.item.id}/file`, attacks.ascii85Zeros, 'form.pdf');
    assert.equal(r.data.error, 'file_unsafe', JSON.stringify(r.data));
    assert.equal((await call('POST', `/api/staff/items/${made.data.item.id}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: while the server checks a slow file, other people still get their pages', async () => {
    const slow = require('./file-check-threads').slowWordFile(600000);
    assert.ok(slow.length < 10 * 1024 * 1024);
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบไฟล์ช้า', titleEn: 'Slow file form' } });
    let done = false;
    const start = Date.now();
    const sent = upload(`/api/staff/items/${made.data.item.id}/file`, slow, 'form.docx').finally(() => { done = true; });
    let longest = 0;
    let answered = 0;
    while (!done) {
      const asked = Date.now();
      assert.equal((await call('GET', '/api/items?kind=form&limit=1')).status, 200);
      longest = Math.max(longest, Date.now() - asked);
      answered += 1;
      await new Promise((r) => setTimeout(r, 50));
    }
    const total = Date.now() - start;
    const r = await sent;
    assert.ok(r.status === 200 || r.data.error === 'file_unsafe', JSON.stringify(r.data));
    assert.ok(longest < total / 2, `${answered} pages answered, the slowest in ${longest} ms of ${total} ms`);
    assert.equal((await call('POST', `/api/staff/items/${made.data.item.id}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: a Word file must open the main document _rels/.rels points to; other encodings, imports and embedded objects are refused', async () => {
    const { checkDocx } = require('../../server/lib/file-checks/docx');
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const types = (overrides) => `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;
    const rels = (inner) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;
    const toMain = (target, type = `${rel}/officeDocument`) => `<Relationship Id="rId1" Type="${type}" Target="${target}"/>`;
    const document = (body = '<w:p/>') => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
    const docx = ({ ct = types(`<Override PartName="/word/document.xml" ContentType="${main}"/>`), root = rels(toMain('word/document.xml')), extra = [] } = {}) => files.zip([
      { name: '[Content_Types].xml', data: ct },
      { name: '_rels/.rels', data: root },
      { name: 'word/document.xml', data: document() },
      ...extra,
    ]);
    const inDocumentRels = (inner) => docx({ extra: [{ name: 'word/_rels/document.xml.rels', data: rels(inner) }] });
    const utf32 = Buffer.alloc(document().length * 4);
    [...document()].forEach((ch, i) => utf32.writeUInt32LE(ch.charCodeAt(0), i * 4));
    const notWord = {
      noMain: docx({ root: rels('') }),
      mainMissing: docx({ root: rels(toMain('word/elsewhere.xml')) }),
      mainNotWordType: docx({ root: rels(toMain('word/other.xml')), extra: [{ name: 'word/other.xml', data: document() }] }),
      twoMains: docx({ root: rels(toMain('word/document.xml') + toMain('word/document.xml').replace('rId1', 'rId2')) }),
    };
    for (const [name, bytes] of Object.entries(notWord)) assert.equal(checkDocx(bytes).reason, 'not_word', name);
    const unsafe = {
      aFChunk: inDocumentRels(`<Relationship Id="rId9" Type="${rel}/aFChunk" Target="page.mht"/>`),
      altChunkElement: docx({ extra: [{ name: 'word/footer1.xml', data: document('<w:altChunk r:id="rId9"/>') }] }),
      subDocument: inDocumentRels(`<Relationship Id="rId9" Type="${rel}/subDocument" Target="other.docx"/>`),
      embeddedPackage: inDocumentRels(`<Relationship Id="rId9" Type="${rel}/package" Target="media/sheet.dat"/>`),
      activeXControl: inDocumentRels(`<Relationship Id="rId9" Type="${rel}/control" Target="media/control.dat"/>`),
      addIn: docx({ extra: [{ name: '_rels/extra.rels', data: rels('<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2011/relationships/webextensiontaskpanes" Target="word/x.dat"/>') }] }),
      fieldInOddName: docx({ extra: [{ name: 'word/glossary/part', data: `  \r\n${document('<w:fldSimple w:instr="INCLUDETEXT &quot;\\\\\\\\evil\\\\x&quot;"/>')}` }] }),
    };
    for (const [name, bytes] of Object.entries(unsafe)) assert.equal(checkDocx(bytes).reason, 'active_content', name);
    const withMode = (unixMode) => checkDocx(docx({ extra: [{ name: 'word/media/link', data: '/etc/passwd', unixMode }] }));
    for (const mode of [0o120777, 0o010644, 0o060644]) assert.equal(withMode(mode).reason, 'bad_path', `a link or device inside the file (${mode.toString(8)})`);
    for (const mode of [0, 0o100644, 0o040755]) assert.deepEqual(withMode(mode), { ok: true });
    const second = 'xmlns:x="urn:x"';
    const inBody = (body) => docx({ extra: [{ name: 'word/header1.xml', data: document(body) }] });
    const hidden = {
      template: inDocumentRels(`<Relationship Id="rId9" ${second} x:Target="ok" Target="https://x.example/a.dotm" x:TargetMode="Internal" TargetMode="External" Type="${rel}/attachedTemplate"/>`),
      field: inBody(`<w:fldSimple ${second} x:instr="PAGE" w:instr="DDEAUTO x"/>`),
      fieldStart: inBody(`<w:r><w:fldChar ${second} x:fldCharType="end" w:fldCharType="begin"/></w:r><w:r><w:instrText>DDEAUTO x</w:instrText></w:r>`),
      insideAValue: inBody(`<w:fldSimple ${second} x:b=' instr="PAGE"' w:instr="DDEAUTO x"/>`),
      brokenAttribute: inBody('<w:fldSimple x w:instr="PAGE"/>'),
    };
    for (const [name, bytes] of Object.entries(hidden)) assert.ok(['broken_xml', 'active_content'].includes(checkDocx(bytes).reason), name);
    const wide = inBody(`<w:fldSimple ${Array.from({ length: 100000 }, (_, i) => `a${i}="1"`).join(' ')} w:instr="PAGE"/>`);
    const from = performance.now();
    assert.deepEqual(checkDocx(wide), { ok: true });
    assert.ok(performance.now() - from < 2000, 'a tag with 100,000 attributes is read in one pass');
    assert.equal(checkDocx(docx({ extra: [{ name: 'word/header1.xml', data: utf32 }] })).reason, 'broken_xml', 'UTF-32');
    assert.equal(checkDocx(docx({ extra: [{ name: 'word/header1.xml', data: `<?xml version="1.0" encoding="UTF-7"?>${document()}` }] })).reason, 'broken_xml', 'UTF-7');
    const normal = {
      plain: docx(),
      absoluteTarget: docx({ root: rels(toMain('/word/document.xml')) }),
      strict: docx({ root: rels(toMain('word/document.xml', 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument')) }),
      pictures: docx({ extra: [{ name: 'word/media/image1.png', data: files.PNG }, { name: 'word/fonts/font1.odttf', data: Buffer.from('<\x07\x93\xfa binary font bytes') }] }),
      utf16: docx({ extra: [{ name: 'word/header1.xml', data: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(document('<w:p><w:r><w:t>หัวกระดาษ</w:t></w:r></w:p>'), 'utf16le')]) }] }),
    };
    for (const [name, bytes] of Object.entries(normal)) assert.deepEqual(checkDocx(bytes), { ok: true }, name);
  });

  await check('upload rules: the word stream in a PDF comment, string, name or half-open dictionary does not hide forms, files, 3D or scripts', async () => {
    const { checkPdf } = require('../../server/lib/file-checks/pdf');
    const pages = '<< /Type /Pages /Kids [] /Count 0 >>';
    const catalog = '<< /Type /Catalog /Pages 2 0 R >>';
    const pdf = (objects) => Buffer.from(`%PDF-1.7\n%\xe2\xe3\xcf\xd3\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
    const stream = (dict, data, length = data.length) => `<< ${dict} /Length ${length} >>\nstream\n${data.toString('latin1')}\nendstream`;
    const last = stream('', Buffer.from('test'));
    const opened = (lead, inner) => pdf([catalog, pages, `${lead}<< /Type /Catalog /Pages 2 0 R ${inner} >>\n${last.slice(last.indexOf('endstream'))}`]);
    const xfa = '/AcroForm << /XFA 3 0 R >>';
    const shapes = {
      xfa,
      escapedXfa: '/AcroForm << /X#46A 3 0 R >>',
      attachment: '/Names << /A << /Type /Filespec /F (a.txt) /EF << /F 3 0 R >> >> >>',
      threeD: '/A << /Subtype /3D /3DD 3 0 R >>',
      script: '/OpenAction << /JS (test) >>',
    };
    const leads = {
      comment: '%stream\n',
      commentEndedByCr: '% a stream\r',
      commentWithEndstream: '%endstream stream\n',
      commentWithBracket: '%(stream\n',
    };
    for (const [lead, before] of Object.entries(leads)) {
      for (const [name, inner] of Object.entries(shapes)) assert.equal(checkPdf(opened(before, inner)).ok, false, `${lead}: ${name}`);
    }
    const flatParts = zlib.deflateSync(Buffer.from('4 0 << /Type /Font >>'));
    const shown = Buffer.from('4 0 << /T (endstream) >> ');
    const parts = Buffer.concat([shown, Buffer.from(`<< ${xfa} >>`)]);
    const halfStored = Buffer.concat([Buffer.from([0x78, 0x01, 0, shown.length, 0, 255 - shown.length, 255]), shown, zlib.deflateRawSync(Buffer.from(`<< ${xfa} >>`)), zlib.deflateSync(parts).subarray(-4)]);
    assert.ok(zlib.inflateSync(halfStored).equals(parts), 'the packed objects below can be read by any PDF reader');
    const refused = {
      inString: opened('', `/T (stream\n) ${xfa}`),
      inNestedString: opened('', `/T (a \\) (stream\n) b) ${xfa}`),
      inName: opened('', `/T /stream\n${xfa}`),
      openDictionary: opened('', `/A << >> stream\n${xfa}`),
      openArray: pdf([catalog, pages, `[ 5 0 obj << >> stream\n<< ${xfa} >> ]\nendstream`]),
      headerInString: pdf([catalog, pages, `(6 0 obj %) 5 0 obj << >> stream\n<< ${xfa} >>\nendstream`]),
      headerSplitByComment: pdf([catalog, pages, `(6 %) 5 0 obj << >> stream\n0 obj << ${xfa} >>\nendstream`]),
      headerInComment: pdf([catalog, pages, `% 6 0 obj <<\n<< >>\nendobj\n5 0 obj << >> stream\n${xfa} >>\nendstream`]),
      trailerInString: pdf([catalog, pages, `(trailer %) 5 0 obj << >> stream\n<< /Root << ${xfa} >> >>\nendstream`]),
      trailerBeforeEnd: pdf([catalog, pages, `7\nendobj\ntrailer %%EOF 5 0 obj << >> stream\n<< /Root << ${xfa} >> >>\nendstream`]),
      objectInStream: pdf([catalog, pages, stream('', Buffer.from(`6 0 obj << ${xfa} >> endobj`))]),
      objectWithCommentsInStream: pdf([catalog, pages, stream('', Buffer.from(`6 %x\n%y\n0 %z\nobj << ${xfa} >> endobj`))]),
      trailerInStream: pdf([catalog, pages, stream('', Buffer.from(`trailer << /Root << ${xfa} >> >>`))]),
      noType: pdf([catalog, pages, stream('/N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from(`4 0 << ${xfa} >>`)))]),
      filterInComment: pdf([catalog, pages, stream('/Type /ObjStm /N 1 /First 9 %/Filter /A85\n', Buffer.from(`4 0 ~>    << ${shapes.escapedXfa} >>`))]),
      paramsElsewhere: pdf([catalog, pages, stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /DecodeParms 4 0 R', flatParts), '<< /Predictor 12 /Columns 5 >>']),
      endstreamInPackedData: pdf([catalog, pages, stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', halfStored, '4 0 R'), String(halfStored.length)]),
    };
    for (const [name, bytes] of Object.entries(refused)) assert.equal(checkPdf(bytes).ok, false, name);
    const normal = {
      commentWithStream: opened('%stream\n', ''),
      stringsAndNames: opened('', '/Title (live stream\n of the \\(2\\) (nested) talk) /ID [<0a1 B><>] /T /Upstream\n'),
      commentBeforeStream: pdf([catalog, pages, '<< /Length 4 % the length\n>> % data follows\nstream\r\ntest\r\nendstream']),
      spaceAfterStream: pdf([catalog, pages, '<< /Length 4 >>\nstream \ntest\nendstream']),
      lengthElsewhere: pdf([catalog, pages, stream('/Filter /FlateDecode', zlib.deflateSync(Buffer.from('BT (stream\n) Tj ET')), '4 0 R'), '26']),
      packedLengthElsewhere: pdf([catalog, pages, stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', flatParts, '4 0 R'), String(flatParts.length)]),
      packedExtends: pdf([catalog, pages, stream('/Type /ObjStm /N 1 /First 4 /Extends 9 0 R /Filter /FlateDecode', flatParts)]),
      savedAgain: Buffer.concat([pdf([catalog, pages, last]).subarray(0, -6), Buffer.from('startxref\n9\n%%EOF4 0 obj\n<< /Length 4 >>\nstream\ntest\nendstream\nendobj\nstartxref\n99\n%%EOF')]),
      shortNamesInPicture: pdf([catalog, pages, stream('/Type /XObject /Subtype /Image /Filter /DCTDecode', Buffer.from('\xff\xd8 /JS /3D /EF ( << 7 obj \xff\xd9', 'latin1'))]),
    };
    for (const [name, bytes] of Object.entries(normal)) assert.deepEqual(checkPdf(bytes), { ok: true }, name);
    const mb = 1024 * 1024;
    const heavy = {
      commentsOnOneLine: '1%'.repeat(2 * mb),
      comments: '1 %\n'.repeat(mb),
      brackets: '('.repeat(4 * mb),
      strings: '(1 0 ob)'.repeat(mb / 2),
      numbers: `${'1'.repeat(2 * mb)} obj`,
      objects: `%${'x'.repeat(2 * mb)}\n${'0 obj\n'.repeat(mb / 3)}`,
    };
    for (const [name, body] of Object.entries(heavy)) {
      for (const bytes of [pdf([catalog, pages, body]), pdf([catalog, pages, stream('', Buffer.from(body))])]) {
        const start = process.hrtime.bigint();
        checkPdf(bytes);
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        assert.ok(ms < 1500, `${name} took ${ms.toFixed(0)} ms`);
      }
    }
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'แบบฟอร์มทดสอบคอมเมนต์ PDF', titleEn: 'PDF comment check form' } });
    const target = `/api/staff/items/${made.data.item.id}`;
    assert.equal((await upload(`${target}/file`, opened('%stream\n', xfa), 'form.pdf')).data.error, 'file_unsafe');
    assert.equal((await upload(`${target}/file`, normal.commentWithStream, 'form.pdf')).status, 200);
    assert.equal((await call('POST', `${target}/delete`, { body: {} })).status, 200);
  });

  await check('upload rules: Word and Excel parts must be real UTF-8 or UTF-16 and say so; other encodings are refused', async () => {
    const { checkDocx } = require('../../server/lib/file-checks/docx');
    const { readXlsx, writeXlsx } = require('../../server/lib/imports/xlsx');
    const { readZip } = require('../../server/lib/file-checks/docx');
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
    const header = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
    const word = (name, data) => files.zip([
      { name: '[Content_Types].xml', data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${main}"/><Override PartName="/word/part.dat" ContentType="${header}"/></Types>` },
      { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
      ...(name === 'word/document.xml' ? [] : [{ name: 'word/document.xml', data: '<w:document/>' }]),
      { name, data },
    ]);
    const signs = { ' ': 0x40, '<': 0x4c, '>': 0x6e, '/': 0x61, '?': 0x6f, '!': 0x5a, '"': 0x7f, '=': 0x7e, ':': 0x7a, '.': 0x4b, '-': 0x60 };
    const ebcdic = (text) => Buffer.from([...text].map((ch) => {
      const n = ch.charCodeAt(0);
      if (signs[ch] !== undefined) return signs[ch];
      if (n >= 48 && n <= 57) return 0xf0 + n - 48;
      const at = (n | 32) - 97;
      return (n >= 97 ? 0x81 : 0xc1) + at + (at > 17 ? 15 : at > 8 ? 7 : 0);
    }));
    const xml = (encoding, body = '<w:hdr>ก</w:hdr>') => `<?xml version="1.0" encoding="${encoding}"?>${body}`;
    const trick = xml('IBM037', '<!DOCTYPE a><w:hdr/>');
    const wide = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const refused = {
      ebcdicDocument: word('word/document.xml', ebcdic(trick)),
      ebcdicHeader: word('word/header1.xml', ebcdic(trick)),
      ebcdicByContentType: word('word/part.dat', ebcdic(trick.slice(trick.indexOf('<!')))),
      ebcdicByContent: word('word/media/other.dat', ebcdic(trick)),
      utf8SaidAsEbcdic: word('word/header1.xml', trick.replace('<!DOCTYPE a>', '')),
      windows1252: word('word/header1.xml', Buffer.from(xml('windows-1252', '<w:hdr>\xe9</w:hdr>'), 'latin1')),
      latin1Undeclared: word('word/header1.xml', Buffer.from('<w:hdr>\xe9</w:hdr>', 'latin1')),
      utf8SaidAsAscii: word('word/header1.xml', xml('US-ASCII')),
      utf16SaidAsAscii: word('word/header1.xml', wide(xml('ASCII', '<w:hdr/>'))),
      utf8SaidAsUtf16: word('word/header1.xml', xml('UTF-16')),
      utf16SaidAsUtf8: word('word/header1.xml', wide(xml('UTF-8'))),
      utf16Odd: word('word/header1.xml', Buffer.concat([wide(xml('UTF-16')), Buffer.from('>')])),
      utf16HalfCharacter: word('word/header1.xml', wide(xml('UTF-16', '<w:hdr>\ud83d</w:hdr>'))),
      mixedQuotes: word('word/header1.xml', `<?xml version='1.0" encoding="UTF-8' encoding="UTF-7"?><w:hdr/>`),
      spaceBefore: word('word/header1.xml', ` ${xml('UTF-7')}`),
      notXml: word('word/header1.xml', '+ADwAIQ-DOCTYPE a+AD4-'),
      nul: word('word/header1.xml', '<w:hdr>a\0b</w:hdr>'),
    };
    for (const [name, bytes] of Object.entries(refused)) assert.deepEqual(checkDocx(bytes), { ok: false, reason: 'broken_xml' }, name);
    const normal = {
      utf8: word('word/header1.xml', xml('UTF-8')),
      ascii: word('word/header1.xml', xml('ASCII', '<w:hdr>&#3585;</w:hdr>')),
      usAscii: word('word/header1.xml', xml('us-ascii', '<w:hdr/>')),
      utf8Mark: word('word/header1.xml', `\ufeff${xml('utf-8')}`),
      singleQuotes: word('word/header1.xml', "<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\r\n<w:hdr/>"),
      noEncoding: word('word/header1.xml', '<?xml version="1.0" standalone="yes" ?><w:hdr>ก</w:hdr>'),
      stylesheetLine: word('customXml/item1.xml', '<?xml-stylesheet href="a"?><b/>'),
      empty: word('customXml/item1.xml', ''),
      utf16: word('word/header1.xml', wide(xml('UTF-16'))),
      utf16Big: word('word/header1.xml', wide(xml('utf-16')).swap16()),
      typedPart: word('word/part.dat', xml('UTF-8')),
    };
    for (const [name, bytes] of Object.entries(normal)) assert.deepEqual(checkDocx(bytes), { ok: true }, name);

    const book = writeXlsx([{ name: 'a', rows: [['student_id', 'name'], ['64000001', 'สมหญิง']] }]);
    const withSheet = (change) => files.zip(readZip(book).entries.map((e) => {
      const raw = book.subarray(e.dataStart, e.dataStart + e.packed);
      const data = e.method === 0 ? raw : zlib.inflateRawSync(raw);
      return { name: e.name, data: /worksheets\/sheet1\.xml$/.test(e.name) ? change(data.toString('utf8')) : data };
    }));
    assert.deepEqual(readXlsx(withSheet((text) => text)), readXlsx(book));
    assert.deepEqual(readXlsx(withSheet((text) => wide(text.replace('UTF-8', 'UTF-16')))), readXlsx(book), 'UTF-16 sheets are still read');
    for (const change of [() => ebcdic(trick), (text) => text.replace('UTF-8', 'IBM037'), (text) => Buffer.from(text.replace('UTF-8', 'windows-874'))]) {
      assert.throws(() => readXlsx(withSheet(change)), { reason: 'broken_xml' });
    }
  });

  await check('form downloads: a form file changed on disk to something unsafe is not sent', async () => {
    await asStudent();
    const forms = await call('GET', '/api/items?kind=form&sort=name');
    const item = forms.data.items.find((i) => i.hasFile);
    assert.equal((await call('GET', `/api/items/${item.id}/download`, { raw: true })).status, 200);
    const originals = new Map(fs.readdirSync(formsDir).map((n) => [n, fs.readFileSync(path.join(formsDir, n))]));
    for (const n of originals.keys()) fs.writeFileSync(path.join(formsDir, n), PDF.javascript);
    try {
      assert.equal((await call('GET', `/api/items/${item.id}/download`)).status, 404);
    } finally {
      for (const [n, bytes] of originals) fs.writeFileSync(path.join(formsDir, n), bytes);
    }
    assert.equal((await call('GET', `/api/items/${item.id}/download`, { raw: true })).status, 200, 'served again once fixed');
  });

  await check('profile picture: upload, show, replace (old file deleted) and remove', async () => {
    await asTeacher();
    const me = await call('GET', '/api/me');
    assert.equal(me.data.canSetAvatar, true);
    assert.equal(me.data.user.avatar, null);
    const first = await makeWebp(64, 64);
    let before = stored();
    const a = await upload('/api/me/avatar', first, 'me.jpg');
    assert.equal(a.status, 200, JSON.stringify(a.data));
    const [firstId] = newIn(before);
    const shown = await call('GET', `/api/me/avatar?v=${a.data.avatar.v}`, { raw: true });
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get('content-type'), 'image/webp');
    assert.ok(Buffer.from(shown.data).equals(first), 'same picture back');
    assert.equal((await call('GET', '/api/me')).data.user.avatar.v, a.data.avatar.v);

    assert.match(firstId, /^teacher-001\/profile\/[a-f0-9]{32}\.webp$/, "in the teacher's own profile folder");

    // A stray file in the profile folder (an interrupted upload) is cleared by the next change too.
    const stray = path.join(uploadDir, 'teacher-001', 'profile', `${'0'.repeat(32)}.webp`);
    fs.writeFileSync(stray, 'left over');
    before = stored();
    const b = await upload('/api/me/avatar', await makeWebp(128, 128), 'me2.png');
    assert.equal(b.status, 200);
    assert.notEqual(b.data.avatar.v, a.data.avatar.v);
    const profileFiles = [...stored()].filter((n) => n.startsWith('teacher-001/profile/'));
    assert.equal(profileFiles.length, 1, `only the current picture is kept: ${profileFiles.join(', ')}`);
    assert.ok(!stored().has(firstId), 'the old picture file is deleted');
    assert.ok(!fs.existsSync(stray), 'stray files are deleted');

    await signIn('staff-001', 'scholaryx-staff');
    assert.equal((await call('GET', '/api/me/avatar')).status, 404, 'each person only reaches their own picture');

    await asTeacher();
    const secondId = [...stored()].find((n) => !before.has(n)) || newIn(before)[0];
    assert.equal((await call('POST', '/api/me/avatar/delete', { body: {} })).status, 200);
    assert.equal((await call('GET', '/api/me/avatar')).status, 404);
    assert.equal((await call('GET', '/api/me')).data.user.avatar, null);
    assert.ok(!secondId || !stored().has(secondId), 'the removed picture file is deleted');
    assert.ok(![...stored()].some((n) => n.startsWith('teacher-001/profile/')), 'the profile folder is empty');
  });

  await check('profile picture: only a square WebP, at most 1024 × 1024 and 2 MB', async () => {
    await asTeacher();
    assert.equal((await upload('/api/me/avatar', await makeWebp(80, 40), 'wide.webp')).data.error, 'image_not_square');
    assert.equal((await upload('/api/me/avatar', await makeWebp(1100, 1100), 'huge.webp')).data.error, 'image_too_large');
    assert.equal((await upload('/api/me/avatar', PDF.ok, 'me.pdf')).data.error, 'file_type_not_allowed');
    assert.equal((await upload('/api/me/avatar', PNG, 'me.png')).data.error, 'file_type_not_allowed');
    assert.equal((await upload('/api/me/avatar', WEBP.withExif, 'me.webp')).data.error, 'file_unsafe');
    const big = Buffer.concat([await makeWebp(64, 64), Buffer.alloc(2 * 1024 * 1024)]);
    assert.equal((await upload('/api/me/avatar', big, 'big.webp')).status, 413);
    assert.equal((await upload('/api/me/avatar', await makeWebp(64, 64), 'x.webp', { withCookie: false })).status, 401);
    assert.equal((await upload('/api/me/avatar', await makeWebp(64, 64), 'x.webp', { headers: { Origin: 'https://evil.example' } })).status, 403);
  });
}

module.exports = { fileSafetyChecks };
