'use strict';

/**
 * Attached files.
 *   Students attach filled-in forms to their own request (while it is sent or needs a fix): PDF or WebP picture.
 *   Staff attach the document the university issues: PDF only.
 *   Students download their own files and the documents staff issued; staff can download any.
 *   Each student may send at most SCX_UPLOAD_QUOTA_MB (default 200) in SCX_UPLOAD_QUOTA_HOURS (default 24) to
 *   requests that are not approved, cancelled ones included, so sending and cancelling cannot fill the disk.
 */

const crypto = require('node:crypto');
const { HttpError } = require('../lib/http');
const { cleanName, sha256, READABLE_MIME, downloadHeaders } = require('../lib/uploads');
const { checkUpload } = require('../lib/file-checks/pool');
const { clientIp } = require('../lib/security');
const { createUploadQuota } = require('../lib/upload-quota');
const approvals = require('../lib/approvals');

const MAX_FILES_PER_KIND = 5;
const MB = 1024 * 1024;
const positive = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);
// Students add files while the request is sent or waits for them; staff until it is approved or cancelled.
const STUDENT_CAN_ATTACH = ['submitted', 'attention'];
const STAFF_CAN_ATTACH = ['submitted', 'processing', 'attention'];

function publicFile(f) {
  return { id: f.id, name: f.name, kind: f.kind, size: f.size, mime: f.mime, createdAt: f.createdAt, sha256: f.sha256 || null };
}

/**
 * Checks the bytes for one purpose, saves them in the owner's folder, returns what to record.
 * owner: the account number whose folder it goes in; area: the request reference.
 */
async function storeUpload({ body, req, uploads, purpose, owner, area, checked = null }) {
  const type = checked || await checkUpload(body, purpose);
  const name = cleanName(req.headers['x-file-name'], type.ext);
  const storeId = await uploads.save(body, { owner, area, ext: type.ext });
  return { name, mime: type.mime, size: body.length, storeId, ext: type.ext, sha256: sha256(body) };
}

/**
 * Attaches a file to a request. It is stored in the folder of the student who owns the request.
 * statuses: the request statuses that still take files; `closed` is the error when it moved on meanwhile.
 */
async function attachFile({ db, uploads, req, body, request, user, kind, purpose, owner, statuses, closed, turn = (write) => write() }) {
  // Early answer before the bytes are stored; the database checks both again as it adds the record.
  const existing = (await db.listFiles([request.id])).filter((f) => f.kind === kind);
  if (existing.length >= MAX_FILES_PER_KIND) throw new HttpError(409, 'too_many_files');
  const checked = await checkUpload(body, purpose);
  return turn(() => keepFile({ db, uploads, req, body, request, user, kind, purpose, owner, statuses, closed, checked }));
}

async function keepFile({ db, uploads, req, body, request, user, kind, purpose, owner, statuses, closed, checked }) {
  const saved = await storeUpload({ body, req, uploads, purpose, owner, area: request.reference, checked });
  const file = {
    id: crypto.randomUUID(),
    requestId: request.id,
    ownerId: user.id,
    kind,
    name: saved.name,
    mime: saved.mime,
    size: saved.size,
    storeId: saved.storeId,
    sha256: saved.sha256,
    createdAt: new Date().toISOString(),
  };
  try {
    // Uploads at the same moment all pass the early count; this one is checked and saved as one step.
    await db.addFile(file, { max: MAX_FILES_PER_KIND, statuses });
  } catch (err) {
    await uploads.remove(saved.storeId); // no record, so no file left behind
    if (err.code === 'SCX_CONFLICT') throw new HttpError(409, err.field === 'files' ? 'too_many_files' : closed);
    throw err;
  }
  return file;
}

/** Sends a stored file after checking it is still exactly what was uploaded. */
async function sendStored(req, res, uploads, { storeId, sha256: expected, mime, name, inline = false }) {
  if (!READABLE_MIME.has(mime)) throw new HttpError(404, 'file_missing');
  const bytes = await uploads.read(storeId, expected);
  if (!bytes) throw new HttpError(404, 'file_missing');
  res.writeHead(200, downloadHeaders({ mime, size: bytes.length, name, inline }));
  res.end(req.method === 'HEAD' ? undefined : bytes);
}

async function bytesSent(db, userId, since) {
  const counted = (await db.listRequests(userId, {})).filter((r) => r.status !== 'approved');
  const files = counted.length ? await db.listFiles(counted.map((r) => r.id)) : [];
  return files
    .filter((f) => f.kind === 'student' && f.ownerId === userId && Date.parse(f.createdAt) >= since)
    .reduce((sum, f) => sum + (Number(f.size) || 0), 0);
}

function register(route, ctx) {
  const { db, uploads, access, settings, config } = ctx;
  const flow = approvals.attach(ctx).requests;
  const trustProxy = Boolean(config.app.server.trustProxy);
  const quota = positive(process.env.SCX_UPLOAD_QUOTA_MB, 200) * MB;
  const quotaWindow = positive(process.env.SCX_UPLOAD_QUOTA_HOURS, 24) * 3600 * 1000;
  const total = uploads.quota || createUploadQuota({ db, uploads });
  const assertQuota = async (user, size) => {
    if (await bytesSent(db, user.id, Date.now() - quotaWindow) + size > quota) throw new HttpError(413, 'upload_quota_full');
  };

  route('POST', '/api/requests/:id/files', async ({ req, res, user, params, body, purpose }) => {
    access.require(user, 'requests.own');
    const request = await db.getRequest(user.id, params.id);
    if (!request) throw new HttpError(404, 'not_found');
    if (!STUDENT_CAN_ATTACH.includes(request.status)) throw new HttpError(409, 'request_locked');
    const size = Buffer.isBuffer(body) ? body.length : 0;
    const file = await attachFile({
      db, uploads, req, body, request, user, kind: 'student', purpose, owner: user.studentId, statuses: STUDENT_CAN_ATTACH, closed: 'request_locked',
      turn: (write) => total.take(user, size, async () => {
        await assertQuota(user, size);
        return write();
      }),
    });
    if (request.status === 'submitted' || request.status === 'processing') await flow.quietly(request.id, user);
    res.statusCode = 201;
    return { file: publicFile(file) };
  }, {
    feature: 'requests',
    upload: 'student',
    early: async ({ user, size }) => {
      await assertQuota(user, size);
      await total.assertRoom(user, size);
    },
  });

  route('GET', '/api/files/:id', async ({ req, res, user, params }) => {
    const file = await db.getFile(params.id);
    const request = file ? await db.getRequestById(file.requestId) : null;
    // The owner, staff covering the student's faculty, or a teacher asked to sign. Same answer whether the file
    // does not exist or belongs to someone else.
    // Tagged teachers may open the student's files (not the documents the university issued).
    const allowed = request && (request.userId === user.id || access.inScope(user, request.student)
      || (file && file.kind === 'student' && access.isSignerOf(user, request)));
    if (!file || !allowed) throw new HttpError(404, 'not_found');
    await sendStored(req, res, uploads, file);
    // Someone else's document was opened (staff, teacher): keep a record of who, what and from where.
    if (request.userId !== user.id) {
      settings.audit({
        action: 'file_opened', name: `${request.reference}: ${file.name}`, by: user.id, byName: user.name, ip: clientIp(req, trustProxy),
      });
    }
    return undefined;
  }, { feature: 'requests', download: true });
}

module.exports = { register, publicFile, storeUpload, attachFile, sendStored, STAFF_CAN_ATTACH };
