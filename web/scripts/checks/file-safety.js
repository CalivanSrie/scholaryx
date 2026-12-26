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
