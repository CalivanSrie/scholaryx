'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { RateLimited } = require('../rate-limits');
const { confirmWith } = require('../proof');
const S = require('./sections');
const { buildZip } = require('./build');
const { createExportArea, hasKey } = require('./files');

const FEATURE = 'dataExport';
const DB_METHODS = ['getDataExport', 'latestDataExport', 'listDataExports', 'countDataExports', 'saveDataExport', 'claimDataExport', 'takeDataExportDownload'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const ACTIVE = new Set(['queued', 'building', 'ready']);
const DAY_MS = 24 * 3600e3;
const KEEP_DAYS = 7;
const MAX_DOWNLOADS = 3;
const STALE_MS = 15 * 60e3;
const ID = /^dx_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDEM = /^[A-Za-z0-9_-]{16,80}$/;
const SHA = /^[a-f0-9]{64}$/;

function createDataExport({ db, settings, access, features = null, ctx = null, log = console }) {
  const svc = { db, settings, access, features, log, FEATURE, sections: S };
  svc.ctx = ctx || { db, settings, access, features };
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.sectionMs = undefined;
  svc.maxBytes = undefined;
  svc.featureOn = (key) => !key || !features || typeof features.on !== 'function' || features.on(key);
  svc.area = settings && settings.privateDir ? createExportArea(settings.privateDir) : null;
  svc.on = () => supported(db) && svc.featureOn(FEATURE) && Boolean(svc.area) && hasKey();
  svc.fail = (status, code) => new HttpError(status, code);
  svc.held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  svc.active = (user) => Boolean(user) && user.active !== false && !svc.held(user);
  svc.audit = (entry, by) => {
    try {
      settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });
    } catch (err) {
      log.warn(`[data-export] audit failed: ${(err && err.code) || 'error'}`);
    }
  };

  svc.live = (section) => {
    if (!section || !svc.featureOn(section.feature)) return false;
    try {
      return !section.ready || section.ready(svc.ctx) === true;
    } catch {
      return false;
    }
  };
  svc.liveSections = () => S.list().filter(svc.live);

  svc.view = (row) => row && {
    id: row.id, status: row.status, sections: row.sections, size: row.status === 'ready' ? row.size : 0, error: row.status === 'failed' ? row.error : null,
    createdAt: row.createdAt, readyAt: row.readyAt, expiresAt: row.status === 'ready' ? row.expiresAt : null, downloads: row.downloads,
    downloadsLeft: row.status === 'ready' ? Math.max(0, MAX_DOWNLOADS - row.downloads) : 0, byOffice: Boolean(row.preparedBy), version: row.version,
  };

  svc.nextAllowed = (latest) => (latest ? new Date(Date.parse(latest.createdAt) + DAY_MS).toISOString() : null);

  svc.me = async (user) => {
    if (!svc.active(user)) throw svc.fail(404, 'not_found');
    const latest = await db.latestDataExport({ userId: user.id });
    const next = svc.nextAllowed(latest);
    return {
      current: svc.view(latest),
      sections: svc.liveSections().map((s) => ({ key: s.key, name: s.name })),
      nextAt: next && Date.parse(next) > svc.clock() ? next : null,
      keepDays: KEEP_DAYS,
      maxDownloads: MAX_DOWNLOADS,
      confirmWith: confirmWith(user),
    };
  };

  svc.request = async (subject, body = {}, { by = null } = {}) => {
    if (!svc.on() || !svc.active(subject)) throw svc.fail(404, 'not_found');
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    if (Object.keys(given).some((k) => k !== 'idemKey')) throw svc.fail(400, 'invalid_fields');
    const idemKey = given.idemKey === undefined || given.idemKey === null ? null : given.idemKey;
    if (idemKey !== null && (typeof idemKey !== 'string' || !IDEM.test(idemKey))) throw Object.assign(svc.fail(400, 'invalid_fields'), { fields: { idemKey: 'invalid' } });
    const latest = await db.latestDataExport({ userId: subject.id });
    if (idemKey && latest && latest.idemKey === idemKey && !latest.preparedBy) return { export: svc.view(latest), created: false };
    if (latest && ACTIVE.has(latest.status)) throw svc.fail(409, 'export_active');
    if (latest) {
      const wait = Date.parse(latest.createdAt) + DAY_MS - svc.clock();
      if (wait > 0) throw new RateLimited('once_a_day', Math.max(1, Math.ceil(wait / 1000)));
    }
    const row = {
      id: `dx_${crypto.randomUUID()}`, userId: subject.id, preparedBy: by ? by.id : null, status: 'queued', sections: svc.liveSections().map((s) => s.key),
      fileId: null, size: 0, sha256: null, error: null, idemKey: by ? null : idemKey, createdAt: svc.nowIso(), readyAt: null, expiresAt: null, downloads: 0,
    };
    let saved;
    try {
      saved = await db.saveDataExport(row, { expectedVersion: 0 });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT') throw svc.fail(409, 'export_active');
      throw err;
    }
    if (by) svc.audit({ action: 'data_export_prepared', name: `${saved.id} for=${subject.id}` }, by);
    else svc.audit({ action: 'data_export_requested', name: saved.id }, subject);
    return { export: svc.view(saved), created: true };
  };

  svc.download = async (user, id, { prove }) => {
    if (!svc.on() || !svc.active(user)) throw svc.fail(404, 'not_found');
    if (typeof id !== 'string' || !ID.test(id)) throw svc.fail(404, 'not_found');
    const row = await db.getDataExport(id);
    if (!row || row.userId !== user.id) throw svc.fail(404, 'not_found');
    const check = (r) => {
      if (r.status !== 'ready' || !r.expiresAt || Date.parse(r.expiresAt) <= svc.clock()) throw svc.fail(409, 'not_ready');
      if (r.downloads >= MAX_DOWNLOADS) throw svc.fail(409, 'downloads_used');
    };
    check(row);
    await prove();
    const taken = await db.takeDataExportDownload({ id: row.id, userId: user.id, at: svc.nowIso() });
    if (!taken) {
      check((await db.getDataExport(id)) || { status: 'expired' });
      throw svc.fail(409, 'not_ready');
    }
    const buffer = await svc.area.read(user.id, taken.fileId);
    if (!buffer || !SHA.test(taken.sha256 || '') || crypto.createHash('sha256').update(buffer).digest('hex') !== taken.sha256) throw svc.fail(409, 'not_ready');
    svc.audit({ action: 'data_export_downloaded', name: taken.id }, user);
    const day = (taken.readyAt || svc.nowIso()).slice(0, 10);
    return { buffer, name: `scholaryx-my-data-${day}.zip`, export: svc.view(taken) };
  };

  let building = false;
  svc.runBuild = async () => {
    if (!svc.on()) return { skipped: 'off' };
    if (building) return { skipped: 'busy' };
    building = true;
    try {
      const stale = await db.listDataExports({ statuses: ['building'], updatedBefore: new Date(svc.clock() - STALE_MS).toISOString(), limit: 50 });
      for (const r of stale) await db.saveDataExport({ ...r, status: 'failed', error: 'interrupted' }, { expectedVersion: r.version }).catch(() => null);
      const row = await db.claimDataExport();
      if (!row) return { built: 0 };
      const done = await svc.buildOne(row);
      return { built: 1, status: done.status, error: done.error || null };
    } finally {
      building = false;
    }
  };

  svc.buildOne = async (row) => {
    const user = await db.findUserById(row.userId);
    const finish = (patch) => db.saveDataExport({ ...row, ...patch }, { expectedVersion: row.version });
    if (!svc.active(user)) return finish({ status: 'failed', error: 'account_unavailable' });
    let made;
    try {
      const out = await buildZip(svc.ctx, user, row.sections, { exportId: row.id, now: () => new Date(svc.clock()), live: svc.live, sectionMs: svc.sectionMs, maxBytes: svc.maxBytes });
      made = await svc.area.save(user.id, out.zip);
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[a-z_]{1,40}$/.test(err.code) ? err.code : 'build_failed';
      log.warn(`[data-export] an export could not be built: ${code}`);
      return finish({ status: 'failed', error: code });
    }
    const readyAt = svc.nowIso();
    try {
      return await finish({ status: 'ready', fileId: made.fileId, size: made.size, sha256: made.sha256, error: null, readyAt, expiresAt: new Date(svc.clock() + KEEP_DAYS * DAY_MS).toISOString() });
    } catch (err) {
      await svc.area.remove(user.id, made.fileId);
      throw err;
    }
  };

  svc.runCleanup = async () => {
    if (!supported(db) || !svc.area) return { skipped: 'off' };
    let expired = 0;
    for (let round = 0; round < 50; round += 1) {
      const list = await db.listDataExports({ statuses: ['ready'], expiresBefore: svc.nowIso(), limit: 200 });
      if (!list.length) break;
      for (const r of list) {
        if (r.fileId) await svc.area.remove(r.userId, r.fileId);
        await db.saveDataExport({ ...r, status: 'expired', fileId: null }, { expectedVersion: r.version }).then(() => { expired += 1; }).catch(() => null);
      }
      if (list.length < 200) break;
    }
    return { expired };
  };

  svc.session = (user) => ({ use: svc.active(user) && svc.on() });

  require('./notices')(svc);
  return svc;
}

const byDb = new WeakMap();

function forCtx(ctx) {
  if (!byDb.has(ctx.db)) byDb.set(ctx.db, createDataExport({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx }));
  return byDb.get(ctx.db);
}

async function prepareFor(ctx, { userId, by } = {}) {
  const x = forCtx(ctx);
  if (!x.on() || !by || typeof userId !== 'string' || !userId) throw x.fail(404, 'not_found');
  const subject = await ctx.db.findUserById(userId);
  if (!subject) throw x.fail(404, 'not_found');
  return x.request(subject, {}, { by });
}

module.exports = {
  createDataExport, forCtx, prepareFor, supported, DB_METHODS, defineSection: S.defineSection, FEATURE, KEEP_DAYS, MAX_DOWNLOADS, DAY_MS,
};
