'use strict';

const path = require('node:path');
const fsp = require('node:fs/promises');
const { HttpError, str } = require('../lib/http');
const { formsDirFor, inspect, downloadHeaders, POLICIES, TYPES } = require('../lib/uploads');

const KINDS = new Set(['issued', 'form']);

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

function register(route, { db, config, formsDir = '' }) {
  const filesDir = formsDir || formsDirFor(config.root);

  route('GET', '/api/categories', async () => ({ categories: await db.listCategories() }), { feature: ['documents', 'requests'] });

  route('GET', '/api/items', async ({ query }) => {
    const kind = str(query.get('kind'), 10);
    const sort = query.get('sort') === 'name' ? 'name' : 'popular';
    const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), 100);
    const items = await db.listItems({
      q: str(query.get('q'), 100),
      categoryId: str(query.get('category'), 64),
      kind: KINDS.has(kind) ? kind : '',
      sort,
      limit,
    });
    return { items: items.map(publicItem) };
  }, { feature: ['documents', 'requests'] });

  // Each form file is checked like an upload before it is first sent, and again whenever it changes on disk.
  const checked = new Map(); // file name → "size:modified time" that passed
  async function readForm(fileName) {
    const m = /^[A-Za-z0-9._-]+\.(pdf|docx)$/.exec(fileName);
    if (!m) return null;
    const full = path.join(filesDir, fileName);
    const stat = await fsp.stat(full).catch(() => null);
    if (!stat || !stat.isFile() || stat.size > POLICIES.form.maxBytes) return null;
    const bytes = await fsp.readFile(full);
    const stamp = `${bytes.length}:${stat.mtimeMs}`;
    if (checked.get(fileName) !== stamp) {
      try {
        if (inspect(bytes, 'form').ext !== m[1]) return null;
      } catch (err) {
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

module.exports = { register, publicItem };
