'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const { createBase, sha } = require('../exams/common');
const { textMissing } = require('../languages');
const { DEFAULTS, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');
const appEvents = require('../events');

const DB_METHODS = ['getAnnouncement', 'saveAnnouncement', 'listAnnouncementsFor', 'countAnnouncementsFor', 'listSentAnnouncements', 'countSentAnnouncements',
  'announcementAudience', 'countAnnouncementAudience', 'addAnnouncementPeople', 'markAnnouncement', 'listAnnouncementPeople', 'countAnnouncementPeople', 'unackedFor'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const BODY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

const todayOf = (settings, ms = Date.now()) => BR.dayOf(ms, AR.settingsOf(settings).timezone);

function readerItem(a) {
  return {
    id: a.id, title: a.title, body: a.body, important: a.important === true, publishedAt: a.publishedAt, editedAt: a.editedAt || null,
    requireAck: a.requireAck === true, ackBy: a.ackBy || null, expiresOn: a.expiresOn || null, readAt: a.readAt || null, ackAt: a.ackAt || null,
  };
}

function createAnnouncements({ db, settings, access, features = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'announcements', tag: 'announcements' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.dayStart = (date) => BR.instantOf(date, '00:00', svc.timezone());
  svc.rights = createRights({ access });
  svc.config = () => svc.settingsOf('announcements', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  const plainText = (v, max) => svc.text(typeof v === 'string' ? v.replace(CONTROL, ' ') : v, max);
  const bodyText = (v, max) => svc.longText(typeof v === 'string' ? v.replace(BODY_CONTROL, '') : v, max);
  svc.plainText = plainText;

  svc.plain = (body, allowed) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.announcementOf = async (id) => (typeof id === 'string' && R.ID.test(id) ? db.getAnnouncement(id) : null);
  svc.unitOf = (a) => svc.rights.unitOf(a);

  function pair(th, en, max, read) {
    const out = {};
    const t = read(th, max);
    const e = read(en, max);
    if (t) out.th = t;
    if (e) out.en = e;
    return out;
  }

  svc.readContent = (given) => {
    const title = pair(given.titleTh, given.titleEn, 200, plainText);
    const body = pair(given.bodyTh, given.bodyEn, 2000, bodyText);
    const fields = {};
    if (textMissing(title, settings)) fields.title = 'required';
    if (given.important !== undefined && typeof given.important !== 'boolean') fields.important = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { title, body: Object.keys(body).length ? body : null };
  };

  svc.readDates = (given, { requireAck, cur = null }) => {
    const today = svc.today();
    const fields = {};
    let expiresOn = cur ? cur.expiresOn : R.addDays(today, svc.config().defaultExpiryDays);
    if (given.expiresOn === null || given.expiresOn === '') expiresOn = null;
    else if (given.expiresOn !== undefined) {
      const from = cur ? String(cur.publishedAt || '').slice(0, 10) || today : today;
      if (!R.validDate(given.expiresOn) || given.expiresOn <= today || given.expiresOn > R.addDays(from, R.MAX_AHEAD_DAYS)) fields.expiresOn = 'invalid';
      else expiresOn = given.expiresOn;
    }
    let ackBy = cur ? cur.ackBy : null;
    if (given.ackBy === null || given.ackBy === '') ackBy = null;
    else if (given.ackBy !== undefined) {
      if (!requireAck) fields.ackBy = 'needs_ack';
      else if (!R.validDate(given.ackBy) || given.ackBy < today) fields.ackBy = 'invalid';
      else ackBy = given.ackBy;
    }
    if (!fields.ackBy && !fields.expiresOn && ackBy && expiresOn && ackBy > expiresOn) fields.ackBy = 'after_expiry';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { expiresOn, ackBy: requireAck ? ackBy : null };
  };

  svc.readPublicPage = (given, kind, cur = null) => {
    if (given.publicPage === undefined) return cur ? cur.publicPage === true : false;
    if (typeof given.publicPage !== 'boolean' || (given.publicPage && kind !== 'everyone')) throw svc.invalid({ publicPage: 'invalid' });
    return given.publicPage;
  };

  svc.officeItem = (a, user) => ({
    id: a.id, title: a.title, body: a.body, important: a.important === true, publicPage: a.publicPage === true, publishedAt: a.publishedAt, editedAt: a.editedAt || null, unitId: svc.unitOf(a),
    audience: R.readAudienceLoose(a.audience), requireAck: a.requireAck === true, ackBy: a.ackBy || null, expiresOn: a.expiresOn || null, status: a.status,
    fanout: a.fanout, audienceCount: a.audienceCount || 0, readCount: a.readCount || 0, ackCount: a.ackCount || 0, mine: Boolean(user) && a.createdBy === user.id,
    withdrawnAt: a.withdrawnAt || null, version: a.version,
    canEdit: Boolean(user) && a.status === 'published' && svc.rights.editor(user, a), canPeople: Boolean(user) && svc.rights.seesPeople(user, a),
  });
  svc.readerItem = readerItem;

  svc.audit = (action, user, name) => settings.audit({ action, name, by: user ? user.id : 'system', byName: user ? user.name || '' : 'system' });

  require('./audience')(svc);
  require('./fanout')(svc);

  svc.createAnnouncement = async (user, body) => {
    if (!svc.rights.poster(user)) throw svc.fail(403, 'forbidden');
    const given = svc.plain(body, R.CREATE_FIELDS);
    let idem = null;
    if (given.idemKey !== undefined) {
      if (typeof given.idemKey !== 'string' || !R.IDEM_KEY.test(given.idemKey)) throw svc.invalid({ idemKey: 'invalid' });
      idem = { key: given.idemKey, hash: sha(given) };
      const before = (await db.listSentAnnouncements({ idemKey: idem.key, limit: 1 }))[0];
      if (before) {
        if (before.idemHash !== idem.hash || before.createdBy !== user.id) throw svc.fail(409, 'idempotency_mismatch');
        return { announcement: svc.officeItem(before, user), existing: true };
      }
    }
    if (given.requireAck !== undefined && typeof given.requireAck !== 'boolean') throw svc.invalid({ requireAck: 'invalid' });
    const content = svc.readContent(given);
    const aud = given.audience === undefined ? { kind: 'everyone', roles: [], unitIds: [], admitYears: [], sectionIds: [], curriculumIds: [] } : svc.readAudience(given.audience);
    const requireAck = given.requireAck === true;
    const dates = svc.readDates(given, { requireAck });
    const publicPage = svc.readPublicPage(given, aud.kind);
    const checked = await svc.checkAudience(user, aud);
    const cfg = svc.config();
    const sent = await db.countSentAnnouncements({ createdBy: user.id, since: svc.dayStart(svc.today()) });
    if (sent >= cfg.postsPerDay) throw svc.fail(429, 'too_many_posts');
    const count = await db.countAnnouncementAudience({ audience: svc.expand(checked.audience) });
    const needsFanout = checked.audience.kind === 'groups' || requireAck;
    if (needsFanout && !count) throw svc.fail(400, 'audience_empty');
    const row = {
      id: `ann_${crypto.randomUUID()}`, ...content, important: given.important === true, publicPage, publishedAt: svc.nowIso(), unitId: checked.unitId, audience: checked.audience,
      requireAck, ackBy: dates.ackBy, expiresOn: dates.expiresOn, status: 'published', fanout: needsFanout ? 'pending' : 'none', fanoutAfter: '', audienceCount: count,
      createdBy: user.id, editedAt: null, withdrawnBy: null, withdrawnAt: null, idemKey: idem ? idem.key : null, idemHash: idem ? idem.hash : null,
    };
    let saved;
    try {
      saved = await db.saveAnnouncement(row, { expectedVersion: 0 });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'idem' && idem) {
        const won = (await db.listSentAnnouncements({ idemKey: idem.key, limit: 1 }))[0];
        if (won && won.idemHash === idem.hash && won.createdBy === user.id) return { announcement: svc.officeItem(won, user), existing: true };
        throw svc.fail(409, 'idempotency_mismatch');
      }
      throw err;
    }
    svc.audit('announcement_created', user, `${saved.id} ${checked.audience.kind}${requireAck ? ' ack' : ''} ${count}`);
    if (saved.fanout === 'none') appEvents.emit('announcement.published', { announcementId: saved.id, audienceKind: saved.audience && saved.audience.kind });
    if (needsFanout && count <= R.CHUNK) saved = (await svc.fanoutOne(saved, 2)) || saved;
    return { announcement: svc.officeItem(saved, user), existing: false };
  };

  async function editable(user, id) {
    const cur = await svc.announcementOf(id);
    if (!cur || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (!svc.rights.editor(user, cur)) {
      if (svc.rights.seesPeople(user, cur)) throw svc.fail(403, 'forbidden');
      throw svc.fail(404, 'not_found');
    }
    return cur;
  }

  const versionCheck = (given, cur, required) => {
    if (given.version === undefined && !required) return;
    if (!Number.isInteger(given.version) || given.version < 1) throw svc.invalid({ version: 'invalid' });
    if (given.version !== cur.version) throw svc.fail(409, 'announcement_changed');
  };

  async function store(next, cur) {
    try {
      return await db.saveAnnouncement(next, { expectedVersion: cur.version });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'version') throw svc.fail(409, 'announcement_changed');
      throw err;
    }
  }

  svc.updateAnnouncement = async (user, id, body) => {
    const cur = await editable(user, id);
    const given = svc.plain(body, R.EDIT_FIELDS);
    versionCheck(given, cur, false);
    if (cur.status === 'withdrawn') throw svc.fail(409, 'withdrawn');
    if (given.audience !== undefined && !R.sameAudience(svc.readAudience(given.audience), cur.audience)) throw svc.fail(409, 'audience_locked');
    if (given.requireAck !== undefined && given.requireAck !== cur.requireAck) throw svc.fail(409, 'audience_locked');
    const content = svc.readContent(given);
    const dates = svc.readDates(given, { requireAck: cur.requireAck, cur });
    const important = given.important === undefined ? cur.important : given.important === true;
    const publicPage = svc.readPublicPage(given, cur.audience && cur.audience.kind, cur);
    const textChanged = sha(content.title || null) !== sha(cur.title || null) || sha(content.body || null) !== sha(cur.body || null);
    if (textChanged && (await db.countAnnouncementPeople({ id: cur.id, state: 'acked' })) > 0) throw svc.fail(409, 'has_acknowledgements');
    const changed = textChanged || important !== cur.important || publicPage !== (cur.publicPage === true) || dates.expiresOn !== cur.expiresOn || dates.ackBy !== cur.ackBy;
    if (!changed) return { announcement: svc.officeItem(cur, user) };
    const saved = await store({ ...cur, ...content, important, publicPage, ...dates, editedAt: svc.nowIso() }, cur);
    svc.audit('announcement_updated', user, saved.id);
    return { announcement: svc.officeItem(saved, user) };
  };

  svc.withdrawAnnouncement = async (user, id, body) => {
    const cur = await editable(user, id);
    const given = svc.plain(body, ['version']);
    versionCheck(given, cur, true);
    if (cur.status === 'withdrawn') return { announcement: svc.officeItem(cur, user) };
    const saved = await store({ ...cur, status: 'withdrawn', withdrawnBy: user.id, withdrawnAt: svc.nowIso() }, cur);
    svc.audit('announcement_withdrawn', user, saved.id);
    return { announcement: svc.officeItem(saved, user) };
  };

  svc.deleteAnnouncement = async (user, id, body) => {
    const cur = await editable(user, id);
    const given = svc.plain(body, ['version']);
    versionCheck(given, cur, false);
    if (R.readAudienceLoose(cur.audience).kind !== 'everyone' || cur.requireAck || (await db.countAnnouncementPeople({ id: cur.id })) > 0) throw svc.fail(409, 'has_readers');
    if (!(await db.deleteAnnouncement(cur.id))) throw svc.fail(409, 'has_readers');
    svc.audit('announcement_deleted', user, cur.id);
    return { ok: true };
  };

  svc.sentList = async (user, query) => {
    if (!svc.rights.poster(user)) throw svc.fail(403, 'forbidden');
    const tree = access.tree();
    const root = svc.rights.root(user);
    const scope = root ? null : svc.rights.postScope(user);
    const unitId = svc.get(query, 'unitId');
    let unitIds = scope;
    if (unitId) {
      if (!tree.byId.has(unitId) || (scope !== null && !scope.includes(unitId))) throw svc.fail(404, 'not_found');
      unitIds = [...tree.descendants(unitId)];
    }
    const status = svc.get(query, 'status');
    if (status && !['published', 'withdrawn'].includes(status)) throw svc.invalid({ status: 'invalid' });
    const filter = {
      ...(unitIds ? { unitIds, rootId: tree.rootId, ...(unitId ? {} : { own: user.id }) } : {}),
      ...(svc.get(query, 'mine') === '1' ? { createdBy: user.id } : {}),
      ...(status ? { status } : {}),
      ...(svc.get(query, 'q') ? { q: plainText(svc.get(query, 'q'), 80) } : {}),
    };
    const page = svc.pageOf(query);
    const [items, total] = await Promise.all([db.listSentAnnouncements({ ...filter, ...page }), db.countSentAnnouncements(filter)]);
    const out = items.map((a) => svc.officeItem(a, user));
    return { items: out, total, announcements: out };
  };

  async function readable(user, id) {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const a = await svc.announcementOf(id);
    if (!a) throw svc.fail(404, 'not_found');
    const row = await db.markAnnouncement({ id: a.id, userId: user.id });
    const open = (R.readAudienceLoose(a.audience).kind === 'everyone' && !a.requireAck) || Boolean(row && row.recipient);
    if (!open || a.fanout === 'pending') throw svc.fail(404, 'not_found');
    if (a.status === 'withdrawn') throw svc.fail(409, 'withdrawn');
    if (a.expiresOn && a.expiresOn < svc.today()) throw svc.fail(404, 'not_found');
    return { a, row };
  }

  svc.mine = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const page = svc.pageOf(query);
    const today = svc.today();
    const [items, total] = await Promise.all([db.listAnnouncementsFor({ userId: user.id, today, ...page }), db.countAnnouncementsFor({ userId: user.id, today })]);
    const out = items.map(readerItem);
    return { items: out, total, announcements: out };
  };

  svc.detail = async (user, id) => {
    const { a, row } = await readable(user, id);
    return { announcement: readerItem({ ...a, readAt: row ? row.readAt : null, ackAt: row ? row.ackAt : null }) };
  };

  svc.markRead = async (user, id) => {
    const { a } = await readable(user, id);
    const row = await db.markAnnouncement({ id: a.id, userId: user.id, read: true, at: svc.nowIso() });
    return { readAt: row.readAt };
  };

  svc.acknowledge = async (user, id) => {
    const { a, row } = await readable(user, id);
    if (!a.requireAck || !row || !row.recipient) throw svc.fail(409, 'not_recipient');
    try {
      const done = await db.markAnnouncement({ id: a.id, userId: user.id, ack: true, at: svc.nowIso() });
      return { ackAt: done.ackAt };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'not_recipient') throw svc.fail(409, 'not_recipient');
      throw err;
    }
  };

  async function peopleOf(user, id) {
    const a = await svc.announcementOf(id);
    if (!a || !svc.rights.seesPeople(user, a)) throw svc.fail(404, 'not_found');
    return a;
  }

  function peopleFilter(a, query) {
    const state = svc.get(query, 'state');
    if (state && !R.STATES.includes(state)) throw svc.invalid({ state: 'invalid' });
    const q = plainText(svc.get(query, 'q'), 80);
    return { id: a.id, ...(state ? { state } : {}), ...(q ? { q } : {}) };
  }

  const unitAt = (id) => (id ? access.tree().byId.get(id) : null) || { code: '', name: null };
  const personRow = (p) => ({ userId: p.userId, name: p.name, studentId: p.studentId, unit: unitAt(p.unitId).code, unitName: unitAt(p.unitId).name, unitId: p.unitId, recipient: p.recipient, readAt: p.readAt, ackAt: p.ackAt });

  svc.people = async (user, id, query) => {
    const a = await peopleOf(user, id);
    const filter = peopleFilter(a, query);
    const page = svc.pageOf(query);
    const [items, total] = await Promise.all([db.listAnnouncementPeople({ ...filter, ...page }), db.countAnnouncementPeople(filter)]);
    return { items: items.map(personRow), total, announcement: { id: a.id, audienceCount: a.audienceCount, requireAck: a.requireAck, ackBy: a.ackBy } };
  };

  svc.peopleCsv = async (user, id, query) => {
    const a = await peopleOf(user, id);
    const filter = peopleFilter(a, query);
    const out = [];
    for (let offset = 0; offset < 50000; offset += R.CHUNK) {
      const chunk = await db.listAnnouncementPeople({ ...filter, limit: R.CHUNK, offset });
      out.push(...chunk.map(personRow));
      if (chunk.length < R.CHUNK) break;
    }
    svc.audit('announcement_people_exported', user, `${a.id} ${out.length}`);
    return { announcement: a, rows: out };
  };

  svc.session = async (user) => {
    const read = svc.rights.active(user);
    const unacked = read ? await db.countAnnouncementsFor({ userId: user.id, today: svc.today(), unacked: true }) : 0;
    return { read, post: svc.rights.poster(user), unacked };
  };

  require('./notices')(svc);
  require('./attention')(svc);

  return svc;
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createAnnouncements({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features }));
  return byCtx.get(ctx);
}

async function listFor({ db, settings }, user, limit) {
  if (typeof db.listAnnouncementsFor !== 'function') return db.listAnnouncements({ limit });
  if (!user || user.active === false) return [];
  return (await db.listAnnouncementsFor({ userId: user.id, today: todayOf(settings), limit })).map(readerItem);
}

module.exports = { createAnnouncements, forCtx, listFor, supported, todayOf, DB_METHODS };
