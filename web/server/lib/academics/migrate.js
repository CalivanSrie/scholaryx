'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const P = require('../permissions');
const L = require('./legacy');
const { keepOwnerOnly } = require('../owner-only');
const { backupDirFor } = require('../org-migrate');

const ACADEMIC = new Set(P.PERMISSIONS.filter((p) => p.feature === 'academics').map((p) => p.key));
const LATER = new Set(P.PERMISSIONS.filter((p) => p.feature === 'docgen').map((p) => p.key));
const KINDS = ['faculty', 'department', 'program'];

function stamp(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

function backupBeforeMove({ db, root, jsonFile, label = 'academics' }) {
  const dir = backupDirFor(root);
  if (db.name === 'json') {
    if (!jsonFile || !fs.existsSync(jsonFile)) return '';
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    keepOwnerOnly(dir);
    const target = path.join(dir, `scholaryx-json-${stamp()}-before-${label}.json`);
    fs.copyFileSync(jsonFile, target);
    fs.chmodSync(target, 0o600);
    return target;
  }
  if (db.name === 'postgres') {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'backup-postgres.js')], {
      cwd: root, env: { ...process.env, SCX_BACKUP_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error(`database backup failed: ${String(result.stderr || result.stdout || result.error || '').trim().split('\n').pop()}`);
    return dir;
  }
  return '';
}

async function moveTimetable({ db, access, settings, root = '', jsonFile = '', backup = true }) {
  if (typeof db.legacyTimetable !== 'function' || typeof db.markLegacyTimetableMoved !== 'function') return null;
  const legacy = await db.legacyTimetable();
  const terms = legacy ? Object.keys(legacy.terms) : [];
  if (!terms.length) return null;
  let saved = '';
  if (backup && root && !db.createdFromSeed) {
    try {
      saved = backupBeforeMove({ db, root, jsonFile });
    } catch (err) {
      if (db.name === 'json') throw err;
      console.warn(`[academics] ${err.message}; the timetable is copied without a backup (the old tables stay as they are)`);
    }
  }
  const tree = access.tree();
  const counts = { terms: 0, sections: 0, enrollments: 0 };
  for (const term of terms) {
    const t = legacy.terms[term];
    const termId = L.termIdOf(term);
    const courses = new Map();
    for (const c of t.courses || []) {
      const unit = c.faculty ? tree.byName(c.faculty, KINDS) : null;
      courses.set(c.code, { code: c.code, name: c.name, faculty: c.faculty || '', unitId: unit && unit.id !== tree.rootId ? unit.id : null });
    }
    const sections = (t.sections || []).filter((s) => s && s.courseCode && s.section);
    for (const s of sections) if (!courses.has(s.courseCode)) courses.set(s.courseCode, { code: s.courseCode, name: s.courseCode, faculty: '', unitId: null });
    const ids = new Set(sections.map((s) => L.sectionIdOf(termId, s.courseCode, s.section)));
    const enrollments = (t.enrollments || []).filter((e) => e && e.userId && ids.has(L.normalizeSectionId(e.sectionId)));
    await db.replaceTimetableTerm(term, { courses: [...courses.values()], sections });
    await db.replaceEnrollments(term, enrollments);
    await db.markLegacyTimetableMoved(term);
    counts.terms += 1;
    counts.sections += sections.length;
    counts.enrollments += enrollments.length;
  }
  const text = `terms ${counts.terms}, sections ${counts.sections}, enrolments ${counts.enrollments}${saved ? `; backup ${path.basename(saved)}` : ''}`;
  settings.audit({ action: 'timetable_moved', name: text, by: 'system', byName: 'system' });
  console.log(`[academics] the class timetable now uses the academic data: ${text}`);
  return counts;
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

async function grantRoles({ db, access, settings }) {
  if (typeof settings.getOverrides !== 'function' || typeof db.listRoles !== 'function' || typeof db.updateRole !== 'function') return [];
  const setup = settings.getOverrides().academicsSetup;
  if (setup && setup.roles === true) return [];
  const roles = await db.listRoles();
  const changed = [];
  for (const def of P.BUILT_IN_ROLES) {
    const added = def.permissions.filter((k) => ACADEMIC.has(k));
    const role = roles.find((r) => r.id === def.id);
    if (!added.length || !role) continue;
    const have = P.cleanPermissions(role.permissions);
    const others = (list) => list.filter((k) => !ACADEMIC.has(k) && !LATER.has(k));
    if (!sameSet(others(have), others(def.permissions))) continue;
    await db.updateRole(role.id, { permissions: P.cleanPermissions([...have, ...added]) });
    changed.push(`${role.id} +${added.join(' +')}`);
  }
  const overrides = settings.getOverrides();
  settings.saveOverrides({ ...overrides, academicsSetup: { ...(overrides.academicsSetup || {}), roles: true } });
  if (changed.length) {
    settings.audit({ action: 'academic_roles_granted', name: changed.join(', '), by: 'system', byName: 'system' });
    await access.reload(db);
  }
  return changed;
}

async function migrateAcademicsAtStart({ db, config, settings, access, jsonFile = '', backup = true }) {
  const roles = await grantRoles({ db, access, settings });
  const moved = await moveTimetable({ db, access, settings, root: config.root, jsonFile, backup });
  return { roles, moved };
}

module.exports = { moveTimetable, grantRoles, migrateAcademicsAtStart, backupBeforeMove };
