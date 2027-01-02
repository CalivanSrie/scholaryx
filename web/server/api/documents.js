'use strict';

const path = require('node:path');
const { HttpError, str } = require('../lib/http');
const { formsDirFor, downloadHeaders, sha256, POLICIES, TYPES } = require('../lib/uploads');
const { readUpTo } = require('../lib/open-once');
const { checkUpload } = require('../lib/file-checks/pool');

const KINDS = new Set(['issued', 'form']);
const SAID_TRANSCRIPT = /ทรานส[คก]ร[ิี][ปบ](ต์|ต)?/g;
const OPEN = new Set(['submitted', 'processing']);
const SYSTEM_PAGES = {
  'graduation-request': ['graduation', '/graduation'],
  'add-drop': ['registration', '/registration'],
  'leave-of-absence': ['absences', '/absences'],
  'fee-installment': ['fees', '/fees'],
  scholarship: ['scholarships', '/scholarships'],
};

const STUDENT_CATEGORIES = new Set(['academic', 'enrollment', 'graduation', 'finance']);
const studentsOnly = (item) => STUDENT_CATEGORIES.has(item.categoryId);

function publicItem(i) {
  return {
    id: i.id,
    kind: i.kind,
    categoryId: i.categoryId,
    title: i.title,
    description: i.description || null,
    icon: i.icon || null,
    uses: i.uses || 0,
    hasFile: Boolean(i.file),
    signing: i.signing || null,
    // An online form: the questions to answer on the web (server/lib/form-fields.js).
    fields: Array.isArray(i.fields) && i.fields.length ? i.fields : null,
  };
}

function register(route, { db, config, features, access, formsDir = '' }) {
  const filesDir = formsDir || formsDirFor(config.root);

  async function openRequests(user) {
    if (!features.on('requests')) return new Map();
    return new Map((await db.listRequests(user.id, {})).filter((r) => OPEN.has(r.status) && r.item).map((r) => [r.item.id, r.id]));
  }

  const systemPage = (user, item) => {
    const [feature, page] = item.kind === 'form' && Object.hasOwn(SYSTEM_PAGES, item.id) ? SYSTEM_PAGES[item.id] : [];
    return page && access.is.student(user) && features.on(feature) ? page : '';
  };

  route('GET', '/api/categories', async () => ({ categories: await db.listCategories() }), { feature: ['documents', 'requests'] });

  route('GET', '/api/items', async ({ user, query }) => {
    const kind = str(query.get('kind'), 10);
    const sort = query.get('sort') === 'name' ? 'name' : 'popular';
    const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), 100);
    const items = await db.listItems({
      q: str(query.get('q'), 100).replace(SAID_TRANSCRIPT, 'ใบแสดงผลการเรียน'),
      categoryId: str(query.get('category'), 64),
      kind: KINDS.has(kind) ? kind : '',
      sort,
      limit: access.is.student(user) ? limit : 100,
    });
    const open = await openRequests(user);
    const student = access.is.student(user);
    return {
      items: items.filter((i) => student || !studentsOnly(i) || i.kind === 'form').slice(0, limit).map((i) => {
        const page = systemPage(user, i);
        const barred = !student && studentsOnly(i);
        return { ...publicItem(i), ...(barred ? { noRequest: true, fields: null } : {}), ...(open.has(i.id) ? { open: open.get(i.id) } : {}), ...(page ? { page } : {}) };
      }),
    };
  }, { feature: ['documents', 'requests'] });

  // Each form file is checked like an upload before it is first sent, and again whenever it changes on disk.
  const checked = new Map();
  async function readForm(fileName) {
    const m = /^[A-Za-z0-9._-]+\.(pdf|docx)$/.exec(fileName);
    if (!m) return null;
    const bytes = await readUpTo(path.join(filesDir, fileName), POLICIES.form.maxBytes);
    if (!bytes) return null;
    const stamp = sha256(bytes);
    if (checked.get(fileName) !== stamp) {
      try {
        if ((await checkUpload(bytes, 'form')).ext !== m[1]) return null;
      } catch (err) {
        if (err.code === 'file_check_busy' || err.code === 'virus_scan_down') throw err;
        console.error(`[forms] ${fileName} failed the file check (${err.detail || err.code}); not sending it`);
        return null;
      }
      checked.set(fileName, stamp);
    }
    return { bytes, mime: TYPES[m[1]].mime };
  }

  route('GET', '/api/items/:id/download', async ({ req, res, params }) => {
    const item = await db.getItem(params.id);
    if (!item || !item.file) throw new HttpError(404, 'not_found');
    // Only a bare file name inside the forms folder is allowed.
    const fileName = path.basename(item.file);
    const form = await readForm(fileName);
    if (!form) throw new HttpError(404, 'file_missing');
    const shownName = item.fileName || fileName; // the name staff uploaded it with
    // Counted before the file is sent, so the count is right as soon as the download ends. A count that
    // cannot be saved never stops the download.
    await db.incrementItemUse(item.id).catch((err) => console.error(`[documents] could not count a download of ${item.id}: ${err.message}`));
    res.writeHead(200, downloadHeaders({ mime: form.mime, size: form.bytes.length, name: shownName }));
    res.end(req.method === 'HEAD' ? undefined : form.bytes);
  }, { feature: 'documents', download: true });
}

module.exports = { register, publicItem, studentsOnly };
