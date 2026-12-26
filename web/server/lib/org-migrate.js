'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const P = require('./permissions');
const { FACULTY_SUBTYPES, UNIT_CODE, facultyKey, newUnitId, createTree, legacyAssignments } = require('./org');
const { keepOwnerOnly } = require('./owner-only');

const MAX_USERS = 10000000;

const NAMED_SUBTYPES = [
  ['faculty', /^(คณะ|faculty\b)/i],
  ['school', /^(สำนักวิชา|วิทยาลัย|school\b|college\b)/i],
  ['division', /^(สำนักงาน|กอง|งาน|ศูนย์|ฝ่าย|หน่วย|office of\b|division of\b|cent(er|re) (of|for)\b)|\b(office|division|cent(er|re))$/i],
  ['institute', /^(สำนัก|สถาบัน|institute\b)|\binstitute$/i],
];

function subtypeByName(...names) {
  for (const name of names) {
    const found = NAMED_SUBTYPES.find(([, re]) => name && re.test(name));
    if (found) return found[0];
  }
  return 'faculty';
}

function universityName(branding = {}) {
  const inst = branding.institution || {};
  const en = String(inst.name || '').trim() || String(branding.appName || '').trim() || 'University';
  const th = String(inst.nameLocal || '').trim();
  return { en, th };
}

function facultyNames(users, sites) {
  const names = new Map();
  const add = (n, extra) => {
    const key = facultyKey(n);
    if (!key) return;
    if (!names.has(key)) names.set(key, { name: String(n).normalize('NFC').trim().replace(/\s+/g, ' '), ...extra });
    else if (extra && extra.site && !names.get(key).site) Object.assign(names.get(key), extra);
  };
  for (const s of sites) {
    const keys = [s.faculty && s.faculty.th, s.faculty && s.faculty.en].filter(Boolean);
    if (!keys.length) continue;
    add(keys[0], { site: s });
  }
  for (const u of users) {
    add(u.faculty);
    const en = typeof u.facultyEn === 'string' ? u.facultyEn.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
    const named = en ? names.get(facultyKey(u.faculty)) : null;
    if (named && !named.en) named.en = en;
    if (Array.isArray(u.staffFaculties)) u.staffFaculties.forEach((f) => add(f));
    if (u.teaching && Array.isArray(u.teaching.faculties)) u.teaching.faculties.forEach((f) => add(f));
  }
  return [...names.values()];
}

async function planOrgMigration({ db, appConfig = {}, branding = {}, sites = [] }) {
  const units = await db.listOrgUnits();
  const roles = await db.listRoles();
  const users = await db.listUsers({ orgUnitId: null, limit: MAX_USERS });
  const plan = { createRoles: [], createUnits: [], updateUnits: [], users: [] };
  const now = new Date().toISOString();

  const haveRole = new Set(roles.map((r) => r.id));
  for (const r of P.defaultRoles(appConfig)) if (!haveRole.has(r.id)) plan.createRoles.push(r);

  const codes = new Set(units.map((u) => u.code));
  const nextCode = (wanted, prefix) => {
    if (wanted && UNIT_CODE.test(wanted) && !codes.has(wanted)) {
      codes.add(wanted);
      return wanted;
    }
    for (let n = 1; ; n += 1) {
      const c = `${prefix}-${n}`;
      if (!codes.has(c)) {
        codes.add(c);
        return c;
      }
    }
  };
  const unit = (fields) => ({ subtype: '', siteCode: '', active: true, sort: 0, createdAt: now, updatedAt: now, ...fields, id: newUnitId() });

  let tree = createTree(units);
  let root = tree.root;
  if (!root) {
    root = unit({ kind: 'university', parentId: null, code: nextCode('university', 'university'), name: universityName(branding) });
    plan.createUnits.push(root);
  }
  const all = () => [...units, ...plan.createUnits];
  let campus = all().find((u) => u.kind === 'campus' && u.parentId === root.id && u.code === 'main')
    || all().find((u) => u.kind === 'campus' && u.parentId === root.id);
  if (!campus) {
    campus = unit({ kind: 'campus', parentId: root.id, code: nextCode('main', 'campus'), name: { en: 'Main campus', th: 'วิทยาเขตหลัก' } });
    plan.createUnits.push(campus);
  }

  tree = createTree(all());
  let sort = all().filter((u) => u.kind === 'faculty').length;
  for (const f of facultyNames(users, sites)) {
    const site = f.site || null;
    const found = (site && tree.bySiteCode(site.code)) || tree.byName(f.name) || (site && site.faculty.en && tree.byName(site.faculty.en));
    if (found) {
      if (site && !found.siteCode && !all().some((u) => u.siteCode === site.code)) {
        const pending = plan.createUnits.find((u) => u.id === found.id);
        if (pending) pending.siteCode = site.code;
        else plan.updateUnits.push({ id: found.id, patch: { siteCode: site.code } });
        found.siteCode = site.code;
      }
      continue;
    }
    sort += 1;
    const name = site ? { en: site.faculty.en || f.en || site.faculty.th, th: site.faculty.th || '' } : { en: f.en || f.name, th: f.name };
    plan.createUnits.push(unit({
      kind: 'faculty', parentId: campus.id, code: nextCode(site && site.code, 'faculty'), name,
      subtype: site && FACULTY_SUBTYPES.includes(site.kind) ? site.kind : subtypeByName(name.th, name.en), siteCode: site ? site.code : '', sort,
    }));
    tree = createTree(all());
  }

  tree = createTree(all());
  for (const u of users) {
    if (u.orgUnitId) continue;
    const a = legacyAssignments(u, tree);
    plan.users.push({ id: u.id, studentId: u.studentId, role: u.role, patch: { orgUnitId: a.orgUnitId, roles: a.roles } });
  }
  return plan;
}

const isEmpty = (plan) => !plan.createRoles.length && !plan.createUnits.length && !plan.updateUnits.length && !plan.users.length;

function describe(plan) {
  const lines = [];
  for (const r of plan.createRoles) lines.push(`role      + ${r.id} (${r.permissions.join(', ')})`);
  for (const u of plan.createUnits) lines.push(`unit      + ${u.kind} ${u.code} "${u.name.en}${u.name.th && u.name.th !== u.name.en ? ` / ${u.name.th}` : ''}"${u.siteCode ? ` site ${u.siteCode}` : ''}`);
  for (const u of plan.updateUnits) lines.push(`unit      ~ ${u.id} site ${u.patch.siteCode}`);
  const byRole = {};
  for (const u of plan.users) byRole[u.role] = (byRole[u.role] || 0) + 1;
  for (const [role, n] of Object.entries(byRole)) lines.push(`accounts  ${n} ${role}: home unit and roles`);
  return lines;
}

const summary = (plan) => `roles +${plan.createRoles.length}, units +${plan.createUnits.length}, units linked ${plan.updateUnits.length}, accounts ${plan.users.length}`;

async function applyOrgMigration(db, plan) {
  for (const r of plan.createRoles) {
    try {
      await db.createRole(r);
    } catch (err) {
      if (err.code !== 'SCX_CONFLICT') throw err;
    }
  }
  for (const u of plan.createUnits) await db.createOrgUnit(u);
  for (const u of plan.updateUnits) await db.updateOrgUnit(u.id, u.patch);
  for (const u of plan.users) await db.updateUser(u.id, u.patch);
}

function stamp(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

const backupDirFor = (root) => path.resolve(process.env.SCX_BACKUP_DIR || path.join(root, '..', 'scholaryx-backups'));

function backupBeforeMigration({ db, database, root, jsonFile }) {
  const dir = backupDirFor(root);
  if (db.name === 'json') {
    if (!jsonFile || !fs.existsSync(jsonFile)) return '';
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    keepOwnerOnly(dir);
    const target = path.join(dir, `scholaryx-json-${stamp()}-before-org-rbac.json`);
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
  if (database && database.adapter) throw new Error(`no automatic backup for the "${db.name}" database: back it up yourself, then run npm run migrate:org-rbac`);
  return '';
}

async function migrateAtStart({ db, config, settings, sites = [], jsonFile = '', backup: withBackup = true }) {
  const plan = await planOrgMigration({ db, appConfig: config.app, branding: config.branding, sites });
  if (isEmpty(plan)) return null;
  let backup = '';
  if (!db.createdFromSeed && withBackup) {
    try {
      backup = backupBeforeMigration({ db, database: config.database, root: config.root, jsonFile });
    } catch (err) {
      if (db.name === 'json') throw err;
      console.warn(`[org] ${err.message}; the organisation structure is added without a backup (nothing existing is changed or removed)`);
    }
  }
  await applyOrgMigration(db, plan);
  const text = `${summary(plan)}${backup ? `; backup ${path.basename(backup)}` : ''}`;
  settings.audit({ action: 'org_rbac_migrated', name: text, by: 'system', byName: 'system' });
  console.log(`[org] organisation structure and roles set up: ${text}`);
  return plan;
}

module.exports = { planOrgMigration, applyOrgMigration, describe, summary, isEmpty, backupBeforeMigration, backupDirFor, universityName, migrateAtStart };
