'use strict';

/**
 * Uploaded files: each upload has a purpose, and each purpose accepts only the file types it needs.
 * The type is found from the file's content (never its name), then the content is checked in depth
 * (server/lib/file-checks/). Pictures are accepted only as WebP: the browser converts photos to WebP
 * before sending, so the original photo (with its location and camera details) never leaves the device.
 *
 * Files are saved outside public/ under a random id with no extension, so nothing uploaded can ever
 * run or be served as a page. A SHA-256 of the bytes is kept, and checked again on every download.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkWebp } = require('./file-checks/webp');
const { checkPdf } = require('./file-checks/pdf');
const { checkDocx } = require('./file-checks/docx');
const { checkWebm } = require('./file-checks/webm');
const { checkXlsx } = require('./imports/xlsx');
const { HttpError } = require('./http');
const { asText, cut, encode } = require('./text');
const vault = require('./vault');
const { TMP_SUFFIX, sealFileInPlace, dropLeftBehind } = require('./seal-in-place');

const MB = 1024 * 1024;

const TYPES = {
  pdf: {
    mime: 'application/pdf',
    ext: 'pdf',
    looksLike: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
    check: (b) => checkPdf(b),
  },
  webp: {
    mime: 'image/webp',
    ext: 'webp',
    looksLike: (b) => b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
    check: (b, policy) => checkWebp(b, { maxSide: policy.maxSide }),
  },
  webm: {
    mime: 'video/webm',
    ext: 'webm',
    looksLike: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3,
    check: (b) => checkWebm(b),
  },
  csv: {
    // A timetable export: UTF-8 text with commas, no control characters or NUL bytes.
    mime: 'text/csv',
    ext: 'csv',
    looksLike: (b) => {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(b);
        const firstLine = text.split(/\r?\n/, 1)[0];
        return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) && firstLine.includes(',');
      } catch {
        return false;
      }
    },
    check: () => ({ ok: true }),
  },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: 'docx',
    looksLike: (b) => b.length > 4 && b.readUInt32LE(0) === 0x04034b50,
    check: (b) => checkDocx(b),
  },
  xlsx: {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
    looksLike: (b) => b.length > 4 && b.readUInt32LE(0) === 0x04034b50,
    check: (b) => checkXlsx(b),
  },
};

/** What each kind of upload accepts. Anything else is refused. */
const POLICIES = {
  // A student's filled-in form or supporting document (scan as PDF, or a photo converted to WebP).
  student: { types: ['pdf', 'webp'], maxBytes: 10 * MB, maxSide: 4096 },
  // The document the university issues: always a PDF.
  issued: { types: ['pdf'], maxBytes: 10 * MB },
  // A blank form for students to download and fill in.
  form: { types: ['pdf', 'docx'], maxBytes: 10 * MB },
  // Profile picture: a small square WebP.
  avatar: { types: ['webp'], maxBytes: 2 * MB, maxSide: 1024 },
  recordPhoto: { types: ['webp'], maxBytes: 4 * MB, maxSide: 1600 },
  // Front page banner (admin only): a wide WebP made in the browser.
  banner: { types: ['webp'], maxBytes: 3 * MB, maxSide: 2560 },
  // Public university pages (/edu/…): pictures as WebP made in the browser, clips as WebM only.
  siteImage: { types: ['webp'], maxBytes: 5 * MB, maxSide: 4096 },
  siteVideo: { types: ['webm'], maxBytes: 100 * MB },
  // A PDF offered for download under a post (an announcement, a list of names).
  siteFile: { types: ['pdf'], maxBytes: 20 * MB },
  thesisFile: { types: ['pdf'], maxBytes: 50 * MB },
  // Timetable files from the registration system (admin only).
  csv: { types: ['csv'], maxBytes: 8 * MB },
  import: { types: ['xlsx', 'csv'], maxBytes: 5 * MB },
  submission: { types: ['pdf', 'docx', 'webp'], maxBytes: 20 * MB, maxSide: 4096 },
  issuePhoto: { types: ['webp'], maxBytes: 5 * MB, maxSide: 2560 },
};

/** The largest body any upload route reads. Each route then applies its own, smaller limit. */
const MAX_BYTES = Math.max(...Object.values(POLICIES).map((p) => p.maxBytes));

/** Types that may be downloaded. Older PNG/JPEG attachments stay downloadable but are no longer accepted. */
const READABLE_MIME = new Set([...['pdf', 'webp', 'docx'].map((k) => TYPES[k].mime), 'image/png', 'image/jpeg']);

const REASON_CODES = {
  active_content: 'file_unsafe',
  outside_link: 'file_unsafe',
  odd_object_stream: 'file_unsafe',
  unsupported_packing: 'file_unsafe',
  extra_features: 'file_unsafe',
  extra_chunks: 'file_unsafe',
  bad_path: 'file_unsafe',
  duplicate_entry: 'file_unsafe',
  data_after_end: 'file_unsafe',
  too_complex: 'file_unsafe',
  locked: 'file_locked',
  too_large: 'image_too_large',
  not_webm: 'file_type_not_allowed',
  unsupported_codec: 'video_codec_not_allowed',
  no_video: 'video_codec_not_allowed',
};

/** A refused upload. `detail` says which check failed (shown to the uploader, logged nowhere else). */
class UploadRejected extends HttpError {
  constructor(status, code, reason) {
    super(status, code);
    if (reason) this.detail = reason;
  }
}

/**
 * Finds the real type and checks the content in depth for one purpose.
 * @returns {{ mime, ext, width?, height? }}
 * @throws {UploadRejected}
 */
function inspect(buf, purpose) {
  const policy = POLICIES[purpose];
  if (!policy) throw new Error(`unknown upload purpose: ${purpose}`);
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new UploadRejected(400, 'empty_file');
  if (buf.length > policy.maxBytes) throw new UploadRejected(413, 'file_too_large');
  const key = policy.types.find((k) => TYPES[k].looksLike(buf));
  if (!key) throw new UploadRejected(415, 'file_type_not_allowed');
  const type = TYPES[key];
  const result = type.check(buf, policy);
  if (!result.ok) throw new UploadRejected(422, REASON_CODES[result.reason] || 'file_broken', result.reason);
  return { mime: type.mime, ext: type.ext, ...(result.details ? { details: true } : {}), ...(result.width ? { width: result.width, height: result.height } : {}) };
}

// Characters that can disguise a name: control characters, right-to-left overrides
// ("photo‮fdp.exe" shows as "photo exe.pdf"), zero-width characters and Windows-reserved symbols.
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f­؜ᅟᅠ᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￰-￿<>:"/\\|?*]/g;

// Extensions that run or render as code. A name carrying one anywhere ("photo.jpg.json.js", "cv.html.pdf")
// is refused outright, whatever the content is: the content check already stops scripts, this also stops
// names meant to trick a person or another program later.
const UNSAFE_NAME = /\.(m?js|cjs|jsx|tsx?|html?|xhtml|shtml|svgz?|xml|xsl|json|php\d?|phtml|phar|aspx?|jsp|cgi|exe|dll|bat|cmd|com|msi|msp|scr|cpl|ps1|psm1|vbs|vbe|wsf|wsh|hta|sh|bash|zsh|py|pyc|pl|rb|jar|class|apk|app|lnk|url|reg|inf|swf|iso|img)(?=\.|\s*$)/i;

function decodeName(raw) {
  try {
    return decodeURIComponent(String(raw || ''));
  } catch {
    return String(raw || '');
  }
}

/** True when the sent file name carries a code extension anywhere (see UNSAFE_NAME). */
function isUnsafeName(raw) {
  return UNSAFE_NAME.test(decodeName(raw).normalize('NFC').replace(HIDDEN_CHARS, ''));
}

/**
 * A display name with no folders, hidden characters or odd symbols, ending in the real extension.
 * Every extension the sender stacked up is dropped ("scan.jpg.pdf" → "scan.pdf") and dots left inside
 * the name become dashes, so the only extension in the name is the one the content really has.
 */
function cleanName(raw, ext) {
  const name = cut(decodeName(raw).normalize('NFC').split(/[\\/]/).pop()
    .replace(HIDDEN_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim(), 120);
  const base = name
    .replace(/(\.[A-Za-z0-9]{1,10})+$/, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/\.+/g, '-') || 'file';
  return `${base}.${ext}`;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * File storage, one folder per person (their account number), so each person's files sit together:
 *
 *   <upload folder>/
 *     64000001/
 *       profile/<random>.webp              the profile picture (only ever the current one)
 *       requests/SCX-1A2B3C4D/<random>.pdf files of one request: sent by the student, issued by staff
 *
 * A storeId is that path relative to the upload folder. Names are random (cannot be guessed), and
 * every part is checked against a strict pattern before use, so a storeId can never point elsewhere.
 * Files from before this layout were stored as a bare 32-character id; they stay readable until
 * `npm run uploads:organize` moves them.
 */
const OWNER = /^[A-Za-z0-9-]{3,32}$/;
const REFERENCE = /^SCX-[A-Z0-9]{4,16}$/;
const EXTS = new Set(['pdf', 'webp', 'docx', 'png', 'jpg']);
const STORE_ID = /^([A-Za-z0-9-]{3,32})\/(profile|record-photo|requests\/SCX-[A-Z0-9]{4,16})\/([a-f0-9]{32})\.(pdf|webp|docx|png|jpg)$/;
const LEGACY_ID = /^[a-f0-9]{32}$/;
const RECORD_PHOTO_AREA = 'record-photo';

function createFileStore(dir) {
  const root = path.resolve(dir);
  const fullPath = (id) => {
    const s = String(id);
    if (!STORE_ID.test(s) && !LEGACY_ID.test(s)) throw new Error('bad file id');
    const full = path.resolve(root, ...s.split('/'));
    if (!full.startsWith(root + path.sep)) throw new Error('bad file id');
    return full;
  };
  /** The folder for one person and one area ('profile' or a request reference). */
  const areaPath = (owner, area) => {
    if (!OWNER.test(String(owner))) throw new Error('bad owner');
    if (area === 'profile' || area === RECORD_PHOTO_AREA) return `${owner}/${area}`;
    if (REFERENCE.test(String(area))) return `${owner}/requests/${area}`;
    throw new Error('bad area');
  };

  return {
    dir: root,
    /**
     * Saves bytes for one person. area: 'profile' or the request reference (SCX-…). ext: the real type.
     * @returns {Promise<string>} the storeId
     */
    async save(buffer, { owner, area, ext }) {
      if (!EXTS.has(ext)) throw new Error('bad extension');
      const folder = areaPath(owner, area);
      await fsp.mkdir(path.join(root, ...folder.split('/')), { recursive: true, mode: 0o700 });
      const id = `${folder}/${crypto.randomBytes(16).toString('hex')}.${ext}`;
      // Encrypted on disk (AES-256-GCM, key SCX_FILES_KEY in the private secrets).
      const sealed = vault.seal('files', buffer);
      if (area === RECORD_PHOTO_AREA && !vault.isSealed(sealed)) throw new HttpError(503, 'storage_key_missing');
      try {
        await fsp.writeFile(fullPath(id), sealed, { mode: 0o600, flag: 'wx' });
      } catch (err) {
        if (err.code !== 'EEXIST') await fsp.rm(fullPath(id), { force: true }).catch(() => {});
        throw err;
      }
      return id;
    },
    path: fullPath,
    exists: (id) => fs.existsSync(fullPath(id)),
    /** The stored bytes, or null if missing or (when a hash is given) changed since upload. */
    async read(id, expectedSha256) {
      const raw = await fsp.readFile(fullPath(id)).catch(() => null);
      if (!raw) return null;
      let buf;
      try {
        buf = vault.open('files', raw); // files from before encryption are returned as they are
      } catch {
        console.error(`[uploads] stored file ${id} could not be decrypted (changed, or the key is wrong); not sending it`);
        return null;
      }
      if (expectedSha256 && sha256(buf) !== expectedSha256) {
        console.error(`[uploads] stored file ${id} does not match its recorded fingerprint; not sending it`);
        return null;
      }
      return buf;
    },
    async remove(id) {
      if (!id) return;
      await fsp.rm(fullPath(id), { force: true });
    },
    /**
     * Deletes every file in one person's area except `keep` (a storeId). Used so a profile folder
     * only ever holds the current picture, even after an interrupted upload.
     * @returns {Promise<number>} how many files were deleted
     */
    async clearArea(owner, area, keep = '') {
      const folder = areaPath(owner, area);
      const full = path.join(root, ...folder.split('/'));
      const names = await fsp.readdir(full).catch(() => []);
      let removed = 0;
      for (const name of names) {
        if (`${folder}/${name}` === keep) continue;
        await fsp.rm(path.join(full, name), { force: true, recursive: false }).catch(() => {});
        removed += 1;
      }
      if (!keep && names.length === removed) await fsp.rmdir(full).catch(() => {}); // leave no empty folder behind
      return removed;
    },
    /** Moves a file stored before this layout into its person's folder. Returns the new storeId. */
    async adopt(legacyId, { owner, area, ext }) {
      if (!LEGACY_ID.test(String(legacyId))) throw new Error('not a legacy id');
      const folder = areaPath(owner, area);
      await fsp.mkdir(path.join(root, ...folder.split('/')), { recursive: true, mode: 0o700 });
      const id = `${folder}/${crypto.randomBytes(16).toString('hex')}.${ext}`;
      await fsp.rename(fullPath(legacyId), fullPath(id));
      return id;
    },
    isLegacy: (id) => LEGACY_ID.test(String(id)),
    /** Encrypts a file stored before encryption, in place. Returns true if it changed. */
    async encryptInPlace(id) {
      return (await sealFileInPlace(fullPath(id), { kind: 'files' })) === 'sealed';
    },
    async sealOlder({ live = false, dry = false, stopped = () => false } = {}) {
      const out = { sealed: 0, already: 0, problems: [] };
      const entriesOf = async (...parts) => {
        try {
          return await fsp.readdir(path.join(root, ...parts), { withFileTypes: true });
        } catch (err) {
          if (err.code === 'ENOENT') return [];
          throw err;
        }
      };
      const lookIn = async (entries, ...parts) => {
        for (const e of entries) {
          if (stopped() || !e.isFile()) continue;
          const id = [...parts, e.name].join('/');
          if (e.name.endsWith(TMP_SUFFIX)) {
            await dropLeftBehind(path.join(root, ...parts, e.name), { live, dry });
            continue;
          }
          if (!STORE_ID.test(id) && !LEGACY_ID.test(id)) continue;
          try {
            const done = await sealFileInPlace(fullPath(id), { kind: 'files', live, dry });
            if (done === 'refused') out.problems.push({ file: id, reason: 'it is damaged' });
            else if (done === 'plain') out.problems.push({ file: id, reason: 'not encrypted' });
            else if (done === 'sealed' || done === 'already') out[done] += 1;
          } catch (err) {
            out.problems.push({ file: id, reason: err.code || err.message });
          }
        }
      };
      const top = await entriesOf();
      await lookIn(top);
      for (const person of top) {
        if (stopped()) break;
        if (!person.isDirectory() || !OWNER.test(person.name)) continue;
        for (const area of ['profile', RECORD_PHOTO_AREA]) await lookIn(await entriesOf(person.name, area), person.name, area);
        for (const r of await entriesOf(person.name, 'requests')) {
          if (r.isDirectory() && REFERENCE.test(r.name)) await lookIn(await entriesOf(person.name, 'requests', r.name), person.name, 'requests', r.name);
        }
      }
      return out;
    },
    /** Bare-id files still in the top folder (from before the per-person layout). */
    async legacyFiles() {
      return (await fsp.readdir(root).catch(() => [])).filter((n) => LEGACY_ID.test(n));
    },
  };
}

async function dropCancelledFiles(db, uploads) {
  const files = typeof db.listCancelledFiles === 'function'
    ? await db.listCancelledFiles()
    : await db.listFiles((await db.listAllRequests({ status: 'cancelled', limit: 1000000 })).filter((r) => r.status === 'cancelled').map((r) => r.id));
  let removed = 0;
  for (const f of files) {
    if (f.kind !== 'student' || !f.storeId) continue;
    try {
      if (!uploads.exists(f.storeId)) continue;
      await uploads.remove(f.storeId);
      removed += 1;
    } catch (err) {
      console.warn(`[uploads] could not delete ${f.storeId}: ${err.message}`);
    }
  }
  return removed;
}

/** Folder of blank forms students download (default data/files; move with SCX_FORMS_DIR). */
const formsDirFor = (root) => path.resolve(process.env.SCX_FORMS_DIR || path.join(root, 'data', 'files'));

/** Headers for sending a stored file: never shown as a page, never run, not cached, not embeddable elsewhere. */
function downloadHeaders({ mime, size, name, inline = false }) {
  const shown = asText(name);
  const ascii = shown.replace(/[^A-Za-z0-9._-]/g, '_');
  return {
    'Content-Type': mime,
    'Content-Length': size,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encode(shown).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Download-Options': 'noopen',
    'Cache-Control': 'private, no-store',
  };
}

module.exports = {
  MAX_BYTES, POLICIES, TYPES, READABLE_MIME, UploadRejected,
  inspect, cleanName, isUnsafeName, sha256, createFileStore, dropCancelledFiles, formsDirFor, downloadHeaders,
};
