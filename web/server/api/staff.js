'use strict';

/**
 * Staff back office: handle students' requests, issue documents, manage announcements and the document list.
 * Open to role "staff" and "admin". Every change is written to the change history.
 */

const crypto = require('node:crypto');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { HttpError, str } = require('../lib/http');
const { withFiles, messageEntry, messageText, threadRoom, changeRequest, assigneeOf } = require('./requests');
const { publicItem } = require('./documents');
const { cleanFields } = require('../lib/form-fields');
const { sendCsv } = require('../lib/csv');
const { attachFile, STAFF_CAN_ATTACH } = require('./files');
const { formsDirFor, cleanName } = require('../lib/uploads');
const { checkUpload } = require('../lib/file-checks/pool');
const { createProof } = require('../lib/proof');
const approvals = require('../lib/approvals');
const { rejectUnknown, LANG } = require('../lib/admin-guard');
const { nameMissing, codes: langCodes, textMissing, pick, defaultLang, negotiate } = require('../lib/languages');
const { asText, cut } = require('../lib/text');
const { facultyNames } = require('../lib/org');
const AR = require('../lib/academics/rules');
const BR = require('../lib/bookings/rules');
const { createDictionaries } = require('../lib/landing-page');

const dictionaries = createDictionaries(path.join(__dirname, '..', '..', 'public'));
const REQUEST_COLUMNS = ['reference', 'document', 'studentId', 'studentName', 'faculty', 'status', 'createdAt', 'updatedAt', 'handledBy', 'note'];
const localTime = (value, zone) => {
  const at = Date.parse(value || '');
  return Number.isFinite(at) ? new Date(at + BR.offsetAt(at, zone)).toISOString().slice(0, 16).replace('T', ' ') : '';
};

const NEEDS_NOTE = new Set(['attention', 'rejected']);
const STATUSES = new Set(['submitted', 'processing', 'approved', 'attention', 'cancelled', 'rejected']);
const PAGE = 30; // requests per page in the staff list
const EXPORT_MAX = 5000;
// What staff can move a request to, from each status.
const NEXT = {
  submitted: ['processing', 'approved', 'attention', 'rejected'],
  processing: ['approved', 'attention', 'rejected'],
  attention: ['processing'],
  approved: [],
  cancelled: [],
};
const KINDS = new Set(['issued', 'form']);
const CATEGORY_MAX = 80;
const categoryText = (v) => cut(asText(v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim(), CATEGORY_MAX);

/** { th, en } text from a form. The required language must be filled when `required`. */
function bilingual(th, en, max, { required = false, field, settings = null }) {
  const value = {};
  const t = str(th, max);
  const e = str(en, max);
  if (t) value.th = t;
  if (e) value.en = e;
  if (required && textMissing(value, settings)) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = { [field]: 'required' };
    throw err;
  }
  return Object.keys(value).length ? value : null;
}

function register(route, ctx) {
  const { db, settings, config, uploads, access, mail, formsDir = '' } = ctx;
  const flow = approvals.attach(ctx).requests;
  const proof = createProof({ db, auth: ctx.auth, mail, audit: (u, req, entry) => settings.audit({ ...entry, by: u.id, byName: u.name }) });
  const templatesDir = formsDir || formsDirFor(config.root);
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const shown = (text) => pick(text, defaultLang(settings), settings);
  const requireContent = (user) => access.require(user, 'staff.content');
  /** Marks the staff member's own requests, which they may see but not handle. */
  const forStaff = async (user, list) => {
    const tree = access.tree();
    return (await withFiles(db, list, { staff: true })).map((r, i) => ({ ...r, ...(r.student ? { student: { ...r.student, facultyName: facultyNames(r.student, tree) } } : {}), own: list[i].userId === user.id }));
  };

  // ---------- Requests (only the faculties this staff account covers) ----------

  route('GET', '/api/staff/summary', async ({ user }) => {
    access.require(user, 'staff.requests');
    return { counts: await db.countRequestsByStatus({ orgUnits: access.scopeUnits(user, 'staff.requests') || undefined }), scope: user.staffFaculties || null };
  }, { feature: 'requests' });

  /** The list filters staff can use, read from the query string. */
  const listFilter = (user, query) => {
    const status = str(query.get('status'), 20);
    return {
      q: str(query.get('q'), 100),
      status: STATUSES.has(status) ? status : '',
      sort: query.get('sort') === 'oldest' ? 'oldest' : 'newest',
      orgUnits: access.scopeUnits(user, 'staff.requests') || undefined,
    };
  };
  const overdueDays = () => Math.max(1, Number((config.app.staff || {}).overdueDays) || 3);

  route('GET', '/api/staff/requests', async ({ user, query }) => {
    access.require(user, 'staff.requests');
    const filter = listFilter(user, query);
    const offset = Math.min(1e6, Math.max(0, Math.floor(Number(query.get('offset')) || 0)));
    // Checked again here, in case a custom database adapter ignores the faculty filter.
    const allowed = (r) => access.inScope(user, r.student);
    let page;
    let hasMore;
    if (query.get('mine') === '1') {
      // Who handles a request is in its history, so "mine" is picked from the most recent requests.
      const all = (await db.listAllRequests({ ...filter, limit: 2000 }))
        .filter((r) => allowed(r) && (assigneeOf(r.history) || {}).id === user.id);
      page = all.slice(offset, offset + PAGE);
      hasMore = all.length > offset + PAGE;
    } else {
      const got = await db.listAllRequests({ ...filter, limit: PAGE + 1, offset });
      hasMore = got.length > PAGE;
      page = got.slice(0, PAGE).filter(allowed);
    }
    return { requests: await forStaff(user, page), hasMore, nextOffset: offset + PAGE, overdueDays: overdueDays() };
  }, { feature: 'requests' });

  // The list as a spreadsheet (Excel / Google Sheets), with the filters on screen.
  route('GET', '/api/staff/requests.csv', async ({ req, user, query, res }) => {
    access.require(user, 'staff.requests');
    const list = (await db.listAllRequests({ ...listFilter(user, query), limit: EXPORT_MAX })).filter((r) => access.inScope(user, r.student));
    const lang = negotiate(req, settings, user);
    const words = dictionaries(lang);
    const zone = AR.settingsOf(settings).timezone;
    const tree = access.tree();
    const rows = list.map((r) => [
      r.reference, pick(r.item && r.item.title, lang, settings), r.student && r.student.studentId, r.student && r.student.name,
      r.student && pick(facultyNames(r.student, tree), lang, settings),
      words[`status.step.${r.status}`] || r.status, localTime(r.createdAt, zone), localTime(r.updatedAt, zone), (assigneeOf(r.history) || {}).name || '', r.note || '',
    ]);
    log(user, { action: 'requests_exported', name: String(rows.length) });
    const header = REQUEST_COLUMNS.map((key) => (words[`staff.csv.${key}`] || key).replace('{zone}', zone));
    sendCsv(res, `requests-${BR.dayOf(Date.now(), zone)}.csv`, header, rows);
  }, { feature: 'requests' });

  // "I'll handle this one" (or let it go): the latest entry says who handles it.
  route('POST', '/api/staff/requests/:id/assign', async ({ user, params, body }) => {
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    // Nobody handles a request that is approved or cancelled: it would only add a line to its history.
    if (r.status === 'approved' || r.status === 'cancelled' || r.status === 'rejected') throw new HttpError(409, 'request_closed');
    const take = body.to === 'me';
    const updated = await changeRequest(db, r.id, {
      status: r.status,
      from: r.status,
      entry: { type: 'assign', status: r.status, at: new Date().toISOString(), by: user.id, byName: user.name, to: take ? user.id : '', toName: take ? user.name : '' },
    }, 'try_again');
    log(user, { action: take ? 'request_assigned' : 'request_unassigned', name: r.reference });
    return { request: (await forStaff(user, [updated]))[0] };
  }, { feature: 'requests' });

  // A message to the student (a question, or what is happening).
  route('POST', '/api/staff/requests/:id/messages', async ({ user, params, body }) => {
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    if (r.status === 'cancelled') throw new HttpError(409, 'request_closed');
    const text = messageText(body);
    threadRoom(r);
    const updated = await changeRequest(db, r.id, { status: r.status, from: r.status, entry: messageEntry(r, user, 'staff', text) }, 'try_again');
    log(user, { action: 'request_message', name: r.reference });
    if (mail) mail.messageToStudent(updated, user);
    return { request: (await forStaff(user, [updated]))[0] };
  }, { feature: 'requests' });

  route('GET', '/api/staff/requests/:id', async ({ user, params }) => {
    const r = await db.getRequestById(params.id);
    access.requireRequest(user, r);
    return { request: (await forStaff(user, [r]))[0] };
  }, { feature: 'requests' });

  route('POST', '/api/staff/requests/:id/status', async ({ req, user, params, body }) => {
    let r = await db.getRequestById(params.id);
    access.requireRequest(user, r, { act: true });
    const status = str(body.status, 20);
    if (!(NEXT[r.status] || []).includes(status)) throw new HttpError(409, 'not_allowed_now');
    // Every teacher asked must have signed the files and answers as they are now.
    const note = str(body.note, 1000);
    if (status !== 'processing' && flow.on()) {
      if (NEEDS_NOTE.has(status) && !note) {
        const err = new HttpError(400, 'invalid_fields');
        err.fields = { note: 'required' };
        throw err;
      }
      const decided = await flow.staffDecides(r, user, { status, note, seen: str(body.version, 100), prove: () => proof.prove(req, user, body) });
      if (decided) return { request: (await forStaff(user, [decided]))[0] };
      r = await db.getRequestById(r.id);
    }
    if (status === 'approved') r = await flow.lockForApproval(r, user, str(body.version, 100));
    if (NEEDS_NOTE.has(status) && !note) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { note: 'required' };
      throw err;
    }
    // Only from the status checked above: a student who cancels at the same moment is not overruled.
    // An approval also needs the signer list checked above: a teacher tagged meanwhile has not signed yet.
    const updated = await changeRequest(db, r.id, {
      status,
      from: r.status,
      ...(status === 'approved' ? { signers: r.signers || [] } : {}),
      note: NEEDS_NOTE.has(status) ? note : '',
      entry: { status, at: new Date().toISOString(), by: user.id, byName: user.name, ...(note ? { note } : {}) },
    }, 'not_allowed_now');
    if (status === 'processing') await flow.quietly(r.id, user);
    log(user, { action: 'request_status', name: `${r.reference} → ${status}` });
    if (mail) mail.statusChanged(updated, status, status === 'attention' ? note : '', user);
    return { request: (await forStaff(user, [updated]))[0] };
  }, { feature: 'requests' });

  // The document the university issues (transcript, certificate…), for the student to download.
  route('POST', '/api/staff/requests/:id/files', async ({ req, res, user, params, body, purpose }) => {
    const request = await db.getRequestById(params.id);
    access.requireRequest(user, request, { act: true });
    // Nothing more is added once it is approved, or after the student cancelled it.
    if (request.status === 'approved' || request.status === 'cancelled' || request.status === 'rejected') throw new HttpError(409, 'request_closed');
    // The issued document goes in the student's folder, next to the files they sent.
    const file = await attachFile({
      db, uploads, req, body, request, user, kind: 'issued', purpose, owner: request.student && request.student.studentId, statuses: STAFF_CAN_ATTACH, closed: 'request_closed',
    });
    log(user, { action: 'request_file', name: `${request.reference}: ${file.name}` });
    res.statusCode = 201;
    return { request: (await forStaff(user, [await db.getRequestById(request.id)]))[0] };
  }, { feature: 'requests', upload: 'issued' });

  // ---------- Document list ----------

  async function itemFrom(body) {
    const kind = KINDS.has(body.kind) ? body.kind : 'issued';
    const categoryId = str(body.categoryId, 64);
    const categories = await db.listCategories();
    const category = categories.find((c) => c.id === categoryId);
    if (!category) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { categoryId: 'required' };
      throw err;
    }
    return {
      kind,
      categoryId,
      icon: category.icon || (kind === 'form' ? 'clipboard' : 'docs'),
      title: bilingual(body.titleTh, body.titleEn, 200, { required: true, field: 'title', settings }),
      description: bilingual(body.descriptionTh, body.descriptionEn, 500, { field: 'description' }),
      // Which teachers must sign before staff can approve (checked against the timetable).
      signing: body.needAdvisor === true || body.needCourse === true
        ? { advisor: body.needAdvisor === true, course: body.needCourse === true }
        : null,
      // Online form: the questions students answer on the web instead of filling in a file.
      fields: kind === 'form' ? cleanFields(body.fields, { settings }) : null,
    };
  }

  route('GET', '/api/staff/items', async ({ user }) => {
    requireContent(user);
    const items = await db.listItems({ sort: 'name', limit: 1000 });
    return { items: items.map(publicItem) };
  }, { feature: ['documents', 'requests'] });

  route('POST', '/api/staff/items', async ({ user, body, res }) => {
    requireContent(user);
    const item = { id: `doc-${crypto.randomBytes(6).toString('hex')}`, ...(await itemFrom(body)), uses: 0 };
    await db.createItem(item);
    log(user, { action: 'item_created', name: shown(item.title) });
    res.statusCode = 201;
    return { item: publicItem(item) };
  }, { feature: ['documents', 'requests'] });

  route('POST', '/api/staff/items/:id', async ({ user, params, body }) => {
    requireContent(user);
    const updated = await db.updateItem(params.id, await itemFrom(body));
    if (!updated) throw new HttpError(404, 'not_found');
    log(user, { action: 'item_updated', name: shown(updated.title) });
    return { item: publicItem(updated) };
  }, { feature: ['documents', 'requests'] });

  route('POST', '/api/staff/items/:id/delete', async ({ user, params }) => {
    requireContent(user);
    const item = await db.getItem(params.id);
    if (!item) throw new HttpError(404, 'not_found');
    try {
      await db.deleteItem(params.id);
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, 'item_in_use');
      throw err;
    }
    if (item.file && item.file.startsWith('tpl-')) await fsp.rm(path.join(templatesDir, path.basename(item.file)), { force: true });
    log(user, { action: 'item_deleted', name: shown(item.title) });
    return { ok: true };
  }, { feature: ['documents', 'requests'] });

  route('POST', '/api/staff/categories/:id', async ({ user, params, body }) => {
    requireContent(user);
    rejectUnknown(body, { name: LANG }, { code: 'invalid_fields', proof: false });
    const sent = body && body.name && typeof body.name === 'object' && !Array.isArray(body.name) ? body.name : null;
    const invalidName = () => {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { name: 'required' };
      return err;
    };
    if (!sent) throw invalidName();
    if (typeof db.updateCategory !== 'function') throw new HttpError(404, 'not_found');
    const current = (await db.listCategories()).find((c) => c.id === params.id);
    if (!current) throw new HttpError(404, 'not_found');
    const before = current.name && typeof current.name === 'object' ? current.name : {};
    const name = { ...before, ...Object.fromEntries(langCodes().filter((l) => sent[l] !== undefined).map((l) => [l, categoryText(sent[l])])) };
    if (nameMissing(name, settings)) throw invalidName();
    const updated = await db.updateCategory(current.id, { name });
    if (!updated) throw new HttpError(404, 'not_found');
    log(user, { action: 'category_updated', name: current.id });
    return { category: updated };
  }, { feature: ['documents', 'requests'] });

  // The blank form students download (PDF or Word).
  route('POST', '/api/staff/items/:id/file', async ({ req, user, params, body, purpose }) => {
    requireContent(user);
    const item = await db.getItem(params.id);
    if (!item) throw new HttpError(404, 'not_found');
    if (item.kind !== 'form') throw new HttpError(409, 'only_forms_have_files');
    // Blank forms live with the sample forms as tpl-<random>.<ext>, after the same checks as any upload.
    const type = await checkUpload(body, purpose);
    const shownName = cleanName(req.headers['x-file-name'], type.ext);
    const fileName = `tpl-${crypto.randomBytes(12).toString('hex')}.${type.ext}`;
    await fsp.mkdir(templatesDir, { recursive: true });
    await fsp.writeFile(path.join(templatesDir, fileName), body, { mode: 0o600, flag: 'wx' });
    const old = item.file;
    let updated;
    try {
      updated = await db.updateItem(item.id, { file: fileName, fileName: shownName });
    } catch (err) {
      await fsp.rm(path.join(templatesDir, fileName), { force: true });
      throw err;
    }
    if (old && old.startsWith('tpl-')) await fsp.rm(path.join(templatesDir, path.basename(old)), { force: true });
    log(user, { action: 'item_file', name: `${shown(item.title)}: ${shownName}` });
    return { item: publicItem(updated) };
  }, { feature: ['documents', 'requests'], upload: 'form' });
}

module.exports = { register, NEXT };
