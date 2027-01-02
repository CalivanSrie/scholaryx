'use strict';

/**
 * The built-in database adapters side by side, and changes that arrive at the same moment:
 *   - an approval and a teacher being tagged cannot slip past each other (either one wins, never both)
 *   - uploads at the same moment keep the 5-files limit and never land on a request that just closed
 *   - faculty names match the way access checks match them (spaces, case, Unicode form)
 *   - searching the document list works when a document has no description; both sort it the same way
 *   - nobody can take ("I'll handle it") a request that is approved or cancelled
 * The json adapter always; the PostgreSQL one too when the checks run on PostgreSQL (npm run check:postgres).
 * The routes are called in-process with a database that lets the "other person" act at the worst moment.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { contentVersion } = require('../../server/lib/signing');
const { latestAnswers } = require('../../server/lib/form-fields');

/** Each adapter to test, with a way to remove what the checks created (PostgreSQL keeps its rows). */
async function openAdapters(root) {
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-adapters-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), cleanup: async () => {} }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const db = await createDb(config, { root });
    const opts = config.postgres || {};
    const made = { users: [], items: [], requests: [] };
    db.made = made;
    list.push({
      name: 'postgres',
      db,
      cleanup: async () => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        await client.query('DELETE FROM scx_files WHERE request_id = ANY($1)', [made.requests]);
        await client.query('DELETE FROM scx_requests WHERE id = ANY($1)', [made.requests]);
        await client.query('DELETE FROM scx_items WHERE id = ANY($1)', [made.items]);
        await client.query('DELETE FROM scx_users WHERE id = ANY($1)', [made.users]);
        await client.end();
      },
    });
  }
  return list;
}

/** A new student (with this faculty), a new document and an open request, so nothing else is disturbed. */
async function freshRequest(db, { faculty = 'คณะวิศวกรรมศาสตร์', title } = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const student = await db.createUser({ studentId: `t-${tag}`, email: `t-${tag}@example.org`, name: `นักศึกษา ${tag}`, faculty, passwordHash: 'x' });
  const categoryId = (await db.listCategories())[0].id;
  const item = { id: `doc-t-${tag}`, kind: 'issued', categoryId, title: title || { th: `เอกสารทดสอบ ${tag}` }, description: null, icon: 'docs', file: null, uses: 0 };
  await db.createItem(item);
  const request = await db.createRequest({ userId: student.id, itemId: item.id });
  if (db.made) {
    db.made.users.push(student.id);
    db.made.items.push(item.id);
    db.made.requests.push(request.id);
  }
  return { student, item, request };
}

/** The routes of one API file, called directly: route(method, pattern, handler). */
function routesOf(file, deps) {
  const routes = new Map();
  require(`../../server/api/${file}`).register((method, pattern, fn) => routes.set(`${method} ${pattern}`, fn), deps);
  return (method, pattern, ctx) => routes.get(`${method} ${pattern}`)({ query: new URLSearchParams(), body: {}, ...ctx });
}

/** The database as the routes see it, with `hooks` run before a method (once), as if someone else acted then. */
function withHooks(db, hooks) {
  return new Proxy(db, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      return async (...args) => {
        const hook = hooks[prop];
        if (hook) {
          delete hooks[prop];
          await hook(...args);
        }
        return value.apply(target, args);
      };
    },
  });
}

async function adapterChecks({ check, root, files }) {
  const { createAccess } = require('../../server/lib/access');
  const { newSigner } = require('../../server/lib/signing');
  const access = createAccess({});
  const settings = { audit() {}, get: () => ({}) };
  const config = { root, app: { staff: {} } };
  const adapters = await openAdapters(root);

  for (const { name, db, cleanup } of adapters) {
    try {
      await access.reload(db);
      const staff = await db.findUserByLogin('staff-001');
      const teacher = await db.findUserByLogin('teacher-001');

      await check(`database (${name}): setRequestSigners and updateRequest refuse a list or status that changed meanwhile`, async () => {
        const { request } = await freshRequest(db);
        const tag = newSigner(teacher, staff, 'staff');
        await assert.rejects(db.setRequestSigners(request.id, [tag], [], 'processing'), (e) => e.code === 'SCX_CONFLICT' && e.field === 'status');
        assert.deepEqual((await db.getRequestById(request.id)).signers || [], [], 'nothing saved');
        assert.equal((await db.setRequestSigners(request.id, [tag], [], 'submitted')).signers.length, 1);
        const entry = { status: 'approved', at: new Date().toISOString() };
        await assert.rejects(db.updateRequest(request.id, { status: 'approved', from: 'submitted', signers: [], entry }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'signers');
        await assert.rejects(db.updateRequest(request.id, { status: 'approved', from: 'processing', signers: [tag], entry }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'status');
        assert.equal((await db.getRequestById(request.id)).status, 'submitted', 'nothing saved');
        assert.equal(await db.updateRequest('no-such-request', { status: 'approved', from: 'submitted', signers: [], entry }), null);
        assert.equal(await db.setRequestSigners('no-such-request', [], [], 'submitted'), null);
      });

      await check(`enrolments (${name}): a timetable file replaces who is enrolled and keeps withdrawn and waiting-list records`, async () => {
        const term = '2599/1';
        const [stays, leaves, withdrew, waits] = await Promise.all([0, 1, 2, 3].map(async () => (await freshRequest(db)).student.id));
        await db.replaceTimetableTerm(term, { courses: [{ code: 'KEEP901', name: 'Kept records' }], sections: [{ courseCode: 'KEEP901', section: '01', teacherIds: [], schedule: [] }] });
        const sectionId = '2599-1|KEEP901|01';
        await db.replaceEnrollments(term, [stays, leaves, withdrew, waits].map((userId) => ({ userId, sectionId })));
        const at = new Date().toISOString();
        for (const [userId, status] of [[withdrew, 'withdrawn'], [waits, 'waitlisted']]) await db.setEnrollment({ sectionId, userId, termId: '2599-1', status, source: 'staff', at, by: '' });
        await db.replaceEnrollments(term, [{ userId: stays, sectionId }]);
        const after = Object.fromEntries((await db.listSectionEnrollments({ sectionId })).map((e) => [e.userId, e.status]));
        assert.deepEqual(after, { [stays]: 'enrolled', [withdrew]: 'withdrawn', [waits]: 'waitlisted' });
        await db.deleteSection(sectionId);
        await db.deleteTerm('2599-1');
      });

      await check(`accounts (${name}): a university account that was taken off is remembered until one is linked again`, async () => {
        const { student } = await freshRequest(db);
        const subject = `https://idp.example|${student.id}`;
        await db.updateUser(student.id, { ssoSubject: subject });
        assert.equal(Boolean((await db.findUserById(student.id)).ssoUnlinked), false);
        await db.updateUser(student.id, { ssoSubject: null, ssoUnlinked: true });
        const off = await db.findUserById(student.id);
        assert.deepEqual([off.ssoSubject || null, off.ssoUnlinked], [null, true]);
        assert.equal(await db.findUserBySsoSubject(subject), null);
        await db.updateUser(student.id, { name: off.name });
        assert.equal((await db.findUserById(student.id)).ssoUnlinked, true, 'another change leaves it');
        await db.updateUser(student.id, { ssoSubject: subject, ssoUnlinked: false });
        const again = await db.findUserById(student.id);
        assert.deepEqual([again.ssoSubject, Boolean(again.ssoUnlinked)], [subject, false]);
        await db.updateUser(student.id, { ssoSubject: null });
      });

      await check(`categories (${name}): updateCategory changes only what it is given and keeps the name as { en, th }`, async () => {
        const first = (await db.listCategories())[0];
        try {
          const name2 = { en: 'Renamed for the check', th: 'ชื่อสำหรับตรวจ' };
          assert.deepEqual(await db.updateCategory(first.id, { name: name2 }), { ...first, name: name2 });
          assert.deepEqual((await db.listCategories()).find((c) => c.id === first.id), { ...first, name: name2 });
          assert.equal(await db.updateCategory('no-such-category', { name: name2 }), null);
        } finally {
          await db.updateCategory(first.id, { name: first.name });
        }
      });

      await check(`documents (${name}): searching works when a document has no description`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        const id = `doc-n-${tag}`;
        const categoryId = (await db.listCategories())[0].id;
        await db.createItem({ id, kind: 'form', categoryId, title: { th: `แบบไม่มีคำอธิบาย ${tag}` }, description: null, icon: 'docs', file: null, uses: 0 });
        if (db.made) db.made.items.push(id);
        assert.deepEqual((await db.listItems({ q: tag })).map((i) => i.id), [id]);
        await db.updateItem(id, { description: null });
        assert.deepEqual((await db.listItems({ q: 'แบบไม่มีคำอธิบาย', limit: 1000 })).filter((i) => i.id === id).length, 1);
        assert.equal((await db.getItem(id)).description, null);
      });

      await check(`documents (${name}): sorted by name the same way (by the Thai title when there is one, Thai collation)`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        const categoryId = (await db.listCategories())[0].id;
        const titles = {
          a: { en: `Zebra form ${tag}` },
          b: { th: `ก แบบฟอร์ม ${tag}` },
          c: { en: `Zulu ${tag}`, th: `ข ฟอร์ม ${tag}` },
          d: { en: `Beta ${tag}` },
        };
        for (const [k, title] of Object.entries(titles)) {
          const id = `doc-s-${tag}-${k}`;
          await db.createItem({ id, kind: 'issued', categoryId, title, description: null, icon: 'docs', file: null, uses: k === 'b' ? 3 : 1 });
          if (db.made) db.made.items.push(id);
        }
        const order = (list) => list.map((i) => i.id.slice(-1)).join('');
        assert.equal(order(await db.listItems({ q: tag, sort: 'name', limit: 10 })), 'bcda', 'Thai titles (Thai collation puts them first), then English-only ones');
        assert.equal(order(await db.listItems({ q: tag, sort: 'name', limit: 2 })), 'bc', 'the limit applies after sorting');
        assert.equal(order(await db.listItems({ q: tag, sort: 'popular', limit: 10 })), 'bacd', 'most used first, then by id');
      });

      await check(`requests (${name}): an approved or cancelled request cannot be taken or let go`, async () => {
        const call = routesOf('staff', { db, settings, config, uploads: null, access, mail: null });
        for (const status of ['approved', 'cancelled']) {
          const { request } = await freshRequest(db);
          await db.updateRequest(request.id, { status, from: 'submitted', entry: { status, at: new Date().toISOString() } });
          const before = (await db.getRequestById(request.id)).history.length;
          for (const to of ['me', '']) {
            await assert.rejects(call('POST', '/api/staff/requests/:id/assign', { user: staff, params: { id: request.id }, body: { to } }),
              (e) => e.status === 409 && e.code === 'request_closed');
          }
          assert.equal((await db.getRequestById(request.id)).history.length, before, `nothing added to a ${status} request`);
        }
        const open = await freshRequest(db);
        const taken = await call('POST', '/api/staff/requests/:id/assign', { user: staff, params: { id: open.request.id }, body: { to: 'me' } });
        assert.equal(taken.request.assignee.id, staff.id, 'an open one can still be taken');
      });

      await check(`requests (${name}): staff cannot approve without the version they saw, with no teacher signature needed either`, async () => {
        const { request } = await freshRequest(db);
        const call = routesOf('staff', { db, settings, config, uploads: null, access, mail: null });
        await assert.rejects(call('POST', '/api/staff/requests/:id/status', { user: staff, params: { id: request.id }, body: { status: 'approved' } }),
          (e) => e.status === 409 && e.code === 'request_changed');
        assert.equal((await db.getRequestById(request.id)).status, 'submitted');
      });

      await check(`requests (${name}): a teacher tagged while staff approve stops the approval`, async () => {
        const { request } = await freshRequest(db);
        const hooked = withHooks(db, {
          // Staff read the request and its files; a student tags a teacher right then.
          listFiles: () => db.setRequestSigners(request.id, [newSigner(teacher, staff, 'student')], []),
        });
        const call = routesOf('staff', { db: hooked, settings, config, uploads: null, access, mail: null });
        const version = contentVersion(await db.listFiles([request.id]), latestAnswers(request.history));
        await assert.rejects(call('POST', '/api/staff/requests/:id/status', { user: staff, params: { id: request.id }, body: { status: 'approved', version } }),
          (e) => e.status === 409 && e.code === 'try_again');
        const now = await db.getRequestById(request.id);
        assert.equal(now.status, 'submitted', 'not approved past a teacher who has not signed');
        assert.equal(now.signers.length, 1);
      });

      await check(`requests (${name}): a teacher cannot be tagged on a request approved at the same moment`, async () => {
        const { request } = await freshRequest(db);
        const hooked = withHooks(db, {
          // Staff look up the teacher to tag; another staff member approves right then.
          findUserById: () => db.updateRequest(request.id, { status: 'approved', from: 'submitted', entry: { status: 'approved', at: new Date().toISOString() } }),
        });
        const call = routesOf('signatures', { db: hooked, settings, access, mail: null });
        await assert.rejects(call('POST', '/api/staff/requests/:id/signers', {
          user: staff, params: { id: request.id }, body: { userId: teacher.id, relation: 'staff', reason: 'ต้องมีลายเซ็นคณบดี' },
        }), (e) => e.status === 409);
        const now = await db.getRequestById(request.id);
        assert.equal(now.status, 'approved');
        assert.deepEqual(now.signers || [], [], 'no teacher on an approved request');
      });

      await check(`faculties (${name}): staff see requests whatever the spaces, case or Unicode form of the faculty name`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        // Stored with a double space; and in capitals, with "É" as E + combining accent (NFD).
        const thai = await freshRequest(db, { faculty: ` คณะ  ทดสอบ ${tag}` });
        const latin = await freshRequest(db, { faculty: `FACULTÉ DES  TESTS ${tag}` });
        const scope = [`คณะ ทดสอบ ${tag}`, `faculté des tests ${tag}`.normalize('NFC')];
        const ids = (await db.listAllRequests({ faculties: scope, limit: 1000 })).map((r) => r.id).sort();
        assert.deepEqual(ids, [thai.request.id, latin.request.id].sort());
        assert.equal((await db.countRequestsByStatus({ faculties: scope })).submitted, 2);
        assert.equal((await db.listAllRequests({ faculties: [`คณะ ทดสอบ ${tag}x`], limit: 1000 })).length, 0, 'another faculty sees nothing');
        await freshRequest(db, { faculty: `คณะ ทดสอบ ${tag}` });
        const names = (await db.listFaculties()).filter((f) => f.includes(tag));
        assert.deepEqual(names.sort(), [`FACULTÉ DES TESTS ${tag}`.normalize('NFC'), `คณะ ทดสอบ ${tag}`].sort(), 'each faculty once, spaces tidied');
        assert.equal((await db.countRequestsByStatus({ faculties: scope })).submitted, 3);
      });

      await check(`files (${name}): uploads at the same moment never pass 5 per request, nor land on a closed request`, async () => {
        const { attachFile } = require('../../server/api/files');
        const { student, request } = await freshRequest(db);
        const removed = [];
        const stored = [];
        const uploads = { save: async () => { stored.push(1); return `t/${crypto.randomUUID()}.pdf`; }, remove: async (id) => { removed.push(id); } };
        const one = () => attachFile({
          db, uploads, req: { headers: { 'x-file-name': 'scan.pdf' } }, body: files.PDF.ok, request, user: student,
          kind: 'student', purpose: 'student', owner: student.studentId, statuses: ['submitted', 'attention'], closed: 'request_locked',
        });
        const results = await Promise.allSettled(Array.from({ length: 7 }, one));
        assert.equal(results.filter((x) => x.status === 'fulfilled').length, 5);
        assert.ok(results.filter((x) => x.status === 'rejected').every((x) => x.reason.status === 409 && x.reason.code === 'too_many_files'));
        assert.equal((await db.listFiles([request.id])).length, 5);
        assert.equal(removed.length, stored.length - 5, 'refused uploads are removed from the folder');

        const other = await freshRequest(db);
        const late = withHooks(db, {
          // The student's upload is being stored when staff approve the request.
          addFile: () => db.updateRequest(other.request.id, { status: 'approved', from: 'submitted', entry: { status: 'approved', at: new Date().toISOString() } }),
        });
        await assert.rejects(attachFile({
          db: late, uploads, req: { headers: {} }, body: files.PDF.ok, request: other.request, user: other.student,
          kind: 'student', purpose: 'student', owner: other.student.studentId, statuses: ['submitted', 'attention'], closed: 'request_locked',
        }), (e) => e.status === 409 && e.code === 'request_locked');
        assert.equal((await db.listFiles([other.request.id])).length, 0, 'no file on the approved request');
      });

      await check(`files (${name}): what a student sent to a request cancelled earlier is deleted at start, once; the records stay`, async () => {
        const { createFileStore, dropCancelledFiles } = require('../../server/lib/uploads');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-cancelled-'));
        try {
          const store = createFileStore(dir);
          const { student, request } = await freshRequest(db);
          const write = (storeId) => {
            fs.mkdirSync(path.dirname(store.path(storeId)), { recursive: true });
            fs.writeFileSync(store.path(storeId), 'bytes');
            return storeId;
          };
          const put = async (kind) => {
            const storeId = write(`${student.studentId}/requests/${request.reference}/${crypto.randomBytes(16).toString('hex')}.pdf`);
            await db.addFile({ id: crypto.randomUUID(), requestId: request.id, ownerId: student.id, kind, name: `${kind}.pdf`, mime: 'application/pdf', size: 5, storeId, sha256: null, createdAt: new Date().toISOString() });
            return storeId;
          };
          const sent = await put('student');
          const issued = await put('issued');
          assert.equal(await dropCancelledFiles(db, store), 0, 'nothing while the request is open');
          assert.ok(store.exists(sent));
          await db.updateRequest(request.id, { status: 'cancelled', from: 'submitted', entry: { status: 'cancelled', at: new Date().toISOString() } });
          const listed = (await db.listCancelledFiles()).filter((f) => f.requestId === request.id);
          assert.deepEqual(listed.map((f) => f.storeId), [sent], 'only the student\'s file');
          assert.equal(await dropCancelledFiles(db, store), 1);
          assert.ok(!store.exists(sent), 'the stored bytes are gone');
          assert.ok(store.exists(issued), 'the document staff issued stays');
          assert.equal((await db.listFiles([request.id])).length, 2, 'the records stay, so the upload limit still counts them');
          assert.equal(await dropCancelledFiles(db, store), 0, 'nothing to do the second time');
          write(sent);
          const plain = { listFiles: (ids) => db.listFiles(ids), listAllRequests: (o) => db.listAllRequests(o) };
          assert.equal(await dropCancelledFiles(plain, store), 1, 'an adapter without listCancelledFiles');
          assert.ok(!store.exists(sent));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    } finally {
      await cleanup().catch((err) => console.warn(`[checks] could not remove the test rows (${err.message})`));
    }
  }
}

module.exports = { adapterChecks };
