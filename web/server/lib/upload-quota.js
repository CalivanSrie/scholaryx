// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const { HttpError } = require('./http');
const { createKeyedLock } = require('./keyed-lock');

const MB = 1024 * 1024;
const TOTAL_MB = 5120;
const TOTAL_FILES = 5000;
const PAGE = 1000;
const AT_ONCE = 32;
const PERSON = /^[A-Za-z0-9_-]{3,80}$/;
const STORED = /^[a-f0-9]{32}\.[a-z0-9]{2,5}$/;
const BY_NUMBER = ['record-photo', 'record-evidence', 'transfer-evidence', 'integrity-files', 'thesis'];
const BY_ID = [['step7', 'assist-evidence'], ['step7', 'absence-evidence'], ['step9', 'activities'], ['step9', 'scholarships'], ['step9', 'issues'], ['step9', 'fees']];

const positive = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);

async function eachAtOnce(list, fn) {
  for (let i = 0; i < list.length; i += AT_ONCE) await Promise.all(list.slice(i, i + AT_ONCE).map(fn));
}

async function addFolder(folder, sum) {
  const names = (await fsp.readdir(folder).catch((err) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  })).filter((n) => STORED.test(n) && !n.endsWith('.json'));
  await eachAtOnce(names, async (name) => {
    const stat = await fsp.stat(path.join(folder, name)).catch(() => null);
    if (!stat) return;
    sum.files += 1;
    sum.bytes += stat.size;
  });
}

function createUploadQuota({ db, uploads, env = process.env }) {
  const maxBytes = positive(env.SCX_UPLOAD_TOTAL_MB, TOTAL_MB) * MB;
  const maxFiles = Math.floor(positive(env.SCX_UPLOAD_TOTAL_FILES, TOTAL_FILES));
  const onePerPerson = createKeyedLock();

  async function sectionsOf(userId) {
    const ids = new Set();
    if (typeof db.listSectionEnrollments === 'function') for (const e of await db.listSectionEnrollments({ userId })) ids.add(e.sectionId);
    if (typeof db.listSections === 'function') for (const s of await db.listSections({ teacherId: userId, limit: PAGE })) ids.add(s.id);
    if (typeof db.listSubmissions === 'function') {
      for (let offset = 0; ; offset += PAGE) {
        const part = await db.listSubmissions({ userId, limit: PAGE, offset });
        for (const s of part) ids.add(s.sectionId);
        if (part.length < PAGE) break;
      }
    }
    return [...ids].filter((id) => typeof id === 'string' && id);
  }

  async function addRequests(user, sum) {
    if (typeof db.listRequests !== 'function') return;
    const requests = new Map((await db.listRequests(user.id, {})).map((r) => [r.id, r.status]));
    if (!requests.size) return;
    for (const f of await db.listFiles([...requests.keys()])) {
      if (f.kind !== 'student' || f.ownerId !== user.id) continue;
      if (requests.get(f.requestId) === 'cancelled' && !(f.storeId && typeof uploads.exists === 'function' && uploads.exists(f.storeId))) continue;
      sum.files += 1;
      sum.bytes += Number(f.size) || 0;
    }
  }

  async function usage(user) {
    const sum = { files: 0, bytes: 0 };
    if (uploads.dir && PERSON.test(String(user.studentId || ''))) {
      for (const area of BY_NUMBER) await addFolder(path.join(uploads.dir, String(user.studentId), area), sum);
    }
    if (uploads.dir && PERSON.test(String(user.id || ''))) {
      for (const area of BY_ID) await addFolder(path.join(uploads.dir, ...area, String(user.id)), sum);
      const base = path.join(uploads.dir, 'step8', 'assignments');
      await eachAtOnce(await sectionsOf(user.id), (id) => addFolder(path.join(base, Buffer.from(id, 'utf8').toString('base64url'), String(user.id)), sum));
    }
    await addRequests(user, sum);
    return sum;
  }

  async function assertRoom(user, size, { usageOf = usage } = {}) {
    const used = await usageOf(user);
    if (used.files + 1 > maxFiles || used.bytes + size > maxBytes) throw new HttpError(413, 'upload_total_full');
  }

  async function take(user, size, write, options) {
    const work = async () => {
      await assertRoom(user, size, options);
      return write();
    };
    return onePerPerson(String(user.id), () => (typeof db.withUploadTurn === 'function' ? db.withUploadTurn(String(user.id), work) : work()));
  }

  return { usage, assertRoom, take, maxBytes, maxFiles };
}

const sizeOf = (given) => (Buffer.isBuffer(given) ? given.length : Number(given) || 0);

function turnFor(uploads, user, given, options) {
  const quota = uploads && uploads.quota;
  return quota ? (write) => quota.take(user, sizeOf(given), write, options) : (write) => write();
}

module.exports = { createUploadQuota, turnFor };
