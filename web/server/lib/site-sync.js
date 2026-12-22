'use strict';

/**
 * Keeps the university pages (/edu) in the database when it can hold them (PostgreSQL: listSiteFiles,
 * readSiteFile, writeSiteFile, deleteSiteFiles). The pages still work from the site folder on disk
 * (web/data/site) as before; that folder becomes a copy of the database:
 *
 *   start-up  1. restore(): the folder is made equal to the database (written, and files the database no
 *                longer has are removed). The very first time the database is empty: nothing is removed.
 *             2. the page stores start (and may tidy their files: old post names get numbers)
 *             3. pushAll(): every file that differs from the database is sent, so the first start imports
 *                everything that was on disk and nothing made during start-up is missed
 *   running   every change is written through: wrap() puts a hook on each store method that writes a file
 *
 * Settings for those pages (menus, slides, footer: sitePages; the front page: landing) are kept under
 * "@settings/<name>" and put back into the settings at start-up.
 * A failed database write is logged loudly and retried at the next start (pushAll), never lost silently.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SETTINGS_KEYS = ['sitePages', 'landing'];
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const SAFE = /^(?:[a-z0-9][a-z0-9._-]{0,80}\/){0,4}[a-z0-9][a-z0-9._-]{0,120}$/i; // relative, no "..", no backslashes

function supported(db) {
  return ['listSiteFiles', 'readSiteFile', 'writeSiteFile', 'deleteSiteFiles'].every((m) => typeof db[m] === 'function');
}

function createSiteSync({ db, siteDir, settings }) {
  const root = path.resolve(siteDir);
  const full = (rel) => {
    if (!SAFE.test(rel) || rel.split('/').includes('..')) throw new Error(`bad site path ${rel}`);
    const f = path.resolve(root, ...rel.split('/'));
    if (!f.startsWith(root + path.sep)) throw new Error(`bad site path ${rel}`);
    return f;
  };
  const isTemp = (name) => /\.tmp$/.test(name);

  /** Every file under the site folder, as "a/b/c" paths. */
  function walk(dir = root, prefix = '') {
    let out = [];
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) out = out.concat(walk(path.join(dir, e.name), rel));
      else if (e.isFile() && !isTemp(e.name) && SAFE.test(rel)) out.push(rel);
    }
    return out;
  }

  // Writes go one after another, so a quick save-then-delete never arrives in the wrong order.
  let queue = Promise.resolve();
  const later = (label, fn) => {
    queue = queue.then(fn).catch((err) => console.error(`[site-db] could not save ${label} to the database: ${err.message} (it will be sent again at the next start)`));
    return queue;
  };

  async function restore() {
    const stored = await db.listSiteFiles();
    const files = stored.filter((f) => !f.path.startsWith('@'));
    if (!stored.length) return { restored: 0, removed: 0, first: true };
    // Only page settings in the database and no files yet (the files were never sent): the folder on disk is
    // the only copy, so nothing is removed or replaced; pushAll() sends it. The settings still come back below.
    const filesFirst = !files.length;
    let restored = 0;
    const keep = new Set(files.map((f) => f.path));
    for (const f of files) {
      const target = full(f.path);
      const onDisk = fs.existsSync(target) ? sha(fs.readFileSync(target)) : '';
      if (onDisk === f.sha256) continue;
      const buf = await db.readSiteFile(f.path);
      if (!buf) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
      restored += 1;
    }
    let removed = 0;
    for (const rel of filesFirst ? [] : walk()) {
      if (!keep.has(rel)) {
        fs.rmSync(full(rel), { force: true });
        removed += 1;
      }
    }
    // Settings of these pages: the database copy wins.
    const next = { ...settings.getOverrides() };
    let changed = false;
    for (const key of SETTINGS_KEYS) {
      const buf = stored.some((f) => f.path === `@settings/${key}`) ? await db.readSiteFile(`@settings/${key}`) : null;
      if (buf) {
        next[key] = JSON.parse(buf.toString('utf8'));
        changed = true;
      }
    }
    if (changed) settings.saveOverrides(next);
    return { restored, removed, first: false };
  }

  async function pushAll() {
    const stored = new Map((await db.listSiteFiles()).map((f) => [f.path, f.sha256]));
    let sent = 0;
    for (const rel of walk()) {
      const buf = fs.readFileSync(full(rel));
      const sum = sha(buf);
      if (stored.get(rel) === sum) continue;
      await db.writeSiteFile(rel, buf, sum);
      sent += 1;
    }
    const overrides = settings.getOverrides();
    for (const key of SETTINGS_KEYS) {
      if (overrides[key] === undefined) continue;
      const buf = Buffer.from(JSON.stringify(overrides[key]), 'utf8');
      const sum = sha(buf);
      if (stored.get(`@settings/${key}`) === sum) continue;
      await db.writeSiteFile(`@settings/${key}`, buf, sum);
      sent += 1;
    }
    return sent;
  }

  /** Sends one file as it is on disk now (or deletes it from the database when it is gone). */
  const file = (rel) => later(rel, async () => {
    const target = full(rel);
    if (!fs.existsSync(target)) return db.deleteSiteFiles(rel);
    const buf = fs.readFileSync(target);
    return db.writeSiteFile(rel, buf, sha(buf));
  });
  const removeTree = (prefix) => later(prefix, () => db.deleteSiteFiles(prefix.endsWith('/') ? prefix : `${prefix}/`));

  /** Puts write-through hooks on the stores. Each hook runs after the store method did its work. */
  let stopViews = () => {};
  function wrap({ sitePages, facultySites, siteFiles }) {
    const after = (obj, name, then) => {
      const original = obj[name].bind(obj);
      obj[name] = (...args) => {
        const result = original(...args);
        try {
          then(result, ...args);
        } catch (err) {
          console.error(`[site-db] ${name}: ${err.message}`);
        }
        return result;
      };
    };
    after(sitePages, 'save', (r) => file(`pages/${r.slug}.json`));
    after(sitePages, 'remove', (ok, slug) => file(`pages/${slug}.json`));
    after(sitePages, 'nextNumber', () => file('ids.json'));
    after(sitePages, 'saveMedia', (r) => file(`media/${r.file}`));
    after(sitePages, 'removeMedia', (ok, name) => { if (ok) file(`media/${name}`); });
    // Read counts are written to disk every few seconds by the store; send them on the same rhythm.
    let lastViews = '';
    const views = setInterval(() => {
      try {
        const now = sha(fs.readFileSync(full('views.json')));
        if (now !== lastViews) {
          lastViews = now;
          file('views.json');
        }
      } catch { /* no reads yet */ }
    }, 30000);
    views.unref();
    stopViews = () => clearInterval(views);
    after(facultySites, 'save', (r) => file(`faculties/${r.code}/site.json`));
    after(facultySites, 'remove', (ok, code) => removeTree(`faculties/${code}/`));
    after(facultySites, 'saveMedia', (r, code) => file(`faculties/${code}/media/${r.file}`));
    after(facultySites, 'removeMedia', (ok, code, name) => { if (ok) file(`faculties/${code}/media/${name}`); });
    after(siteFiles, 'save', (r, name) => file(name));
    after(siteFiles, 'remove', (r, name) => { if (name) file(name); });
    // Settings of these pages (menus, slides, footer, front page).
    const saveOverrides = settings.saveOverrides.bind(settings);
    settings.saveOverrides = (next) => {
      const before = settings.getOverrides();
      saveOverrides(next);
      for (const key of SETTINGS_KEYS) {
        if (next[key] !== undefined && JSON.stringify(next[key]) !== JSON.stringify(before[key])) {
          const buf = Buffer.from(JSON.stringify(next[key]), 'utf8');
          later(`@settings/${key}`, () => db.writeSiteFile(`@settings/${key}`, buf, sha(buf)));
        }
      }
    };
  }

  return { restore, pushAll, wrap, flush: () => queue, stop: () => stopViews() };
}

module.exports = { createSiteSync, supported };
