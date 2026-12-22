'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pageLang, SLUG } = require('./site-pages');
const { homeLang, facultyPageLang, CODE } = require('./faculty-sites');
const { BLOCK_TEXT_KEYS, isPlain, isLegacy } = require('./site-text');
const { keepOwnerOnly } = require('./owner-only');

const MAX_SAME_SECOND = 100;

function wrapKeys(record, keys, lang) {
  let out = record;
  for (const key of keys) if (isLegacy(record[key])) out = { ...out, [key]: { [lang]: record[key] } };
  return out;
}

function mapKept(list, fn) {
  if (!Array.isArray(list)) return list;
  const next = list.map((item) => (isPlain(item) ? fn(item) : item));
  return next.some((item, i) => item !== list[i]) ? next : list;
}

function wrapBlocks(record, lang) {
  const blocks = mapKept(record.blocks, (b) => wrapKeys(b, BLOCK_TEXT_KEYS, lang));
  return blocks === record.blocks ? record : { ...record, blocks };
}

function movePage(raw) {
  if (!isPlain(raw)) return raw;
  const lang = pageLang(raw);
  const keys = !Array.isArray(raw.blocks) && typeof raw.body === 'string' ? ['title', 'summary', 'body'] : ['title', 'summary'];
  return wrapBlocks(wrapKeys(raw, keys, lang), lang);
}

function moveFaculty(raw) {
  if (!isPlain(raw)) return raw;
  const lang = homeLang(raw);
  const out = wrapBlocks(wrapKeys(raw, ['intro'], lang), lang);
  const pages = mapKept(raw.pages, (page) => {
    const own = facultyPageLang(page);
    return wrapBlocks(wrapKeys(page, ['title'], own), own);
  });
  return pages === raw.pages ? out : { ...out, pages };
}

function listDir(dir, filter) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(filter).map((e) => e.name);
  } catch {
    return [];
  }
}

function changed(file, move) {
  try {
    const bytes = fs.readFileSync(file);
    const raw = JSON.parse(bytes.toString('utf8'));
    const next = move(raw);
    return next === raw ? null : { bytes, next };
  } catch {
    return null;
  }
}

function findLegacy(siteDir) {
  const found = [];
  const look = (rel, move) => {
    const change = changed(path.join(siteDir, ...rel.split('/')), move);
    if (change) found.push({ rel, ...change });
  };
  for (const name of listDir(path.join(siteDir, 'pages'), (e) => e.isFile() && e.name.endsWith('.json') && SLUG.test(e.name.slice(0, -5)))) look(`pages/${name}`, movePage);
  for (const code of listDir(path.join(siteDir, 'faculties'), (e) => e.isDirectory() && CODE.test(e.name))) look(`faculties/${code}/site.json`, moveFaculty);
  return found;
}

function newBackupFolder(backupDir) {
  const base = path.join(backupDir, `site-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')}-before-bilingual`);
  for (let n = 1; n <= MAX_SAME_SECOND; n += 1) {
    const dir = n === 1 ? base : `${base}-${n}`;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      return dir;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new Error('no free backup folder name');
}

function backUp(found, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  keepOwnerOnly(backupDir);
  const target = newBackupFolder(backupDir);
  for (const f of found) {
    const to = path.join(target, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    fs.writeFileSync(to, f.bytes, { flag: 'wx', mode: 0o600 });
    if (!fs.readFileSync(to).equals(f.bytes)) throw new Error(`the copy of ${f.rel} differs from the original`);
  }
  return target;
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function migrateSiteText({ siteDir, backupDir = '', backup = true, log = console }) {
  const found = findLegacy(siteDir);
  if (!found.length) return { moved: 0, backup: '', stopped: false };
  let saved = '';
  if (backup) {
    try {
      if (!backupDir) throw new Error('no backup folder');
      saved = backUp(found, backupDir);
    } catch (err) {
      log.error(`[site] the move of ${found.length} page(s) to text by language stopped, because the backup failed: ${err.message}. Nothing was rewritten or renumbered; the pages open as before and the move is tried again at the next start`);
      return { moved: 0, backup: '', stopped: true };
    }
  }
  let moved = 0;
  for (const f of found) {
    try {
      writeAtomic(path.join(siteDir, ...f.rel.split('/')), `${JSON.stringify(f.next, null, 2)}\n`);
      moved += 1;
    } catch (err) {
      log.error(`[site] could not rewrite ${f.rel} (${err.message}); it stays as it was and is tried again at the next start`);
    }
  }
  return { moved, backup: saved, stopped: false };
}

async function migrateSiteTextAtStart({ siteDir, backupDir = '', backup = true, siteSync = null, log = console }) {
  const result = migrateSiteText({ siteDir, backupDir, backup, log });
  if (result.moved && siteSync) await siteSync.pushAll();
  return result;
}

module.exports = { migrateSiteText, migrateSiteTextAtStart, findLegacy, movePage, moveFaculty };
