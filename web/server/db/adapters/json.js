'use strict';

/**
 * File-based adapter for trying Scholaryx out. One process only, small data only.
 * Use postgres (or your own adapter) for real deployments.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { hashPassword } = require('../../lib/password');
const { buildSeedRequest } = require('../seed-helpers');
const { isDeepStrictEqual } = require('node:util');
const { userExpectation } = require('../user-expectation');
const { freshRightIds, nextRightIds, keepConfirmed } = require('../grant-marks');
const L = require('../../lib/academics/legacy');
const { useOf } = require('./section-use-json');
const { historyRow } = require('./registration-json');
// Comparisons shared with the postgres adapter: faculty names as access checks compare them, document order.
const { facultyKey, uniqueFaculties, compareByName, compareByUse, newestWrittenFirst } = require('../ordering');

const ACTIVE = new Set(['submitted', 'processing']);

function norm(s) {
  return String(s || '').trim().toLowerCase();
}

function textOf(multi) {
  if (!multi) return '';
  if (typeof multi === 'string') return multi;
  return Object.values(multi).join(' ');
}

async function buildFromSeed(seedFile) {
  const seed = JSON.parse(await fsp.readFile(seedFile, 'utf8'));
  const now = Date.now();
  const users = await Promise.all((seed.users || []).map(async (u) => {
    const { password, ...rest } = u;
    return { ...rest, passwordHash: await hashPassword(password), createdAt: new Date(now).toISOString() };
  }));
  const announcements = (seed.announcements || []).map((a) => ({
    ...a,
    publishedAt: new Date(now - (a.daysAgo || 0) * 864e5).toISOString(),
  }));
  announcements.forEach((a) => delete a.daysAgo);
  const requests = (seed.requests || []).map((r) => buildSeedRequest(r, now));
  return {
    version: 1,
    users,
    categories: seed.categories || [],
    timetable: seed.timetable || { terms: {} },
    items: seed.items || [],
    announcements,
    requests,
  };
}

module.exports = async function createJsonAdapter(options, { root }) {
  const file = path.resolve(root, options.file || 'data/db.json');
  const seedFile = path.resolve(root, options.seed || 'data/seed.json');

  let writing = Promise.resolve();
  let closed = false;
  const deferred = process.env.SCX_JSON_DEFER === '1';
  let pending = false;
  const flushDeferred = () => {
    if (!pending) return;
    pending = false;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  };
  if (deferred) process.once('exit', flushDeferred);
  function write() {
    if (closed) return Promise.reject(new Error('the json database is closed'));
    if (deferred) {
      pending = true;
      return writing;
    }
    writing = writing.catch(() => {}).then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      try {
        await fsp.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
        await fsp.chmod(tmp, 0o600);
        await fsp.rename(tmp, file);
      } catch (err) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    });
    return writing;
  }

  let data;
  const { persist, saveTogether } = require('./together-json')({ write, casesOf: () => data.cases, conflict: (field) => new (require('..').ConflictError)(field) });
  let createdFromSeed = false;
  if (fs.existsSync(file)) {
    if (fs.statSync(file).mode & 0o077) await fsp.chmod(file, 0o600).catch(() => {});
    data = JSON.parse(await fsp.readFile(file, 'utf8'));
  } else {
    createdFromSeed = true;
    data = await buildFromSeed(seedFile);
    await persist();
    console.log(`[db:json] created ${path.relative(root, file)} from seed`);
  }

  data.passkeys = data.passkeys || []; // databases created before passkeys existed
  data.signIns = data.signIns || [];
  data.recordPhotos = data.recordPhotos || [];
  data.files = data.files || []; // databases created before attachments existed
  data.timetable = data.timetable || { terms: {} }; // class timetable by term (server/lib/timetable.js)
  data.messages = data.messages || []; // messages from /contact, /qa and /feedback (server/lib/messages.js)
  data.orgUnits = data.orgUnits || [];
  data.roles = data.roles || [];
  data.workflowFlows = data.workflowFlows || [];
  data.cases = data.cases || [];
  data.delegations = data.delegations || [];
  data.academics = data.academics || {};
  for (const key of ['terms', 'events', 'courses', 'curricula', 'sections', 'enrollments']) data.academics[key] = data.academics[key] || [];
  const A = data.academics;
  data.docTemplates = data.docTemplates || [];
  data.issuedDocuments = data.issuedDocuments || [];
  data.studentRecords = data.studentRecords || [];
  data.recordChanges = data.recordChanges || [];
  data.recordHistory = data.recordHistory || [];
  data.recordViews = data.recordViews || [];
  data.protectedHolds = data.protectedHolds || [];

  const copyRoles = (list) => list.map((a) => ({ roleId: a.roleId, scopeUnitId: a.scopeUnitId === undefined ? null : a.scopeUnitId }));
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const ROLE_FIELDS = ['name', 'permissions', 'requireTwoFactor', 'idleMinutes'];
  const UNIT_FIELDS = ['parentId', 'code', 'name', 'subtype', 'siteCode', 'active', 'sort'];
  const CASE_FIELDS = ['title', 'payload', 'context', 'version', 'status', 'round', 'steps', 'history', 'participants', 'unitId'];
  const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
  const RECORD_PHOTO_FIELDS = ['status', 'storeId', 'avatarStoreId', 'caseId', 'decidedAt', 'decidedBy'];
  const RECORD_PHOTO_EMPTY = { kind: 'photo', status: 'pending', storeId: '', sha256: '', size: 0, width: 0, height: 0, avatarStoreId: '', avatarSha256: '', avatarSize: 0, crop: null, caseId: '', decidedAt: null, decidedBy: '' };
  const laterThan = (iso) => new Date(Math.max(Date.now(), (Date.parse(iso) || 0) + 1)).toISOString();
  const waitsFor = (c, ids) => c.status === 'pending' && (c.steps || []).some((s) => s.status === 'active' && (s.assignees || []).some((id) => ids.includes(id)));

  const messageMatches = ({ kind, status, published } = {}) => (m) => (!kind || m.kind === kind)
    && (!status || m.status === status) && (published === undefined || m.published === Boolean(published));
  const MESSAGE_FIELDS = ['status', 'answer', 'answeredBy', 'answeredAt', 'published'];
  const messageSenderOld = (before) => (m) => ['answered', 'closed'].includes(m.status) && Date.parse(m.answeredAt || m.createdAt) < Date.parse(before)
    && Boolean(m.name || m.email || m.phone || m.ipHash);

  function withUser(r) {
    const u = data.users.find((x) => x.id === r.userId);
    return { ...withItem(r), student: u ? { id: u.id, name: u.name, studentId: u.studentId, email: u.email, faculty: u.faculty || '', orgUnitId: u.orgUnitId || null, lang: u.lang || null } : null };
  }

  function dropSections(gone) {
    A.sections = A.sections.filter((s) => !gone.has(s.id));
    A.enrollments = A.enrollments.filter((e) => !gone.has(e.sectionId));
    for (const name of ['seatHolds', 'sectionLinks', 'attendancePlans']) data[name] = (data[name] || []).filter((x) => !gone.has(x.sectionId));
  }

  function putCase(c, undo = []) {
    const { ConflictError } = require('..');
    if (data.cases.some((x) => x.id === c.id)) throw new ConflictError('id');
    if (c.reference && data.cases.some((x) => x.reference === c.reference)) throw new ConflictError('reference');
    const at = c.createdAt || new Date().toISOString();
    const stored = { ...copy(c), createdAt: at, updatedAt: c.updatedAt || at };
    data.cases.push(stored);
    undo.push(() => { data.cases = data.cases.filter((x) => x !== stored); });
    return copy(stored);
  }

  const itemById = (id) => data.items.find((i) => i.id === id) || null;

  function withItem(r) {
    const item = itemById(r.itemId);
    return {
      ...r,
      item: item ? { id: item.id, kind: item.kind, title: item.title, icon: item.icon || null } : null,
    };
  }

  const adapter = {
    name: 'json',
    file,
    close: () => {
      closed = true;
      flushDeferred();
      return writing;
    },
    createdFromSeed,

    async findUserByLogin(identifier) {
      const id = norm(identifier);
      return data.users.find((u) => norm(u.studentId) === id || norm(u.email) === id) || null;
    },

    async findUsersByStudentIds(ids) {
      const wanted = new Set((Array.isArray(ids) ? ids : []).map(norm).filter(Boolean));
      return wanted.size ? data.users.filter((u) => wanted.has(norm(u.studentId))) : [];
    },

    async findUserById(id) {
      return data.users.find((u) => u.id === id) || null;
    },

    /** The account a university sign-in identity is bound to (server/api/sso.js), or null. */
    async findUserBySsoSubject(subject) {
      return (subject && data.users.find((u) => u.ssoSubject === subject)) || null;
    },

    /** Sets (or clears, with null) the profile picture. Returns the previous one so its file can be removed. */
    async setUserAvatar(userId, avatar) {
      const u = data.users.find((x) => x.id === userId);
      if (!u) return null;
      const previous = u.avatar || null;
      if (avatar) u.avatar = { ...avatar };
      else delete u.avatar;
      await persist();
      return previous;
    },

    async createRecordPhoto(row) {
      const { ConflictError } = require('..');
      if (row.status === 'pending' && data.recordPhotos.some((p) => p.userId === row.userId && p.status === 'pending')) throw new ConflictError('pending');
      const made = { ...RECORD_PHOTO_EMPTY, ...copy(row), id: row.id || crypto.randomUUID(), createdAt: row.createdAt || new Date().toISOString() };
      data.recordPhotos.push(made);
      await persist();
      return copy(made);
    },

    async getRecordPhoto(id) {
      const p = data.recordPhotos.find((x) => x.id === id);
      return p ? copy(p) : null;
    },

    async listRecordPhotos(userId, { status = null } = {}) {
      const wanted = asList(status);
      return data.recordPhotos
        .filter((p) => p.userId === userId && (!wanted || wanted.includes(p.status)))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
        .map(copy);
    },

    async updateRecordPhoto(id, patch, { fromStatus = null } = {}) {
      const p = data.recordPhotos.find((x) => x.id === id);
      if (!p || (fromStatus && p.status !== fromStatus)) return null;
      for (const k of RECORD_PHOTO_FIELDS) if (patch[k] !== undefined) p[k] = patch[k];
      await persist();
      return copy(p);
    },

    async createUser({ studentId, email, name, faculty, facultyEn = '', passwordHash, role = 'student', staffFaculties = null, mustChangePassword = false, teaching = null, signedUp = false, ssoSubject = null, orgUnitId = null, roles = null, directoryId = null, withheld = null }) {
      const { ConflictError } = require('..');
      if (data.users.some((u) => norm(u.studentId) === norm(studentId))) throw new ConflictError('studentId');
      if (data.users.some((u) => norm(u.email) === norm(email))) throw new ConflictError('email');
      if (ssoSubject && data.users.some((u) => u.ssoSubject === ssoSubject)) throw new ConflictError('ssoSubject');
      if (directoryId && data.users.some((u) => u.directoryId === directoryId)) throw new ConflictError('directoryId');
      const user = {
        id: crypto.randomUUID(),
        studentId,
        email,
        name,
        faculty: faculty || '',
        ...(facultyEn ? { facultyEn: String(facultyEn) } : {}),
        role,
        passwordHash,
        active: true,
        staffFaculties: Array.isArray(staffFaculties) ? [...staffFaculties] : null,
        mustChangePassword: Boolean(mustChangePassword),
        ...(teaching ? { teaching: JSON.parse(JSON.stringify(teaching)) } : {}),
        ...(signedUp ? { signedUp: true } : {}), // made by the person on the self sign-up page of older versions
        ...(ssoSubject ? { ssoSubject } : {}),
        ...(directoryId ? { directoryId } : {}),
        ...(orgUnitId ? { orgUnitId } : {}),
        ...(Array.isArray(roles) ? { roles: copyRoles(roles) } : {}),
        ...(Array.isArray(withheld) && withheld.length ? { withheld: JSON.parse(JSON.stringify(withheld)) } : {}),
        createdAt: new Date().toISOString(),
      };
      data.users.push(user);
      await persist();
      return user;
    },

    // ----- Account management (admin) -----

    async listUsers({ q = '', role = '', active, limit = 200, roleId = '', roleScopeUnitIds, orgUnitId, orgUnitIds, ids, advisorId = '', advisorRecords = '', nameOrNumber = false, strict = false } = {}) {
      const needle = norm(q);
      const words = String(q || '').normalize('NFC').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 2);
      const exact = String(q || '').normalize('NFC').trim().toLowerCase();
      const named = (u) => {
        const parts = String(u.name || '').normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean);
        return parts.length > 0 && parts[0].startsWith(words[0]) && (!words[1] || parts.slice(1).some((p) => p.startsWith(words[1])));
      };
      const found = (u) => String(u.studentId || '').toLowerCase() === exact || String(u.email || '').toLowerCase() === exact || named(u);
      const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null;
      const units = Array.isArray(orgUnitIds) ? new Set(orgUnitIds.map(String)) : null;
      const scopes = roleId && Array.isArray(roleScopeUnitIds) ? new Set(roleScopeUnitIds.map(String)) : null;
      return data.users
        .filter((u) => !wanted || wanted.has(u.id))
        .filter((u) => !units || units.has(u.orgUnitId))
        .filter((u) => !advisorId || u.advisorId === advisorId)
        .filter((u) => !advisorRecords || u.advisorRecords === advisorRecords)
        .filter((u) => !role || u.role === role)
        .filter((u) => !roleId || (u.roles || []).some((a) => a.roleId === roleId && (!scopes || a.scopeUnitId === null || a.scopeUnitId === undefined || scopes.has(a.scopeUnitId))))
        .filter((u) => orgUnitId === undefined || (orgUnitId === null ? !u.orgUnitId : u.orgUnitId === orgUnitId))
        .filter((u) => active === undefined || (u.active !== false) === active)
        .filter((u) => !needle || !strict || found(u))
        .filter((u) => !needle || strict || (nameOrNumber ? norm(u.name).includes(needle) || norm(u.studentId).includes(needle) : norm(`${u.name} ${u.studentId} ${u.email} ${u.faculty || ''}`).includes(needle)))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'th'))
        .slice(0, limit);
    },

    async searchTeachers({ text, anchor = 'none', limit = 25 } = {}) {
      const needle = String(text || '').normalize('NFC').toLowerCase();
      if (!needle) return [];
      const teaching = new Set(A.sections.flatMap((s) => s.teacherIds));
      const match = (name) => {
        const n = String(name || '').normalize('NFC').toLowerCase();
        return anchor === 'start' ? n.startsWith(needle) : anchor === 'end' ? n.endsWith(needle) : n.includes(needle);
      };
      return data.users
        .filter((u) => u.active !== false && teaching.has(u.id) && match(u.name))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'th'))
        .slice(0, limit)
        .map((u) => ({ id: u.id, name: u.name, faculty: u.faculty || '', orgUnitId: u.orgUnitId || null }));
    },

    async updateUser(id, patch, { expect = null } = {}) {
      const { ConflictError } = require('..');
      const only = userExpectation(expect);
      const u = data.users.find((x) => x.id === id);
      if (!u) return null;
      if ('twoFactor' in only && !isDeepStrictEqual(u.twoFactor || null, only.twoFactor || null)) return null;
      if ('passwordHash' in only && (u.passwordHash || '') !== (only.passwordHash || '')) return null;
      if (patch.email !== undefined && data.users.some((x) => x.id !== id && norm(x.email) === norm(patch.email))) {
        throw new ConflictError('email');
      }
      if (patch.ssoSubject && data.users.some((x) => x.id !== id && x.ssoSubject === patch.ssoSubject)) throw new ConflictError('ssoSubject');
      if (patch.directoryId && data.users.some((x) => x.id !== id && x.directoryId === patch.directoryId)) throw new ConflictError('directoryId');
      if (patch.directoryId !== undefined) {
        if (patch.directoryId) u.directoryId = patch.directoryId;
        else delete u.directoryId;
      }
      if (patch.ssoSubject !== undefined) {
        if (patch.ssoSubject) u.ssoSubject = patch.ssoSubject;
        else delete u.ssoSubject;
      }
      if (patch.ssoUnlinked !== undefined) {
        if (patch.ssoUnlinked) u.ssoUnlinked = true;
        else delete u.ssoUnlinked;
      }
      for (const key of ['name', 'email', 'faculty', 'role', 'active', 'staffFaculties', 'passwordHash', 'mustChangePassword', 'advisorId', 'twoFactor', 'invitedAt']) {
        if (patch[key] !== undefined) u[key] = Array.isArray(patch[key]) ? [...patch[key]] : patch[key];
      }
      if (patch.lang !== undefined) {
        if (patch.lang) u.lang = String(patch.lang);
        else delete u.lang;
      }
      if (patch.facultyEn !== undefined) {
        if (patch.facultyEn) u.facultyEn = String(patch.facultyEn);
        else delete u.facultyEn;
      }
      if (patch.teaching !== undefined) {
        if (patch.teaching) u.teaching = JSON.parse(JSON.stringify(patch.teaching));
        else delete u.teaching;
      }
      if (patch.orgUnitId !== undefined) {
        if (patch.orgUnitId) u.orgUnitId = patch.orgUnitId;
        else delete u.orgUnitId;
      }
      if (Array.isArray(patch.roles)) u.roles = copyRoles(patch.roles);
      if (patch.withheld !== undefined) {
        if (Array.isArray(patch.withheld) && patch.withheld.length) u.withheld = JSON.parse(JSON.stringify(patch.withheld));
        else delete u.withheld;
      }
      if (patch.advisorRecords !== undefined) {
        if (patch.advisorRecords) u.advisorRecords = String(patch.advisorRecords);
        else delete u.advisorRecords;
      }
      if (patch.confirmed !== undefined || Array.isArray(patch.roles)) {
        const kept = keepConfirmed(patch.confirmed !== undefined ? patch.confirmed : u.confirmed, u.roles);
        if (kept.length) u.confirmed = kept;
        else delete u.confirmed;
      }
      await persist();
      return u;
    },

    async listOrgUnits() {
      return data.orgUnits.map(copy).sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.name && a.name.en).localeCompare(String(b.name && b.name.en)) || a.id.localeCompare(b.id));
    },

    async createOrgUnit(u) {
      const { ConflictError } = require('..');
      if (data.orgUnits.some((x) => x.id === u.id)) throw new ConflictError('id');
      if (data.orgUnits.some((x) => x.code === u.code)) throw new ConflictError('code');
      if (!u.parentId && data.orgUnits.some((x) => !x.parentId)) throw new ConflictError('university');
      const now = new Date().toISOString();
      const unit = { ...copy(u), createdAt: u.createdAt || now, updatedAt: u.updatedAt || now };
      data.orgUnits.push(unit);
      await persist();
      return copy(unit);
    },

    async updateOrgUnit(id, patch) {
      const { ConflictError } = require('..');
      const u = data.orgUnits.find((x) => x.id === id);
      if (!u) return null;
      if (patch.code !== undefined && data.orgUnits.some((x) => x.id !== id && x.code === patch.code)) throw new ConflictError('code');
      for (const key of UNIT_FIELDS) if (patch[key] !== undefined) u[key] = copy(patch[key]);
      u.updatedAt = new Date().toISOString();
      await persist();
      return copy(u);
    },

    async deleteOrgUnit(id) {
      const { ConflictError } = require('..');
      if (data.orgUnits.some((x) => x.parentId === id)
        || data.users.some((x) => x.orgUnitId === id || (x.roles || []).some((a) => a.scopeUnitId === id))) throw new ConflictError('in_use');
      if ((data.apiKeys || []).some((k) => k.unitId === id && (k.status === 'active' || k.status === 'pending'))) throw new ConflictError('api_keys');
      const i = data.orgUnits.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.orgUnits.splice(i, 1);
      await persist();
      return true;
    },

    async listRoles() {
      return data.roles.map(copy);
    },

    async createRole(r) {
      const { ConflictError } = require('..');
      if (data.roles.some((x) => x.id === r.id)) throw new ConflictError('id');
      const now = new Date().toISOString();
      const { grandfathered, rightIds, ...rest } = copy(r);
      const role = { ...rest, rightIds: freshRightIds(rest.permissions), createdAt: r.createdAt || now, updatedAt: r.updatedAt || now };
      data.roles.push(role);
      await persist();
      return copy(role);
    },

    async updateRole(id, patch) {
      const r = data.roles.find((x) => x.id === id);
      if (!r) return null;
      if (patch.permissions !== undefined) r.rightIds = nextRightIds(r.permissions, r.rightIds, patch.permissions);
      if (Array.isArray(patch.grandfathered)) r.grandfathered = [...new Set([...(Array.isArray(r.grandfathered) ? r.grandfathered : []), ...patch.grandfathered.map(String)])];
      for (const key of ROLE_FIELDS) if (patch[key] !== undefined) r[key] = copy(patch[key]);
      r.updatedAt = new Date().toISOString();
      await persist();
      return copy(r);
    },

    async deleteRole(id) {
      const { ConflictError } = require('..');
      if (data.users.some((x) => (x.roles || []).some((a) => a.roleId === id))) throw new ConflictError('in_use');
      const i = data.roles.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.roles.splice(i, 1);
      await persist();
      return true;
    },

    async listFaculties() {
      return uniqueFaculties(data.users.map((u) => u.faculty));
    },

    async listAnnouncements({ limit = 10 } = {}) {
      return [...data.announcements]
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        .slice(0, limit);
    },

    async listCategories() {
      return [...data.categories].sort((a, b) => (a.sort || 0) - (b.sort || 0));
    },

    async updateCategory(id, patch) {
      const c = data.categories.find((x) => x.id === id);
      if (!c) return null;
      for (const key of ['name', 'icon', 'sort']) if (patch[key] !== undefined) c[key] = patch[key];
      await persist();
      return { ...c };
    },

    async listItems({ q = '', categoryId = '', kind = '', sort = 'popular', limit = 50 } = {}) {
      const needle = norm(q);
      let rows = data.items.filter((i) => {
        if (categoryId && i.categoryId !== categoryId) return false;
        if (kind && i.kind !== kind) return false;
        if (needle && !norm(`${textOf(i.title)} ${textOf(i.description)}`).includes(needle)) return false;
        return true;
      });
      // Same order as the postgres adapter (server/db/ordering.js).
      rows = rows.sort(sort === 'name' ? compareByName : compareByUse);
      return rows.slice(0, limit);
    },

    async getItem(id) {
      return itemById(id);
    },

    async incrementItemUse(id) {
      const item = itemById(id);
      if (!item) return null;
      item.uses = (item.uses || 0) + 1;
      await persist();
      return item.uses;
    },

    async listRequests(userId, { q = '', status = '' } = {}) {
      const needle = norm(q);
      return data.requests
        .filter((r) => r.userId === userId)
        .filter((r) => !status || r.status === status)
        .map(withItem)
        .filter((r) => !needle || norm(`${textOf(r.item && r.item.title)} ${r.reference}`).includes(needle))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async getRequest(userId, id) {
      const r = data.requests.find((x) => x.id === id && x.userId === userId);
      return r ? withItem(r) : null;
    },

    async createRequest({ userId, itemId, contact }) {
      const { ConflictError } = require('..');
      if (data.requests.some((r) => r.userId === userId && r.itemId === itemId && ACTIVE.has(r.status))) {
        throw new ConflictError('itemId');
      }
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const request = {
        id,
        reference: `SCX-${id.slice(0, 8).toUpperCase()}`,
        userId,
        itemId,
        status: 'submitted',
        note: '',
        history: [{ status: 'submitted', at: now }],
        ...(contact ? { contact } : {}),
        createdAt: now,
        updatedAt: now,
      };
      data.requests.push(request);
      await persist();
      return withItem(request);
    },

    // ----- Staff: every student's requests -----

    async listAllRequests({ q = '', status = '', limit = 200, offset = 0, sort = 'newest', faculties, orgUnits } = {}) {
      const needle = norm(q);
      const scope = Array.isArray(faculties) ? new Set(faculties.map(facultyKey)) : null;
      const units = Array.isArray(orgUnits) ? new Set(orgUnits) : null;
      return data.requests
        .filter((r) => !status || r.status === status)
        .map(withUser)
        .filter((r) => !scope || (r.student && scope.has(facultyKey(r.student.faculty))))
        .filter((r) => !units || (r.student && units.has(r.student.orgUnitId)))
        .filter((r) => !needle || norm(`${textOf(r.item && r.item.title)} ${r.reference} ${r.student ? `${r.student.name} ${r.student.studentId} ${r.student.email}` : ''}`).includes(needle))
        // Same order as the postgres adapter: by last change, then by id when two changed at the same moment.
        .sort((a, b) => (sort === 'oldest' ? 1 : -1) * (a.updatedAt.localeCompare(b.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
        .slice(Math.max(0, Number(offset) || 0), Math.max(0, Number(offset) || 0) + limit);
    },

    async getRequestById(id) {
      const r = data.requests.find((x) => x.id === id);
      return r ? withUser(r) : null;
    },

    async updateRequest(id, { status, note, entry, from, signers }) {
      const { ConflictError } = require('..');
      const r = data.requests.find((x) => x.id === id);
      if (!r) return null;
      // Someone changed the status after the caller read it: nothing is saved.
      if (from !== undefined && r.status !== from) throw new ConflictError('status');
      // A teacher was asked (or answered) after the caller checked the signatures: nothing is saved.
      if (signers !== undefined && JSON.stringify(r.signers || []) !== JSON.stringify(signers || [])) throw new ConflictError('signers');
      if (ACTIVE.has(status) && !ACTIVE.has(r.status)
        && data.requests.some((x) => x.id !== id && x.userId === r.userId && x.itemId === r.itemId && ACTIVE.has(x.status))) {
        throw new ConflictError('itemId');
      }
      r.status = status;
      if (note !== undefined) r.note = note;
      r.history.push(entry);
      r.updatedAt = entry.at;
      await persist();
      return withUser(r);
    },

    // ----- Teacher signatures (signers on a request) -----

    async setRequestSigners(id, signers, expected, from) {
      const { ConflictError } = require('..');
      const r = data.requests.find((x) => x.id === id);
      if (!r) return null;
      // Approved or cancelled after the caller read it: no teacher is added to (or answers on) a closed request.
      if (from !== undefined && r.status !== from) throw new ConflictError('status');
      if (JSON.stringify(r.signers || []) !== JSON.stringify(expected || [])) throw new ConflictError('signers');
      r.signers = signers.map((s) => ({ ...s }));
      r.updatedAt = new Date().toISOString();
      await persist();
      return withUser(r);
    },

    async listRequestsForSigner(userId) {
      return data.requests
        .filter((r) => (r.signers || []).some((s) => s.userId === userId))
        .map(withUser)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 300);
    },

    // ----- Class timetable (server/lib/timetable.js) -----

    async replaceTimetableTerm(term, { courses, sections }, { confirmed = null } = {}) {
      const { ConflictError } = require('..');
      const termId = L.termIdOf(term);
      const now = new Date().toISOString();
      const given = sections.map((s) => ({ ...s, id: L.sectionIdOf(termId, s.courseCode, s.section) }));
      const keep = new Set(given.map((s) => s.id));
      const gone = new Set(A.sections.filter((s) => s.termId === termId && !keep.has(s.id)).map((s) => s.id));
      if (confirmed) {
        const seen = new Set([...confirmed.sections, ...confirmed.enrollments]);
        const lost = A.enrollments.filter((e) => gone.has(e.sectionId)).map((e) => `${e.userId}\n${e.sectionId}`);
        if ([...gone, ...lost].some((k) => !seen.has(k))) throw new ConflictError('changed');
        if (useOf(data, [...gone]).some((x) => Object.keys(x.uses).some((k) => k !== 'students'))) throw new ConflictError('in_use');
      }
      let t = A.terms.find((x) => x.id === termId);
      if (!t) {
        t = L.termFromLegacy(term, now);
        A.terms.push(t);
      }
      t.importedAt = now;
      t.updatedAt = now;
      for (const c of courses) {
        const i = A.courses.findIndex((x) => x.code === c.code);
        const next = L.courseFromLegacy(c, i >= 0 ? A.courses[i] : null, now);
        if (i >= 0) A.courses[i] = next;
        else A.courses.push(next);
      }
      dropSections(gone);
      for (const s of given) {
        const i = A.sections.findIndex((x) => x.id === s.id);
        const cur = i >= 0 ? A.sections[i] : null;
        const course = A.courses.find((c) => c.code === s.courseCode);
        const next = {
          id: s.id, termId, courseCode: s.courseCode, section: s.section, teacherIds: [...s.teacherIds], seats: cur ? cur.seats : null,
          schedule: copy(s.schedule), unitId: cur ? cur.unitId : (course && course.unitId) || null, createdAt: cur ? cur.createdAt : now, updatedAt: now,
        };
        if (i >= 0) A.sections[i] = next;
        else A.sections.push(next);
      }
      await persist();
    },

    async replaceEnrollments(term, enrollments, { confirmed = null } = {}) {
      const { ConflictError } = require('..');
      const termId = L.termIdOf(term);
      const t = A.terms.find((x) => x.id === termId);
      if (!t) throw new Error(`no timetable for term ${term}`);
      const now = new Date().toISOString();
      const key = (userId, sectionId) => `${userId}\n${sectionId}`;
      const old = new Map(A.enrollments.filter((e) => e.termId === termId).map((e) => [key(e.userId, e.sectionId), e]));
      const next = new Map();
      for (const e of enrollments) {
        const sectionId = L.normalizeSectionId(e.sectionId);
        const k = key(e.userId, sectionId);
        if (next.has(k)) continue;
        const cur = old.get(k);
        next.set(k, cur ? { ...cur, status: cur.status === 'audit' ? 'audit' : 'enrolled' } : { sectionId, userId: e.userId, termId, status: 'enrolled', source: 'import', at: now, by: '' });
      }
      if (confirmed) {
        const seen = new Set(confirmed);
        const lost = [...old].filter(([k, e]) => next.has(k) !== (e.status === 'enrolled' || e.status === 'audit'));
        if (lost.some(([k]) => !seen.has(k))) throw new ConflictError('changed');
      }
      const kept = [...old].filter(([k, e]) => !next.has(k) && e.status !== 'enrolled' && e.status !== 'audit').map(([, e]) => e);
      A.enrollments = [...A.enrollments.filter((e) => e.termId !== termId), ...kept, ...next.values()];
      t.importedAt = now;
      await persist();
    },

    async setAdvisors(pairs) {
      for (const { userId, advisorId, confirmed } of pairs) {
        const u = data.users.find((x) => x.id === userId);
        if (!u) continue;
        const next = advisorId || null;
        if (confirmed === true && next) u.advisorRecords = next;
        else if ((u.advisorId || null) !== next) delete u.advisorRecords;
        u.advisorId = next;
      }
      await persist();
    },

    async listTimetableTerms() {
      return A.terms
        .filter((t) => t.importedAt || A.sections.some((s) => s.termId === t.id))
        .map((t) => {
          const secs = A.sections.filter((s) => s.termId === t.id);
          return {
            term: L.legacyTermOf(t.id),
            courses: new Set(secs.map((s) => s.courseCode)).size,
            sections: secs.length,
            enrollments: A.enrollments.filter((e) => e.termId === t.id && e.status !== 'withdrawn').length,
            importedAt: t.importedAt || null,
          };
        })
        .sort((a, b) => a.term.localeCompare(b.term));
    },

    async getTimetable(term) {
      const termId = L.termIdOf(term);
      const label = L.legacyTermOf(termId);
      const secs = A.sections.filter((s) => s.termId === termId).sort(L.compareSections);
      const codes = new Set(secs.map((s) => s.courseCode));
      return {
        term: label,
        courses: A.courses.filter((c) => codes.has(c.code)).sort((a, b) => a.code.localeCompare(b.code))
          .map((c) => ({ code: c.code, name: L.legacyName(c.name), names: copy(c.name), faculty: c.faculty || '' })),
        sections: secs.map((s) => ({ id: s.id, term: label, courseCode: s.courseCode, section: s.section, teacherIds: [...s.teacherIds], schedule: copy(s.schedule) })),
      };
    },

    async listEnrollments(term, userId) {
      const termId = L.termIdOf(term);
      return A.enrollments.filter((e) => e.termId === termId && e.userId === userId && (e.status === 'enrolled' || e.status === 'audit')).map((e) => e.sectionId);
    },

    async legacyTimetable() {
      const terms = Object.entries(data.timetable.terms || {}).filter(([, t]) => t && !t.movedAt);
      return terms.length ? { terms: Object.fromEntries(terms.map(([k, t]) => [k, copy(t)])) } : null;
    },

    async markLegacyTimetableMoved(term) {
      const t = data.timetable.terms[term];
      if (!t) return;
      t.movedAt = new Date().toISOString();
      await persist();
    },

    async listTerms() {
      return A.terms.map(copy).sort(L.compareTerms);
    },

    async saveTerm(term) {
      const now = new Date().toISOString();
      const i = A.terms.findIndex((x) => x.id === term.id);
      const cur = i >= 0 ? A.terms[i] : null;
      const stored = { ...copy(term), importedAt: term.importedAt || (cur && cur.importedAt) || null, createdAt: cur ? cur.createdAt : now, updatedAt: now };
      if (cur) A.terms[i] = stored;
      else A.terms.push(stored);
      await persist();
      return copy(stored);
    },

    async deleteTerm(id) {
      const { ConflictError } = require('..');
      if (A.sections.some((s) => s.termId === id)) throw new ConflictError('in_use');
      const i = A.terms.findIndex((x) => x.id === id);
      if (i < 0) return false;
      A.terms.splice(i, 1);
      A.events = A.events.filter((e) => e.termId !== id);
      await persist();
      return true;
    },

    async listCalendarEvents({ termId } = {}) {
      return A.events.filter((e) => !termId || e.termId === termId).map(copy)
        .sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn) || a.id.localeCompare(b.id));
    },

    async saveCalendarEvent(e) {
      const { ConflictError } = require('..');
      if (!A.terms.some((t) => t.id === e.termId)) throw new ConflictError('term');
      const now = new Date().toISOString();
      const i = A.events.findIndex((x) => x.id === e.id);
      const stored = { ...copy(e), createdAt: i >= 0 ? A.events[i].createdAt : now, updatedAt: now };
      if (i >= 0) A.events[i] = stored;
      else A.events.push(stored);
      await persist();
      return copy(stored);
    },

    async deleteCalendarEvent(id) {
      const i = A.events.findIndex((x) => x.id === id);
      if (i < 0) return false;
      A.events.splice(i, 1);
      await persist();
      return true;
    },

    async listCourses({ q = '', unitIds, active, limit = 50, offset = 0 } = {}) {
      const needle = norm(q);
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      return A.courses
        .filter((c) => !needle || norm(`${c.code} ${c.name.en || ''} ${c.name.th || ''}`).includes(needle))
        .filter((c) => !units || units.has(c.unitId))
        .filter((c) => typeof active !== 'boolean' || (c.active !== false) === active)
        .sort((a, b) => a.code.localeCompare(b.code))
        .slice(offset, offset + limit)
        .map(copy);
    },

    async getCourse(code) {
      const c = A.courses.find((x) => x.code === code);
      return c ? copy(c) : null;
    },

    async saveCourse(c) {
      const now = new Date().toISOString();
      const i = A.courses.findIndex((x) => x.code === c.code);
      const cur = i >= 0 ? A.courses[i] : null;
      const stored = { faculty: cur ? cur.faculty || '' : '', ...copy(c), createdAt: cur ? cur.createdAt : now, updatedAt: now };
      if (cur) A.courses[i] = stored;
      else A.courses.push(stored);
      await persist();
      return copy(stored);
    },

    async listCurricula({ unitIds } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      return A.curricula.filter((c) => !units || units.has(c.unitId)).map(copy).sort((a, b) => a.code.localeCompare(b.code));
    },

    async getCurriculum(id) {
      const c = A.curricula.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async saveCurriculum(c) {
      const { ConflictError } = require('..');
      if (A.curricula.some((x) => x.code === c.code && x.id !== c.id)) throw new ConflictError('code');
      const now = new Date().toISOString();
      const i = A.curricula.findIndex((x) => x.id === c.id);
      const stored = { ...copy(c), createdAt: i >= 0 ? A.curricula[i].createdAt : now, updatedAt: now };
      if (i >= 0) A.curricula[i] = stored;
      else A.curricula.push(stored);
      await persist();
      return copy(stored);
    },

    async listSections({ termId, courseCode, courseCodes, ids, teacherId, unitIds, limit = 200, offset = 0 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const wanted = Array.isArray(ids) ? new Set(ids) : null;
      const codes = Array.isArray(courseCodes) ? new Set(courseCodes) : null;
      return A.sections
        .filter((s) => (!termId || s.termId === termId) && (!courseCode || s.courseCode === courseCode) && (!codes || codes.has(s.courseCode)))
        .filter((s) => !teacherId || s.teacherIds.includes(teacherId))
        .filter((s) => !units || units.has(s.unitId))
        .filter((s) => !wanted || wanted.has(s.id))
        .sort(L.compareSections)
        .slice(offset, offset + limit)
        .map(copy);
    },

    async listTermIdsWithSections() {
      const have = new Set(A.sections.map((x) => x.termId));
      return A.terms.map((t) => t.id).filter((id) => have.has(id)).sort();
    },

    async getSection(id) {
      const s = A.sections.find((x) => x.id === id);
      return s ? copy(s) : null;
    },

    async saveSection(s) {
      const { ConflictError } = require('..');
      if (!A.terms.some((t) => t.id === s.termId)) throw new ConflictError('term');
      if (!A.courses.some((c) => c.code === s.courseCode)) throw new ConflictError('course');
      const now = new Date().toISOString();
      const i = A.sections.findIndex((x) => x.id === s.id);
      const stored = { ...copy(s), createdAt: i >= 0 ? A.sections[i].createdAt : now, updatedAt: now };
      if (i >= 0) A.sections[i] = stored;
      else A.sections.push(stored);
      await persist();
      return copy(stored);
    },

    async deleteSection(id, { unused = false } = {}) {
      const { ConflictError } = require('..');
      if (!A.sections.some((x) => x.id === id)) return false;
      const [used] = unused ? useOf(data, [id]) : [];
      if (used) throw Object.assign(new ConflictError('in_use'), { uses: used.uses });
      dropSections(new Set([id]));
      await persist();
      return true;
    },

    async listSectionEnrollments({ sectionId, userId, termId, status } = {}) {
      const statuses = asList(status);
      return A.enrollments
        .filter((e) => (!sectionId || e.sectionId === sectionId) && (!userId || e.userId === userId) && (!termId || e.termId === termId))
        .filter((e) => !statuses || statuses.includes(e.status))
        .map(copy)
        .sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId));
    },

    async setEnrollment(e, { seats = false, from = null, waitlistMax = null, history = null } = {}) {
      const { ConflictError } = require('..');
      const section = A.sections.find((s) => s.id === e.sectionId);
      if (!section) throw new ConflictError('section');
      const counts = (status) => status === 'enrolled' || status === 'audit';
      if (seats && Number.isInteger(section.seats) && counts(e.status || 'enrolled')) {
        const mine = A.enrollments.find((x) => x.sectionId === e.sectionId && x.userId === e.userId);
        if (!mine || !counts(mine.status)) {
          const taken = A.enrollments.filter((x) => x.sectionId === e.sectionId && x.userId !== e.userId && counts(x.status)).length
            + (data.seatHolds || []).filter((h) => h.sectionId === e.sectionId && h.userId !== e.userId).length;
          if (taken >= section.seats) throw new ConflictError('seats');
        }
      }
      const stored = {
        sectionId: e.sectionId, userId: e.userId, termId: section.termId, status: e.status || 'enrolled', source: e.source || 'staff',
        at: e.at || new Date().toISOString(), by: e.by || '',
      };
      const i = A.enrollments.findIndex((x) => x.sectionId === e.sectionId && x.userId === e.userId);
      if (from && !from.includes(i >= 0 ? A.enrollments[i].status : null)) throw new ConflictError('status');
      if (Number.isInteger(waitlistMax) && A.enrollments.filter((x) => x.sectionId === e.sectionId && x.userId !== e.userId && x.status === 'waitlisted').length >= waitlistMax) throw new ConflictError('waitlist_full');
      const past = history ? historyRow(history) : null;
      if (i >= 0) A.enrollments[i] = stored;
      else A.enrollments.push(stored);
      if (past) data.enrolmentHistory.push(past);
      await persist();
      return copy(stored);
    },

    async removeEnrollment(sectionId, userId, { status = null, history = null } = {}) {
      const i = A.enrollments.findIndex((x) => x.sectionId === sectionId && x.userId === userId && (!status || x.status === status));
      if (i < 0) return false;
      const past = history ? historyRow(history) : null;
      A.enrollments.splice(i, 1);
      if (past) data.enrolmentHistory.push(past);
      await persist();
      return true;
    },

    async countRequestsByStatus({ faculties, orgUnits } = {}) {
      const out = { submitted: 0, processing: 0, approved: 0, attention: 0, cancelled: 0, rejected: 0 };
      const scope = Array.isArray(faculties) ? new Set(faculties.map(facultyKey)) : null;
      const units = Array.isArray(orgUnits) ? new Set(orgUnits) : null;
      for (const r of data.requests) {
        if (scope || units) {
          const u = data.users.find((x) => x.id === r.userId);
          if (!u || (scope && !scope.has(facultyKey(u.faculty))) || (units && !units.has(u.orgUnitId))) continue;
        }
        out[r.status] = (out[r.status] || 0) + 1;
      }
      return out;
    },

    // ----- Attached files (metadata; the bytes live in the upload folder) -----

    async addFile(file, { max, statuses } = {}) {
      const { ConflictError } = require('..');
      // Checked and added with nothing awaited in between, so uploads at the same moment cannot pass the limit.
      if (statuses) {
        const r = data.requests.find((x) => x.id === file.requestId);
        if (!r || !statuses.includes(r.status)) throw new ConflictError('status');
      }
      if (max !== undefined && data.files.filter((f) => f.requestId === file.requestId && f.kind === file.kind).length >= max) {
        throw new ConflictError('files');
      }
      data.files.push({ ...file });
      await persist();
      return file;
    },

    async updateFileStore(id, storeId) {
      const f = data.files.find((x) => x.id === id);
      if (!f) return null;
      f.storeId = storeId;
      await persist();
      return f;
    },

    async listFiles(requestIds) {
      const ids = new Set(requestIds);
      return data.files.filter((f) => ids.has(f.requestId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    async getFile(id) {
      return data.files.find((f) => f.id === id) || null;
    },

    async listCancelledFiles() {
      const cancelled = new Set(data.requests.filter((r) => r.status === 'cancelled').map((r) => r.id));
      return data.files.filter((f) => f.kind === 'student' && cancelled.has(f.requestId));
    },

    // ----- Announcements and the document list (staff) -----

    async createAnnouncement(a) {
      data.announcements.push({ ...a });
      await persist();
      return a;
    },

    async updateAnnouncement(id, patch) {
      const a = data.announcements.find((x) => x.id === id);
      if (!a) return null;
      Object.assign(a, patch);
      await persist();
      return a;
    },

    async deleteAnnouncement(id) {
      const i = data.announcements.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.announcements.splice(i, 1);
      await persist();
      return true;
    },

    async createItem(item) {
      const { ConflictError } = require('..');
      if (data.items.some((x) => x.id === item.id)) throw new ConflictError('id');
      data.items.push({ ...item });
      await persist();
      return item;
    },

    async updateItem(id, patch) {
      const item = itemById(id);
      if (!item) return null;
      Object.assign(item, patch);
      await persist();
      return item;
    },

    async deleteItem(id) {
      const { ConflictError } = require('..');
      if (data.requests.some((r) => r.itemId === id)) throw new ConflictError('in_use');
      const i = data.items.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.items.splice(i, 1);
      await persist();
      return true;
    },

    // ----- Messages from the public contact pages (/contact, /qa, /feedback) -----

    async createMessage(m) {
      const message = {
        id: m.id,
        kind: m.kind,
        category: m.category || '',
        name: m.name || '',
        email: m.email || '',
        phone: m.phone || '',
        subject: m.subject || '',
        body: m.body || '',
        status: m.status || 'new',
        answer: m.answer || '',
        answeredBy: m.answeredBy || '',
        answeredAt: m.answeredAt || null,
        published: m.published === true,
        ipHash: m.ipHash || '',
        createdAt: m.createdAt,
      };
      data.messages.push(message);
      await persist();
      return { ...message };
    },

    async listMessages({ kind = '', status = '', published, limit = 50, offset = 0 } = {}) {
      const from = Math.max(0, Number(offset) || 0);
      return data.messages
        .filter(messageMatches({ kind, status, published }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(from, from + limit)
        .map((m) => ({ ...m }));
    },

    async countMessages({ kind = '', published } = {}) {
      const out = { new: 0, read: 0, answered: 0, closed: 0, total: 0 };
      for (const m of data.messages.filter(messageMatches({ kind, published }))) {
        out[m.status] = (out[m.status] || 0) + 1;
        out.total += 1;
      }
      return out;
    },

    async getMessage(id) {
      const m = data.messages.find((x) => x.id === id);
      return m ? { ...m } : null;
    },

    async updateMessage(id, patch) {
      const m = data.messages.find((x) => x.id === id);
      if (!m) return null;
      for (const key of MESSAGE_FIELDS) if (patch[key] !== undefined) m[key] = patch[key];
      await persist();
      return { ...m };
    },

    async deleteMessage(id) {
      const i = data.messages.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.messages.splice(i, 1);
      await persist();
      return true;
    },

    async countMessageSendersBefore({ before }) {
      return data.messages.filter(messageSenderOld(before)).length;
    },

    async anonymiseMessageSendersBefore({ before, limit }) {
      const found = data.messages.filter(messageSenderOld(before))
        .sort((a, b) => (a.answeredAt || a.createdAt).localeCompare(b.answeredAt || b.createdAt) || a.id.localeCompare(b.id))
        .slice(0, Math.max(0, Math.floor(Number(limit) || 0)));
      for (const m of found) Object.assign(m, { name: '', email: '', phone: '', ipHash: '' });
      if (found.length) await persist();
      return found.length;
    },

    // ----- Passkeys (sign in with fingerprint or face) -----

    async listPasskeys(userId) {
      return data.passkeys
        .filter((p) => p.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async findPasskey(id) {
      return data.passkeys.find((p) => p.id === id) || null;
    },

    async addPasskey(record) {
      const { ConflictError } = require('..');
      if (data.passkeys.some((p) => p.id === record.id)) throw new ConflictError('id');
      data.passkeys.push({ ...record });
      await persist();
      return record;
    },

    async updatePasskeyUse(id, signCount) {
      const p = data.passkeys.find((x) => x.id === id);
      if (!p) return;
      p.signCount = signCount;
      p.lastUsedAt = new Date().toISOString();
      await persist();
    },

    async deletePasskey(userId, id) {
      const i = data.passkeys.findIndex((p) => p.id === id && p.userId === userId);
      if (i < 0) return false;
      data.passkeys.splice(i, 1);
      await persist();
      return true;
    },

    /** Every passkey of one person (admin resets). Returns how many were removed. */
    async deleteUserPasskeys(userId) {
      const before = data.passkeys.length;
      data.passkeys = data.passkeys.filter((p) => p.userId !== userId);
      const removed = before - data.passkeys.length;
      if (removed) await persist();
      return removed;
    },

    /** { userId: number of passkeys } for these people (0 for none). */
    async countPasskeys(userIds) {
      const counts = Object.fromEntries(userIds.map((id) => [id, 0]));
      for (const p of data.passkeys) if (Object.prototype.hasOwnProperty.call(counts, p.userId)) counts[p.userId] += 1;
      return counts;
    },

    async getWorkflowFlow(type) {
      const f = data.workflowFlows.find((x) => x.type === type);
      return f ? copy(f) : null;
    },

    async listWorkflowFlows() {
      return data.workflowFlows.map((f) => copy(f));
    },

    async saveWorkflowFlow(flow) {
      const saved = { type: flow.type, steps: flow.steps ? copy(flow.steps) : null, updatedAt: flow.updatedAt || new Date().toISOString(), updatedBy: flow.updatedBy || '' };
      const i = data.workflowFlows.findIndex((x) => x.type === flow.type);
      if (i >= 0) data.workflowFlows[i] = saved;
      else data.workflowFlows.push(saved);
      await persist();
      return copy(saved);
    },

    async createCase(c) {
      const stored = putCase(c);
      await persist();
      return stored;
    },

    async getCase(id) {
      const c = data.cases.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async updateCase(id, patch, { expectedUpdatedAt } = {}) {
      const { ConflictError } = require('..');
      const c = data.cases.find((x) => x.id === id);
      if (!c) return null;
      if (expectedUpdatedAt !== undefined && c.updatedAt !== expectedUpdatedAt) throw new ConflictError('case');
      for (const key of CASE_FIELDS) if (patch[key] !== undefined) c[key] = copy(patch[key]);
      c.updatedAt = laterThan(c.updatedAt);
      await persist();
      return copy(c);
    },

    async listCases({ type, status, subjectUserId, owner, assignee, limit = 50, offset = 0 } = {}) {
      const types = asList(type);
      const statuses = asList(status);
      const assignees = asList(assignee);
      const from = Math.max(0, Number(offset) || 0);
      return data.cases
        .filter((c) => !types || types.includes(c.type))
        .filter((c) => !statuses || statuses.includes(c.status))
        .filter((c) => !subjectUserId || c.subjectUserId === subjectUserId)
        .filter((c) => !owner || c.subjectUserId === owner || c.createdBy === owner)
        .filter((c) => !assignees || waitsFor(c, assignees))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
        .slice(from, from + Math.max(0, Number(limit) || 0))
        .map(copy);
    },

    async listDelegations({ toUserId, fromUserId, at, endedBefore } = {}) {
      const when = at ? Date.parse(at) : null;
      const before = endedBefore ? Date.parse(endedBefore) : null;
      return data.delegations
        .filter((d) => !toUserId || d.toUserId === toUserId)
        .filter((d) => !fromUserId || d.fromUserId === fromUserId)
        .filter((d) => when === null || (Date.parse(d.startsAt) <= when && Date.parse(d.endsAt) > when))
        .filter((d) => before === null || Date.parse(d.endsAt) <= before)
        .sort((a, b) => b.startsAt.localeCompare(a.startsAt) || b.id.localeCompare(a.id))
        .map(copy);
    },

    async createDelegation(d) {
      const { ConflictError } = require('..');
      if (data.delegations.some((x) => x.id === d.id)) throw new ConflictError('id');
      const stored = { id: d.id, fromUserId: d.fromUserId, toUserId: d.toUserId, startsAt: d.startsAt, endsAt: d.endsAt, note: d.note || '', createdAt: d.createdAt || new Date().toISOString() };
      data.delegations.push(stored);
      await persist();
      return copy(stored);
    },

    async deleteDelegation(id) {
      const i = data.delegations.findIndex((x) => x.id === id);
      if (i < 0) return false;
      data.delegations.splice(i, 1);
      await persist();
      return true;
    },

    async getDocTemplate(key) {
      const t = data.docTemplates.find((x) => x.key === key);
      return t ? copy(t) : null;
    },

    async listDocTemplates() {
      return data.docTemplates.map(copy).sort((a, b) => a.key.localeCompare(b.key));
    },

    async saveDocTemplate(t) {
      const saved = { ...copy(t), updatedAt: t.updatedAt || new Date().toISOString(), updatedBy: t.updatedBy || '' };
      const i = data.docTemplates.findIndex((x) => x.key === t.key);
      if (i >= 0) data.docTemplates[i] = saved;
      else data.docTemplates.push(saved);
      await persist();
      return copy(saved);
    },

    async createIssuedDocument(d) {
      const { ConflictError } = require('..');
      if (data.issuedDocuments.some((x) => x.id === d.id)) throw new ConflictError('id');
      if (data.issuedDocuments.some((x) => x.code === d.code)) throw new ConflictError('code');
      const stored = {
        id: d.id, code: d.code, templateKey: d.templateKey, title: copy(d.title || {}), subjectUserId: d.subjectUserId, unitId: d.unitId || null,
        lang: d.lang, fingerprint: d.fingerprint, snapshot: d.snapshot, issuedBy: d.issuedBy || '', issuedAt: d.issuedAt || new Date().toISOString(),
        source: d.source || '', revokedAt: null, revokedBy: null, revokeReason: null,
      };
      data.issuedDocuments.push(stored);
      await persist();
      return copy(stored);
    },

    async getIssuedDocument(id) {
      const d = data.issuedDocuments.find((x) => x.id === id);
      return d ? copy(d) : null;
    },

    async getIssuedDocumentByCode(code) {
      const d = data.issuedDocuments.find((x) => x.code === code);
      return d ? copy(d) : null;
    },

    async listIssuedDocuments({ subjectUserId, templateKey, unitIds, limit = 50, offset = 0 } = {}) {
      const from = Math.max(0, Number(offset) || 0);
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      return data.issuedDocuments
        .filter((d) => !subjectUserId || d.subjectUserId === subjectUserId)
        .filter((d) => !templateKey || d.templateKey === templateKey)
        .filter((d) => !units || (d.unitId && units.has(d.unitId)))
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt) || b.id.localeCompare(a.id))
        .slice(from, from + Math.max(0, Number(limit) || 0))
        .map(copy);
    },

    async revokeIssuedDocument(id, { by, reason, at } = {}) {
      const d = data.issuedDocuments.find((x) => x.id === id);
      if (!d) return null;
      if (d.revokedAt) return copy(d);
      d.revokedAt = at || new Date().toISOString();
      d.revokedBy = by || '';
      d.revokeReason = reason || '';
      await persist();
      return copy(d);
    },

    async addSignIn(r) {
      const row = { id: crypto.randomUUID(), userId: r.userId, at: r.at || new Date().toISOString(), ok: Boolean(r.ok), reason: r.reason || '', method: r.method || '', ip: r.ip || '', device: r.device || '' };
      data.signIns.push(row);
      await persist();
      return { ...row };
    },

    async listSignIns(userId, { from = '', to = '', limit = 500, ok = null } = {}) {
      const max = Math.max(1, Math.min(500, Math.floor(Number(limit) || 500)));
      return data.signIns
        .filter((r) => r.userId === userId && (!from || r.at >= from) && (!to || r.at < to) && (ok === null || r.ok === ok))
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, max)
        .map((r) => ({ ...r }));
    },

    async signInMonths(userId, offsetMinutes = 0) {
      const shift = (Number(offsetMinutes) || 0) * 60000;
      const months = new Set();
      for (const r of data.signIns) {
        if (r.userId !== userId) continue;
        const t = Date.parse(r.at);
        if (Number.isFinite(t)) months.add(new Date(t + shift).toISOString().slice(0, 7));
      }
      return [...months].sort().reverse();
    },

    async deleteSignInsBefore(iso) {
      const before = data.signIns.length;
      data.signIns = data.signIns.filter((r) => r.at >= iso);
      const removed = before - data.signIns.length;
      if (removed) await persist();
      return removed;
    },

    async countSignInsBefore({ before }) {
      return data.signIns.filter((r) => r.at < before).length;
    },

    async purgeSignInsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.signIns = data.signIns.filter((r) => {
        if (removed >= max || !(r.at < before)) return true;
        removed += 1;
        return false;
      });
      if (removed) await persist();
      return removed;
    },

    async countSignIns({ since }) {
      let total = 0;
      let failed = 0;
      for (const r of data.signIns) {
        if (r.at < since) continue;
        total += 1;
        if (!r.ok) failed += 1;
      }
      return { total, failed };
    },

    async countRequests(userId) {
      const counts = { pending: 0, attention: 0, approved: 0, total: 0 };
      for (const r of data.requests) {
        if (r.userId !== userId) continue;
        counts.total += 1;
        if (ACTIVE.has(r.status)) counts.pending += 1;
        else if (r.status === 'attention') counts.attention += 1;
        else if (r.status === 'approved') counts.approved += 1;
      }
      return counts;
    },
    async getStudentRecord(userId) {
      const r = data.studentRecords.find((x) => x.userId === userId);
      return r ? copy(r) : null;
    },

    async listStudentRecords({ userIds, limit = 500, offset = 0 } = {}) {
      const wanted = Array.isArray(userIds) ? new Set(userIds) : null;
      const from = Math.max(0, Number(offset) || 0);
      return data.studentRecords
        .filter((r) => !wanted || wanted.has(r.userId))
        .sort((a, b) => a.userId.localeCompare(b.userId))
        .slice(from, from + Math.max(0, Math.min(5000, Number(limit) || 0)))
        .map(copy);
    },

    async saveStudentRecord(rec, { expectedVersion } = {}) {
      const { ConflictError } = require('..');
      const i = data.studentRecords.findIndex((x) => x.userId === rec.userId);
      const current = i >= 0 ? data.studentRecords[i] : null;
      if ((current ? current.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('record');
      const saved = { userId: rec.userId, open: copy(rec.open || {}), sealed: String(rec.sealed || ''), version: (current ? current.version : 0) + 1, updatedAt: laterThan(current ? current.updatedAt : '') };
      if (i >= 0) data.studentRecords[i] = saved;
      else data.studentRecords.push(saved);
      await persist();
      return copy(saved);
    },

    async createRecordChange(c) {
      const { ConflictError } = require('..');
      if (data.recordChanges.some((x) => x.id === c.id)) throw new ConflictError('id');
      if (c.kind !== 'import' && (c.status || 'pending') === 'pending' && data.recordChanges.some((x) => x.userId === c.userId && x.kind === c.kind && x.group === c.group && x.status === 'pending')) throw new ConflictError('pending');
      const stored = {
        id: c.id, userId: c.userId, kind: c.kind, group: c.group, fields: [...(c.fields || [])], sealed: String(c.sealed || ''), baseVersion: Number(c.baseVersion) || 0,
        baseHash: String(c.baseHash || ''), caseId: c.caseId || null, status: c.status || 'pending', createdBy: c.createdBy || '', createdAt: c.createdAt || new Date().toISOString(), decidedAt: c.decidedAt || null,
      };
      data.recordChanges.push(stored);
      await persist();
      return copy(stored);
    },

    async createRecordChanges(list, history = []) {
      const { ConflictError } = require('..');
      const given = Array.isArray(list) ? list : [];
      const ids = new Set(given.map((c) => c.id));
      if (ids.size !== given.length || data.recordChanges.some((x) => ids.has(x.id))) throw new ConflictError('id');
      if (given.some((c) => c.kind !== 'import')) throw new ConflictError('kind');
      const stored = given.map((c) => ({
        id: c.id, userId: c.userId, kind: c.kind, group: c.group, fields: [...(c.fields || [])], sealed: String(c.sealed || ''), baseVersion: Number(c.baseVersion) || 0,
        baseHash: String(c.baseHash || ''), caseId: c.caseId || null, status: c.status || 'pending', createdBy: c.createdBy || '', createdAt: c.createdAt || new Date().toISOString(), decidedAt: c.decidedAt || null,
      }));
      data.recordChanges.push(...stored);
      for (const h of Array.isArray(history) ? history : []) {
        data.recordHistory.push({ id: h.id || crypto.randomUUID(), userId: h.userId, at: h.at || new Date().toISOString(), by: h.by || '', action: h.action, fields: [...(h.fields || [])], changeId: h.changeId || null });
      }
      await persist();
      return stored.map(copy);
    },

    async getRecordChange(id) {
      const c = data.recordChanges.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async listRecordChanges({ userId, status, caseId, kind, limit = 200 } = {}) {
      const statuses = asList(status);
      return data.recordChanges
        .filter((c) => (!userId || c.userId === userId) && (!statuses || statuses.includes(c.status)) && (!caseId || c.caseId === caseId) && (!kind || c.kind === kind))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, Math.max(0, Math.min(5000, Number(limit) || 0)))
        .map(copy);
    },

    async updateRecordChange(id, patch, { from } = {}) {
      const c = data.recordChanges.find((x) => x.id === id);
      if (!c) return null;
      const allowed = asList(from);
      if (allowed && !allowed.includes(c.status)) return null;
      for (const key of ['status', 'caseId', 'decidedAt', 'sealed']) if (patch[key] !== undefined) c[key] = patch[key];
      await persist();
      return copy(c);
    },

    async applyRecordChange({ changeId, userId, expectedVersion, open, sealed, userPatch, history, decidedAt }) {
      const { ConflictError } = require('..');
      const c = data.recordChanges.find((x) => x.id === changeId);
      if (!c || c.status !== 'pending' || c.userId !== userId) throw new ConflictError('change');
      const i = data.studentRecords.findIndex((x) => x.userId === userId);
      const current = i >= 0 ? data.studentRecords[i] : null;
      if ((current ? current.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('record');
      const u = data.users.find((x) => x.id === userId);
      if (!u) throw new ConflictError('user');
      const saved = { userId, open: copy(open || {}), sealed: String(sealed || ''), version: (current ? current.version : 0) + 1, updatedAt: laterThan(current ? current.updatedAt : '') };
      if (i >= 0) data.studentRecords[i] = saved;
      else data.studentRecords.push(saved);
      if (userPatch && typeof userPatch.name === 'string' && userPatch.name) u.name = userPatch.name;
      c.status = 'applied';
      c.decidedAt = decidedAt || new Date().toISOString();
      if (history) data.recordHistory.push({ id: history.id, userId, at: history.at || c.decidedAt, by: history.by || '', action: history.action, fields: [...(history.fields || [])], changeId: history.changeId || changeId });
      await persist();
      return copy(saved);
    },

    async addRecordHistory(h) {
      const row = { id: h.id || crypto.randomUUID(), userId: h.userId, at: h.at || new Date().toISOString(), by: h.by || '', action: h.action, fields: [...(h.fields || [])], changeId: h.changeId || null };
      data.recordHistory.push(row);
      await persist();
      return copy(row);
    },

    async listRecordHistory(userId, { limit = 200 } = {}) {
      return newestWrittenFirst(data.recordHistory.filter((h) => h.userId === userId), (a, b) => b.at.localeCompare(a.at))
        .slice(0, Math.max(0, Math.min(1000, Number(limit) || 0)))
        .map(copy);
    },

    async addRecordView(v) {
      const row = { id: v.id || crypto.randomUUID(), recordUserId: v.recordUserId, viewerId: v.viewerId, at: v.at || new Date().toISOString(), what: v.what };
      data.recordViews.push(row);
      await persist();
      return copy(row);
    },

    async listRecordViews(recordUserId, { limit = 200 } = {}) {
      return data.recordViews
        .filter((v) => v.recordUserId === recordUserId)
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
        .slice(0, Math.max(0, Math.min(1000, Number(limit) || 0)))
        .map(copy);
    },

    async countRecordViewsBefore({ before }) {
      return data.recordViews.filter((v) => v.at < before).length;
    },

    async deleteRecordViewsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.recordViews = data.recordViews.filter((v) => {
        if (removed >= max || !(v.at < before)) return true;
        removed += 1;
        return false;
      });
      if (removed) await persist();
      return removed;
    },

    async addProtectedHold(h) {
      const { ConflictError } = require('..');
      if (data.protectedHolds.some((x) => x.id === h.id)) throw new ConflictError('id');
      const row = {
        id: h.id, kind: h.kind === 'lift' ? 'lift' : 'hold', userId: h.userId || null, source: h.source || null, reason: h.reason || '',
        at: h.at, until: h.until, by: h.by || '', byName: h.byName || '', fields: Array.isArray(h.fields) ? h.fields.map(String) : [],
      };
      data.protectedHolds.push(row);
      await persist();
      return copy(row);
    },

    async listProtectedHolds({ since = '' } = {}) {
      const from = since ? Date.parse(since) : null;
      return data.protectedHolds
        .filter((h) => from === null || Date.parse(h.until) >= from)
        .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
        .map(copy);
    },

    async getVaultCheck(name) {
      const row = (data.vaultChecks || []).find((x) => x.name === name);
      return row ? copy(row) : null;
    },

    async addVaultCheck({ name, check, at }) {
      data.vaultChecks = data.vaultChecks || [];
      const have = data.vaultChecks.find((x) => x.name === name);
      if (have) return copy(have);
      const row = { name: String(name), check: String(check), at: at || new Date().toISOString() };
      data.vaultChecks.push(row);
      await persist();
      return copy(row);
    },

    ...require('./section-use-json')({ data }),
    ...require('./grades-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./registration-json')({ data, persist, copy, ConflictError: require('..').ConflictError, putCase }),
    ...require('./exams-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./assistance-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./absences-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./graduation-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./standing-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./competency-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./classlists-json')({ data, persist, copy }),
    ...require('./transfer-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./thesis-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./integrity-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./attendance-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./assignments-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./issues-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./evaluation-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./advisors-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./feedback-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./bookings-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./fees-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./scholarships-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./activities-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./internships-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./access-log-json')({ data, persist, copy }),
    ...require('./announcements-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./calendar-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./notice-keys-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./quality-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./health-json')({ data, file }),
    ...require('./metrics-json')({ data, persist, copy }),
    ...require('./privacy-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./retention-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./data-export-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./stats-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./integrations-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./backups-json')({ data }),
    ...require('./admission-enrolments-json')({ data, persist, copy, ConflictError: require('..').ConflictError }),
    ...require('./ops-json')({ data, persist }),
    ...require('../sealed-places').sealedPlacesJson({ data, persist }),
    ...require('./account-facts-json')({ data, copy }),
    ...require('./view-history-json')({ data, persist }),
  };
  adapter.saveTogether = saveTogether({ ...adapter });
  return adapter;
};
