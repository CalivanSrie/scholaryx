'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { sha256 } = require('./uploads');
const { turnFor } = require('./upload-quota');
const { checkUpload } = require('./file-checks/pool');
const { subjectUnit } = require('./workflow/types');
const { assertOwnOpen } = require('./protected-holds');

const TYPE = 'record.photo';
const FEATURE = 'studentRecords';
const AREA = 'record-photo';
const REMOVAL = 'removal';
const MIN_WIDTH = 600;
const MIN_AVATAR = 64;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const DB_METHODS = ['createRecordPhoto', 'getRecordPhoto', 'listRecordPhotos', 'updateRecordPhoto', 'setUserAvatar', 'getCase'];
const CLOSED = { rejected: 'rejected', returned: 'rejected', cancelled: 'withdrawn' };
const KEPT = ['pending', 'applied'];
const FILE_FIELDS = ['storeId', 'avatarStoreId'];
const REQUESTS = {
  photo: {
    title: { en: 'Student record photo', th: 'รูปถ่ายระเบียนประวัติ' },
    value: { en: 'New photo', th: 'รูปใหม่' },
    sent: 'record_photo_sent',
    applied: 'record_photo_applied',
  },
  [REMOVAL]: {
    title: { en: 'Removal of the student record photo', th: 'ขอนำรูปถ่ายระเบียนประวัติออก' },
    value: { en: 'Remove the photo', th: 'นำรูปออก' },
    sent: 'record_photo_removal_sent',
    applied: 'record_photo_removed',
  },
};

const STEPS = [
  {
    id: 'registrar',
    name: { en: 'Registrar', th: 'งานทะเบียน' },
    approvers: [{ kind: 'permission', permission: 'records.approve' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: null,
    requireProof: false,
  },
];

const flows = new WeakMap();
const kindOf = (x) => (x && x.kind === REMOVAL ? REMOVAL : 'photo');
const targetOf = (student) => ({ orgUnitId: (student && student.orgUnitId) || '' });
const decisionsOf = (c) => (c.steps || []).flatMap((s) => s.decisions || []);

function failure(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function splitBody(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF') return { photo: buf, avatar: Buffer.alloc(0) };
  const end = 8 + buf.readUInt32LE(4);
  if (end >= buf.length) return { photo: buf, avatar: Buffer.alloc(0) };
  return { photo: buf.subarray(0, end), avatar: buf.subarray(end) };
}

function parseCrop(raw, width, height) {
  const parts = String(raw || '').split(',').map((x) => x.trim());
  if (parts.length !== 3 || !parts.every((x) => /^\d{1,5}$/.test(x))) return null;
  const [x, y, size] = parts.map(Number);
  if (size < MIN_AVATAR || x + size > width || y + size > height) return null;
  return { x, y, size };
}

const avatarByRecord = (features, access, user) => Boolean(user) && Boolean(features) && typeof features.on === 'function'
  && features.on(FEATURE) && access.is.student(user);

function view(p) {
  if (!p) return null;
  return {
    id: p.id, kind: kindOf(p), status: p.status, width: p.width, height: p.height, crop: p.crop || null, caseId: p.caseId || null,
    createdAt: p.createdAt, decidedAt: p.decidedAt || null, v: String(p.sha256 || '').slice(0, 16),
  };
}

function createRecordPhotoFlow({ db, access, uploads, settings, features = null, demoGuard = null, engine = () => null, log = console }) {
  const working = new Map();
  const flowOf = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const featureOn = () => !features || typeof features.on !== 'function' || (features.on(FEATURE) && features.on('workflow'));
  const on = () => Boolean(flowOf()) && Boolean(uploads) && DB_METHODS.every((m) => typeof db[m] === 'function') && featureOn();
  const requireOn = () => {
    if (!on()) throw new HttpError(404, 'not_found');
  };
  const audit = (entry, by) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : {}) });
  const isProtected = (user) => Boolean(demoGuard) && typeof demoGuard.isProtected === 'function' && demoGuard.isProtected(user);
  const mayApprove = (person, subject) => Boolean(person) && Boolean(subject) && access.can(person, 'records.approve', targetOf(subject));
  const mayView = (person, subject) => Boolean(subject) && access.can(person, 'records.view', targetOf(subject));
  const photoById = (id) => (typeof id === 'string' && ID.test(id) ? db.getRecordPhoto(id) : null);

  async function serial(userId, work) {
    const before = working.get(userId) || Promise.resolve();
    let done;
    const current = new Promise((resolve) => { done = resolve; });
    working.set(userId, current);
    await before;
    try {
      return await work();
    } finally {
      done();
      if (working.get(userId) === current) working.delete(userId);
    }
  }

  async function dropFile(storeId) {
    try {
      await uploads.remove(storeId);
      return true;
    } catch (err) {
      log.warn(`[record-photos] could not delete a file: ${err.message}`);
      return false;
    }
  }

  async function tidy(userId) {
    for (const p of await db.listRecordPhotos(userId)) {
      if (KEPT.includes(p.status)) continue;
      const gone = {};
      for (const field of FILE_FIELDS) {
        if (p[field] && (await dropFile(p[field]))) gone[field] = '';
      }
      if (Object.keys(gone).length) await db.updateRecordPhoto(p.id, gone, { fromStatus: p.status });
    }
  }

  async function close(p, status, by) {
    const done = await db.updateRecordPhoto(p.id, { status, decidedAt: new Date().toISOString(), decidedBy: by }, { fromStatus: 'pending' });
    if (done) await tidy(p.userId);
    return done;
  }

  async function summary(userId) {
    const list = await db.listRecordPhotos(userId, { status: KEPT });
    const applied = list.find((p) => p.status === 'applied');
    return { current: view(kindOf(applied) === REMOVAL ? null : applied), pending: view(list.find((p) => p.status === 'pending')) };
  }

  function requireSender(user) {
    if (!access.is.student(user)) throw new HttpError(403, 'records_students_only');
    if (isProtected(user)) throw new HttpError(403, 'demo_locked');
  }

  async function refuseSecond(userId) {
    if ((await db.listRecordPhotos(userId, { status: 'pending' })).length) throw new HttpError(409, 'photo_pending');
  }

  async function addRow(user, fields) {
    try {
      return await db.createRecordPhoto({ ...fields, userId: user.id, status: 'pending', caseId: `wf_${crypto.randomBytes(12).toString('base64url')}` });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw new HttpError(409, 'photo_pending');
      throw err;
    }
  }

  async function startCase(user, row) {
    const kind = kindOf(row);
    let c;
    try {
      c = await flowOf().start({
        id: row.caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: user.orgUnitId || null,
        title: REQUESTS[kind].title, payload: { photoId: row.id, kind },
      });
    } catch (err) {
      c = await db.getCase(row.caseId);
      if (!c) {
        await close(row, 'withdrawn', user.id);
        throw err;
      }
      log.warn(`[record-photos] ${c.reference} was saved but not fully announced: ${err.message}`);
    }
    audit({ action: REQUESTS[kind].sent, name: `${c.reference} ${row.id}` }, user);
    return view(row);
  }

  async function submit(user, body, cropHeader) {
    requireOn();
    assertOwnOpen(access, user);
    requireSender(user);
    const { photo, avatar } = splitBody(body);
    const shape = await checkUpload(photo, 'recordPhoto');
    if (shape.width * 4 !== shape.height * 3 || shape.width < MIN_WIDTH) throw new HttpError(422, 'photo_shape');
    if (!avatar.length) throw new HttpError(422, 'avatar_missing');
    const square = await checkUpload(avatar, 'avatar');
    if (square.width !== square.height || square.width < MIN_AVATAR) throw new HttpError(422, 'image_not_square');
    const crop = parseCrop(cropHeader, shape.width, shape.height);
    if (!crop) throw new HttpError(422, 'crop_invalid');
    return serial(user.id, async () => {
      requireOn();
      await refuseSecond(user.id);
      await tidy(user.id);
      const row = await turnFor(uploads, user, photo.length + avatar.length)(async () => {
        const saved = [];
        try {
          saved.push(await uploads.save(photo, { owner: user.studentId, area: AREA, ext: 'webp' }));
          saved.push(await uploads.save(avatar, { owner: user.studentId, area: AREA, ext: 'webp' }));
          return await addRow(user, {
            kind: 'photo', storeId: saved[0], sha256: sha256(photo), size: photo.length, width: shape.width, height: shape.height,
            avatarStoreId: saved[1], avatarSha256: sha256(avatar), avatarSize: avatar.length, crop,
          });
        } catch (err) {
          for (const id of saved) await dropFile(id);
          throw err;
        }
      });
      return startCase(user, row);
    });
  }

  async function remove(user) {
    requireOn();
    assertOwnOpen(access, user);
    requireSender(user);
    return serial(user.id, async () => {
      requireOn();
      await refuseSecond(user.id);
      const student = await db.findUserById(user.id);
      if (!student || (!student.avatar && !(await summary(user.id)).current)) throw new HttpError(409, 'nothing_to_remove');
      return startCase(student, await addRow(student, { kind: REMOVAL }));
    });
  }

  async function withdraw(user, id) {
    requireOn();
    const found = await photoById(id);
    if (!found || found.userId !== user.id) throw new HttpError(404, 'not_found');
    assertOwnOpen(access, user);
    if (isProtected(user)) throw new HttpError(403, 'demo_locked');
    const p = await serial(user.id, () => db.getRecordPhoto(found.id));
    if (!p || p.status !== 'pending') throw new HttpError(409, 'not_pending');
    const c = p.caseId ? await db.getCase(p.caseId) : null;
    if (c && c.status === 'pending') {
      await flowOf().cancel(c.id, user.id);
    } else if (c && c.status !== 'cancelled') {
      const effect = flowOf().effectOf(c);
      if (effect && effect.state === 'pending') throw new HttpError(409, 'already_decided');
    }
    return serial(user.id, async () => {
      const latest = await db.getRecordPhoto(p.id);
      if (latest.status === 'pending') await close(latest, 'withdrawn', user.id);
      else if (latest.status !== 'withdrawn') throw new HttpError(409, 'not_pending');
      return view(await db.getRecordPhoto(p.id));
    });
  }

  async function mine(user) {
    requireOn();
    assertOwnOpen(access, user);
    const out = await summary(user.id);
    const canRemove = !out.pending && Boolean(out.current || user.avatar) && access.is.student(user) && !isProtected(user);
    return { ...out, canRemove };
  }

  async function approverOfCase(viewer, subject, p) {
    if (!p || !p.caseId) return false;
    const c = await db.getCase(p.caseId);
    if (!c || c.type !== TYPE || c.subjectUserId !== subject.id || c.createdBy === viewer.id) return false;
    const decided = new Set(decisionsOf(c).flatMap((d) => [d.by, d.onBehalfOf]).filter(Boolean));
    if (decided.has(viewer.id)) return true;
    if (c.status !== 'pending') return false;
    const asked = (c.steps || []).filter((s) => s.status === 'active').flatMap((s) => s.assignees || []);
    if (asked.includes(viewer.id)) return true;
    if (!asked.length || typeof db.listDelegations !== 'function') return false;
    for (const d of await db.listDelegations({ toUserId: viewer.id, at: new Date().toISOString() })) {
      const from = d.fromUserId;
      if (from === c.subjectUserId || from === c.createdBy || decided.has(from) || !asked.includes(from)) continue;
      if (mayApprove(await db.findUserById(from), subject)) return true;
    }
    return false;
  }

  async function opensAsApprover(viewer, subject, p = null) {
    if (viewer.id === subject.id || !mayApprove(viewer, subject)) return false;
    if (p && (await approverOfCase(viewer, subject, p))) return true;
    if (p && p.status !== 'applied') return false;
    const [pending] = await db.listRecordPhotos(subject.id, { status: 'pending' });
    return approverOfCase(viewer, subject, pending);
  }

  async function of(viewer, userId) {
    requireOn();
    if (viewer.id === userId) {
      assertOwnOpen(access, viewer);
      return summary(userId);
    }
    const subject = typeof userId === 'string' && userId.length <= 80 ? await db.findUserById(userId) : null;
    const allowed = subject && ((access.is.student(subject) && mayView(viewer, subject)) || (await opensAsApprover(viewer, subject)));
    if (!allowed) throw new HttpError(404, 'not_found');
    return summary(subject.id);
  }

  async function open(viewer, id, part) {
    requireOn();
    const p = await photoById(id);
    if (!p) throw new HttpError(404, 'not_found');
    const own = p.userId === viewer.id;
    if (own) assertOwnOpen(access, viewer);
    if (!own) {
      const subject = await db.findUserById(p.userId);
      const allowed = subject && (mayView(viewer, subject) || (await opensAsApprover(viewer, subject, p)));
      if (!allowed) throw new HttpError(404, 'not_found');
    }
    const square = part === 'avatar';
    const storeId = square ? p.avatarStoreId : p.storeId;
    if (!storeId || !KEPT.includes(p.status)) throw new HttpError(404, 'file_missing');
    return { photo: p, own, file: { storeId, sha256: square ? p.avatarSha256 : p.sha256, mime: 'image/webp', name: square ? 'profile.webp' : 'photo.webp', inline: true } };
  }

  async function logView(viewer, p, ip) {
    audit({ action: 'record_photo_viewed', name: p.id, ip }, viewer);
    if (typeof db.addRecordView === 'function') {
      await db.addRecordView({ recordUserId: p.userId, viewerId: viewer.id, what: 'photo' }).catch((err) => log.warn(`[record-photos] could not log a view: ${err.message}`));
    }
  }

  async function photoOfCase(c) {
    const p = await photoById((c.payload || {}).photoId);
    return p && p.userId === c.subjectUserId && (!p.caseId || p.caseId === c.id) ? p : null;
  }

  async function guard(c, { action, user, onBehalfOf = null }) {
    if (!featureOn()) throw new HttpError(404, 'not_found');
    const p = await photoOfCase(c);
    const pending = Boolean(p) && p.status === 'pending';
    const subject = await db.findUserById(c.subjectUserId);
    if (action === 'cancel') {
      if (isProtected(subject)) throw new HttpError(403, 'demo_locked');
      if (user.id === c.subjectUserId) assertOwnOpen(access, user);
      if (pending && decisionsOf(c).length) throw new HttpError(409, 'already_decided');
      return;
    }
    const acting = [user.id, onBehalfOf].filter(Boolean);
    if (acting.some((id) => id === c.subjectUserId || id === c.createdBy)) throw new HttpError(403, 'own_case');
    for (const id of acting) {
      if (!mayApprove(await db.findUserById(id), subject)) throw new HttpError(403, 'not_your_step');
    }
    if (!pending) throw new HttpError(409, 'not_pending');
    if (action !== 'approve') return;
    if (isProtected(subject)) throw new HttpError(403, 'demo_locked');
    if (!access.is.student(subject)) throw new HttpError(409, 'records_students_only');
  }

  async function eligible(c, user) {
    if (!user || user.id === c.subjectUserId || user.id === c.createdBy) return false;
    return mayApprove(user, await db.findUserById(c.subjectUserId));
  }

  async function checkApproval(c, subject) {
    const given = decisionsOf(c).filter((d) => d.action === 'approve');
    const barred = (id) => id === c.subjectUserId || id === c.createdBy;
    if (!given.length || given.some((d) => !d.by || barred(d.by) || (d.onBehalfOf && barred(d.onBehalfOf)))) throw failure('no_approval');
    const last = given.reduce((a, b) => (String(b.at || '') >= String(a.at || '') ? b : a));
    for (const id of [last.by, last.onBehalfOf].filter(Boolean)) {
      if (!mayApprove(await db.findUserById(id), subject)) throw failure('approver_right_gone');
    }
    return last;
  }

  async function setPicture(subject, p) {
    const held = subject.avatar ? { ...subject.avatar } : null;
    let next = held;
    if (kindOf(p) === REMOVAL) {
      if (held) await db.setUserAvatar(subject.id, null);
      next = null;
    } else if (!held || held.sha256 !== p.avatarSha256 || !held.storeId || !uploads.exists(held.storeId)) {
      const bytes = await uploads.read(p.avatarStoreId, p.avatarSha256);
      if (!bytes) throw failure('file_missing');
      const storeId = await uploads.save(bytes, { owner: subject.studentId, area: 'profile', ext: 'webp' });
      next = { storeId, sha256: p.avatarSha256, size: bytes.length, updatedAt: p.decidedAt };
      try {
        await db.setUserAvatar(subject.id, next);
      } catch (err) {
        await dropFile(storeId);
        throw err;
      }
    }
    const keep = next && next.storeId ? next.storeId : '';
    if (held && held.storeId && held.storeId !== keep) await dropFile(held.storeId);
    await uploads.clearArea(subject.studentId, 'profile', keep);
  }

  async function apply(c, photo) {
    if (!featureOn()) throw failure('feature_off');
    const subject = await db.findUserById(c.subjectUserId);
    if (!subject) throw failure('subject_gone');
    if (isProtected(subject)) throw failure('demo_locked');
    let p = photo;
    if (p.status === 'pending') {
      if (!access.is.student(subject)) throw failure('subject_not_student');
      const approval = await checkApproval(c, subject);
      if (kindOf(p) !== REMOVAL && !(await uploads.read(p.avatarStoreId, p.avatarSha256))) throw failure('file_missing');
      if (!featureOn()) throw failure('feature_off');
      p = await db.updateRecordPhoto(p.id, { status: 'applied', decidedAt: new Date().toISOString(), decidedBy: approval.by }, { fromStatus: 'pending' });
      if (!p) return;
    }
    const applied = await db.listRecordPhotos(subject.id, { status: 'applied' });
    if (!applied.length || applied[0].id !== p.id) return;
    await setPicture(subject, p);
    for (const old of applied.slice(1)) await db.updateRecordPhoto(old.id, { status: 'replaced' }, { fromStatus: 'applied' });
    await tidy(subject.id);
    const by = await db.findUserById(p.decidedBy);
    audit({ action: REQUESTS[kindOf(p)].applied, name: `${c.reference} ${p.id}`, by: p.decidedBy, byName: (by && by.name) || '' });
  }

  async function onDecided(c) {
    return serial(c.subjectUserId, async () => {
      const p = await photoOfCase(c);
      if (!p) return;
      if (c.status === 'approved' && KEPT.includes(p.status)) {
        await apply(c, p);
      } else if (CLOSED[c.status] && p.status === 'pending') {
        const last = [...(c.history || [])].reverse().find((h) => h && h.by && ['reject', 'return', 'cancelled'].includes(h.action));
        await close(p, CLOSED[c.status], last ? last.by : '');
      }
    });
  }

  function href(c, user) {
    if (!user) return '';
    if (user.id === c.subjectUserId) return '/record';
    const at = { unitId: c.unitId || access.tree().rootId };
    if (!access.can(user, 'records.approve', at) && !access.can(user, 'records.view', at)) return '';
    return `/record?student=${encodeURIComponent(c.subjectUserId)}`;
  }

  const hiddenFrom = (c, user) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && typeof access.isHeld === 'function' && access.isHeld(user);

  return { on, submit, remove, withdraw, mine, of, open, logView, guard, eligible, onDecided, href, hiddenFrom };
}

function describe(c, lang) {
  return [{ label: { en: 'Request', th: 'คำขอ' }, value: REQUESTS[kindOf(c.payload)].value[lang === 'th' ? 'th' : 'en'] }];
}

function flowFor(db) {
  const f = db ? flows.get(db) : null;
  if (!f) throw failure('record_photos_not_ready');
  return f;
}

function registerType(registry) {
  registry.registerType(TYPE, {
    feature: FEATURE,
    name: { en: 'Student record photo', th: 'รูปถ่ายระเบียนประวัติ' },
    defaultSteps: STEPS,
    describe,
    href: (c, user, { db }) => flowFor(db).href(c, user),
    actions: ['approve', 'reject'],
    guard: (c, opts) => flowFor(opts.db).guard(c, opts),
    eligible: (c, user, { db }) => flowFor(db).eligible(c, user),
    cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId,
    hiddenFrom: (c, user, { db }) => flowFor(db).hiddenFrom(c, user),
    currentUnit: subjectUnit,
    onDecided: (c, { db }) => flowFor(db).onDecided(c),
  });
}

function attach(ctx) {
  if (flows.has(ctx.db)) return flows.get(ctx.db);
  const made = createRecordPhotoFlow({
    db: ctx.db, access: ctx.access, uploads: ctx.uploads, settings: ctx.settings, features: ctx.features, demoGuard: ctx.demoGuard,
    engine: () => ctx.workflow || null,
  });
  flows.set(ctx.db, made);
  return made;
}

module.exports = { TYPE, FEATURE, AREA, REMOVAL, STEPS, MIN_WIDTH, attach, registerType, createRecordPhotoFlow, flowFor, avatarByRecord, splitBody, parseCrop, view };
