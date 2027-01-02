// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { siteDirFor } = require('../server/lib/landing');
const { createFacultySites } = require('../server/lib/faculty-sites');
const M = require('../server/lib/org-migrate');
const { QUICK_TRY, lockedMode } = require('../server/lib/site-mode');
const { newUnitId } = require('../server/lib/org');
const P = require('../server/lib/permissions');
const grants = require('../server/lib/grants');
const { createAccess } = require('../server/lib/access');
const { hashPassword } = require('../server/lib/password');
const { samplePasswordOf } = require('../server/lib/demo-accounts');
const { FACULTIES, DEPARTMENTS, STUDENTS, TEACHERS, STAFF, APPROVERS, PANEL_ROLE, CARE_ROLE, EXTRA_ROLES } = require('./lib/demo-cast');

const unusable = () => `scrypt$16384:8:5$${crypto.randomBytes(16).toString('base64url')}$${crypto.randomBytes(64).toString('base64url')}`;

const accounts = () => [
  ...TEACHERS.map((t) => ({
    studentId: t.studentId, name: t.name, email: t.email, role: 'teacher', faculty: FACULTIES[t.faculty].th, facultyEn: FACULTIES[t.faculty].en,
    teaching: { faculties: [FACULTIES[t.faculty].th], department: t.department },
  })),
  ...STAFF.map((s) => ({
    studentId: s.studentId, name: s.name, email: s.email, role: 'staff', faculty: s.faculty.th, facultyEn: s.faculty.en, staffFaculties: s.staffFaculties,
  })),
  ...STUDENTS.map((s) => ({
    studentId: s.studentId, name: s.name, email: s.email, role: 'student', faculty: FACULTIES[s.faculty].th, facultyEn: FACULTIES[s.faculty].en,
  })),
];

async function giveRoles(db, config) {
  const access = createAccess(config.app);
  await access.reload(db);
  if (!access.loaded()) return 0;
  for (const role of [PANEL_ROLE, CARE_ROLE]) if (!access.role(role.id)) await db.createRole(role);
  const registrar = (await db.listRoles()).find((r) => r.id === 'registrar');
  if (registrar && !registrar.permissions.includes('academics.view')) await db.updateRole(registrar.id, { permissions: P.cleanPermissions([...registrar.permissions, 'academics.view']) });
  await access.reload(db);
  const rootId = access.tree().rootId;
  let given = 0;
  for (const person of APPROVERS) {
    if (await db.findUserByLogin(person.studentId)) continue;
    const home = access.tree().byName(person.faculty);
    const roles = EXTRA_ROLES[person.studentId].map((roleId) => ({ roleId, scopeUnitId: rootId }));
    await db.createUser({
      ...person, role: P.primaryRole(roles.map((a) => a.roleId)), orgUnitId: home ? home.id : rootId, roles, passwordHash: await hashPassword(samplePasswordOf(person)),
    });
    given += 1;
  }
  for (const [login, extra] of Object.entries(EXTRA_ROLES)) {
    const user = await db.findUserByLogin(login);
    if (!user) continue;
    const now = access.assignmentsOf(user);
    const missing = extra.filter((roleId) => !now.some((a) => a.roleId === roleId && a.scopeUnitId === rootId));
    if (missing.length) {
      await db.updateUser(user.id, { roles: [...now, ...missing.map((roleId) => ({ roleId, scopeUnitId: rootId }))] });
      given += 1;
    }
    for (const roleId of extra) {
      const rights = [...access.rolePermissions(roleId)].filter((k) => P.PROTECTED.has(k));
      if (rights.length) await grants.confirmRole(db, access, await db.findUserById(user.id), roleId, rights, 'server');
    }
  }
  return given;
}

const UNIVERSITY = { th: 'มหาวิทยาลัยตัวอย่าง', en: 'Example University' };
const ADMIN_WAS = 'สำนักเทคโนโลยีสารสนเทศ';
const LIBRARY = { th: 'สำนักวิทยบริการและเทคโนโลยีสารสนเทศ', en: 'Office of Academic Resources and Information Technology' };

async function arrangeUnits(db) {
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) return;
  if (!top.name.th) await db.updateOrgUnit(top.id, { name: UNIVERSITY });
  for (const [i, [faculty, code, th, en]] of DEPARTMENTS.entries()) {
    const home = units.find((u) => u.name.th === FACULTIES[faculty].th);
    if (!home || units.some((u) => u.code === code)) continue;
    await db.createOrgUnit({ id: newUnitId(), parentId: home.id, kind: 'department', code, name: { th, en }, subtype: '', siteCode: '', active: true, sort: i + 1 });
  }
  const admin = await db.findUserByLogin(QUICK_TRY.admin);
  const library = units.find((u) => u.name.th === LIBRARY.th);
  if (!admin || !library || admin.faculty !== ADMIN_WAS) return;
  await db.updateUser(admin.id, { faculty: LIBRARY.th, facultyEn: LIBRARY.en, orgUnitId: library.id });
  const old = units.find((u) => u.name.th === ADMIN_WAS);
  if (old) await db.deleteOrgUnit(old.id).catch(() => db.updateOrgUnit(old.id, { active: false }));
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo people');
  const db = await createDb(config.database, { root: config.root });
  const demo = lockedMode() === 'demo';
  let added = 0;
  for (const a of accounts()) {
    if (await db.findUserByLogin(a.studentId) || await db.findUserByLogin(a.email)) continue;
    console.log(`  ${dry ? 'would add' : 'added'} ${a.role} ${a.studentId}`);
    added += 1;
    if (!dry) await db.createUser({ ...a, passwordHash: demo ? await hashPassword(samplePasswordOf(a)) : unusable() });
  }
  if (!dry && added) {
    const links = [];
    for (const s of STUDENTS) {
      const student = await db.findUserByLogin(s.studentId);
      const advisor = await db.findUserByLogin(s.advisor);
      if (student && advisor && !student.advisorId) links.push({ userId: student.id, advisorId: advisor.id, confirmed: true });
    }
    if (links.length && typeof db.setAdvisors === 'function') await db.setAdvisors(links);
    if (typeof db.listOrgUnits === 'function') {
      const sites = createFacultySites(siteDirFor(config.root)).list();
      await M.applyOrgMigration(db, await M.planOrgMigration({ db, appConfig: config.app, branding: config.branding, sites }));
    }
  }
  if (!dry && typeof db.listOrgUnits === 'function') {
    for (const unit of await db.listOrgUnits()) {
      const known = Object.values(FACULTIES).find((f) => f.th === unit.name.th);
      if (known && unit.name.en === unit.name.th) await db.updateOrgUnit(unit.id, { name: { th: unit.name.th, en: known.en } });
    }
    if (demo) await arrangeUnits(db);
  }
  if (!dry && lockedMode() === 'demo' && typeof db.createRole === 'function' && await giveRoles(db, config)) console.log('  the sample teacher, staff member and approver hold the roles that approvals need');
  console.log(added ? `${added} account(s) ${dry ? 'would be' : 'were'} added. ${demo ? 'On this demo site they have the published passwords.' : 'None of them has a password anyone knows.'}` : 'Everything was already there.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
