// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const files = require('../lib/test-files');
const { feesWorld } = require('./fees');

async function leastFieldChecks({ check, root }) {
  await check('only what is needed asvs3 15.3.1: the lists of requests for staff and teachers name the student without the email address, which has a page of its own that is written down', () => {
    const { publicRequest } = require('../../server/api/requests');
    const student = { id: 'u1', name: 'Somchai', studentId: '64000001', email: 'somchai@example.edu', faculty: 'ENG', orgUnitId: 'o1', lang: 'th', passwordHash: 'x' };
    const shown = publicRequest({ id: 'r1', reference: 'SCX-1', status: 'submitted', history: [], signers: [], student }, [], { staff: true });
    assert.deepEqual(shown.student, { id: 'u1', name: 'Somchai', studentId: '64000001', faculty: 'ENG', orgUnitId: 'o1' });
    assert.equal(publicRequest({ id: 'r1', history: [], signers: [], student: null }).student, null);
    assert.ok(!('student' in publicRequest({ id: 'r1', history: [], signers: [] })));
  });

  await check('only what is needed asvs3 15.3.1: an invoice shows the office its entries without the chain that protects them', async () => {
    const w = await feesWorld(root);
    try {
      const { id } = await w.invoice('student2', [{ itemId: (await w.item('LF1', 5000)).id }]);
      const { entries } = await w.x.officeInvoice(await w.user('feeRoot'), id);
      assert.ok(entries.length >= 1);
      for (const e of entries) assert.deepEqual(Object.keys(e), ['seq', 'kind', 'invoiceId', 'amountSatang', 'at', 'by']);
    } finally {
      w.cleanup();
    }
  });

  await check('only what is needed asvs3 15.3.1: the document list of the office says that a form has a file, not under which name the server keeps it, in every answer', async () => {
    const w = await feesWorld(root);
    const formsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-least-'));
    try {
      const routes = new Map();
      const access = { require() {}, scopeUnits: () => null, inScope: () => true, tree: () => null, can: () => true };
      require('../../server/api/staff').register((method, pattern, handler) => routes.set(`${method} ${pattern}`, handler), {
        ...w.ctx, db: w.db, access, settings: { ...w.ctx.settings, audit() {} }, config: { root, app: {} }, formsDir, uploads: null, mail: null,
      });
      const user = { id: 'staff1', name: 'Staff', active: true };
      const call = async (key, more = {}) => routes.get(key)({ req: { headers: { 'x-file-name': 'blank.pdf' } }, res: {}, user, params: {}, query: new URLSearchParams(), ...more });
      const body = { kind: 'form', categoryId: (await w.db.listCategories())[0].id, titleTh: 'แบบฟอร์ม', titleEn: 'Form' };
      const { item } = await call('POST /api/staff/items', { body });
      const sent = await call('POST /api/staff/items/:id/file', { params: { id: item.id }, body: files.PDF.ok, purpose: 'form' });
      const kept = await w.db.getItem(item.id);
      assert.match(kept.file, /^tpl-/);
      const changed = await call('POST /api/staff/items/:id', { params: { id: item.id }, body: { ...body, titleEn: 'Form two' } });
      const listed = (await call('GET /api/staff/items')).items;
      for (const shown of [item, sent.item, changed.item, ...listed]) assert.ok(!('file' in shown) && !('fileName' in shown), JSON.stringify(shown));
      assert.deepEqual([item.hasFile, sent.item.hasFile, changed.item.hasFile, listed.find((i) => i.id === item.id).hasFile], [false, true, true, true]);
      assert.ok(!JSON.stringify([sent, changed, listed]).includes(kept.file));
    } finally {
      fs.rmSync(formsDir, { recursive: true, force: true });
      w.cleanup();
    }
  });

  await check('only what is needed asvs3 15.3.1: the change history shows its lines without the chain that protects them, and a search does not look into that chain', async () => {
    const line = { at: '2027-01-02T00:00:00.000Z', action: 'settings_updated', name: 'x', by: 'u1', byName: 'Admin', ip: '127.0.0.1', request: 'ab12cd34', prev: 'aaaa1111', hash: 'bbbb2222', mac: 'cccc3333' };
    const settings = { readAudit: () => [line], verifyAudit: () => ({ ok: true }), audit() {}, get: () => ({ auth: { sso: {}, passkey: {} } }), secret: () => '', auditKeyInPrivateFolder: () => false };
    const routes = new Map();
    const ctx = { db: {}, settings, access: { require() {}, can: () => true }, mail: null, config: { root, app: {} }, features: { on: () => false }, auth: {}, audit() {} };
    for (const name of ['admin', 'admin-overview']) require(`../../server/api/${name}`).register((method, pattern, handler) => routes.set(`${method} ${pattern}`, handler), ctx);
    const ask = async (key, query = '') => (await routes.get(key)({ user: { id: 'u1' }, query: new URLSearchParams(query) })).entries;
    const { prev, hash, mac, ...shown } = line;
    assert.deepEqual(await ask('GET /api/admin/audit'), [shown]);
    assert.deepEqual(await ask('GET /api/admin/audit/search'), [shown]);
    assert.deepEqual((await routes.get('GET /api/admin/overview')({ user: { id: 'u1' } })).latest, [shown]);
    assert.equal((await ask('GET /api/admin/audit/search', 'q=ab12cd34')).length, 1);
    for (const q of [prev, hash, mac]) assert.equal((await ask('GET /api/admin/audit/search', `q=${q}`)).length, 0);
  });
}

module.exports = { leastFieldChecks };
