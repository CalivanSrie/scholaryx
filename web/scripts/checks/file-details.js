// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');
const { onSite } = require('./sign-in-rules');

const CORE = (inner) => ({ name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${inner}</cp:coreProperties>` });
const XMP = (inner) => Buffer.from(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description><dc:creator>${inner}</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`);

const NAMED = {
  'word author': files.docx({ extra: [CORE('<dc:creator>Somchai J.</dc:creator>')] }),
  'word last saved by': files.docx({ extra: [CORE('<dc:creator></dc:creator><cp:lastModifiedBy>สมหญิง</cp:lastModifiedBy>')] }),
  'pdf text': files.withObjects(['<< /Author (Somchai J.) /Producer (x) >>'], '/Root 1 0 R /Info 3 0 R'),
  'pdf hex': files.withObjects(['<< /Author <FEFF0E2A0E21> >>'], '/Root 1 0 R /Info 3 0 R'),
  'pdf packed': files.withObjects([files.stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('4 0 << /Author (Somchai) >>')))]),
  'pdf xmp': files.withObjects([files.stream('/Type /Metadata /Subtype /XML', XMP('<rdf:Seq><rdf:li>Somchai</rdf:li></rdf:Seq>'))]),
};
const NAMELESS = {
  'word without details': files.DOCX.ok,
  'word empty author': files.docx({ extra: [CORE('<dc:creator></dc:creator><cp:lastModifiedBy/><dc:title>Creator of forms</dc:title>')] }),
  'pdf without details': files.PDF.ok,
  'pdf empty author': files.withObjects(['<< /Author () /Title (Author Somchai) >>'], '/Root 1 0 R /Info 3 0 R'),
  'pdf empty utf-16 author': files.withObjects(['<< /Author <FEFF> >>'], '/Root 1 0 R /Info 3 0 R'),
  'pdf empty xmp': files.withObjects([files.stream('/Type /Metadata /Subtype /XML', XMP('<rdf:Seq><rdf:li></rdf:li></rdf:Seq>'))]),
};

async function fileDetailChecks({ check, root }) {
  const { inspect } = require('../../server/lib/uploads');
  const { checkUpload } = require('../../server/lib/file-checks/pool');

  await check('file details asvs3 14.2.8: the name of an author or of who saved it last is found in Word and PDF files, and only then', () => {
    const told = (list) => Object.fromEntries(Object.entries(list).map(([name, buf]) => [name, inspect(buf, 'submission').details === true]));
    assert.deepEqual(told(NAMED), Object.fromEntries(Object.keys(NAMED).map((name) => [name, true])));
    assert.deepEqual(told(NAMELESS), Object.fromEntries(Object.keys(NAMELESS).map((name) => [name, false])));
  });

  await check('file details asvs3 14.2.8: an upload that carries a name is kept only after the sender agreed; the server asks nobody about files it reads itself', async () => {
    const { duringUpload } = require('../../server/lib/file-checks/details');
    const buf = NAMED['word author'];
    const send = (headers, given = buf) => duringUpload({ headers }, () => checkUpload(given, 'submission')).then((t) => t.ext, (err) => `${err.status} ${err.code}`);
    assert.equal(await send({}), '409 file_details');
    assert.equal(await send({ 'x-scholaryx-keep-details': 'yes' }), '409 file_details');
    assert.equal(await send({ 'x-scholaryx-keep-details': '1' }), 'docx');
    assert.equal(await send({}, files.DOCX.ok), 'docx');
    assert.equal((await checkUpload(buf, 'submission')).ext, 'docx');
  });

  await check('file details asvs3 14.2.8: over the web the file is refused first and saved with the agreement', () => onSite(root, {}, async (site) => {
    const b = site.browser();
    await b.signIn('student');
    const upload = (headers) => b.call('POST', '/api/absences/me/evidence', { body: NAMED['pdf text'], headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'note.pdf', ...headers } });
    const first = await upload({});
    assert.deepEqual([first.status, first.data.error], [409, 'file_details']);
    const second = await upload({ 'X-Scholaryx-Keep-Details': '1' });
    assert.ok([200, 201].includes(second.status), JSON.stringify(second.data));
  }));

  await check('webhooks asvs3 1.3.6: a listed name with a path allows only addresses under that path, and strict mode needs the path', () => {
    const E = require('../../server/lib/integrations/egress');
    const hosts = E.parseHosts('hooks.example.org/scholaryx, api.example.org, bad.example.org/a b');
    assert.deepEqual(hosts, ['hooks.example.org/scholaryx', 'api.example.org']);
    const answer = (url) => E.checkUrl(url, hosts).error || 'ok';
    assert.deepEqual(['https://hooks.example.org/scholaryx', 'https://hooks.example.org/scholaryx/in?a=1', 'https://api.example.org/any'].map(answer), ['ok', 'ok', 'ok']);
    for (const url of ['https://hooks.example.org/', 'https://hooks.example.org/scholaryx2', 'https://hooks.example.org/scholaryx/../admin', 'https://hooks.example.org/scholaryx/%2e%2e/admin', 'https://hooks.example.org/scholaryx/..%2fadmin']) assert.equal(answer(url), 'host_not_listed', url);
    const before = process.env.SCX_STRICT;
    process.env.SCX_STRICT = '1';
    try {
      assert.deepEqual(E.parseHosts('hooks.example.org/scholaryx, api.example.org'), ['hooks.example.org/scholaryx']);
    } finally {
      if (before === undefined) delete process.env.SCX_STRICT;
      else process.env.SCX_STRICT = before;
    }
  });

  await check('virus scan asvs3 5.4.3: strict mode takes no file while no scanner is set', async () => {
    const { createVirusScan } = require('../../server/lib/file-checks/virus-scan');
    const log = { warn() {}, error() {} };
    await createVirusScan({ env: {}, log }).scan(files.PDF.ok);
    await assert.rejects(createVirusScan({ env: { SCX_STRICT: '1' }, log }).scan(files.PDF.ok), (err) => err.status === 503 && err.code === 'virus_scan_down');
  });
}

module.exports = { fileDetailChecks };
