'use strict';

const crypto = require('node:crypto');

const KINDS = ['university', 'campus', 'faculty', 'department', 'program'];
const FACULTY_SUBTYPES = ['faculty', 'institute', 'division', 'school'];
const UNIT_CODE = /^[a-z][a-z0-9-]{1,29}$/;
const UNIT_ID = /^ou_[A-Za-z0-9_-]{4,40}$/;
const VIRTUAL_ROOT = 'ou_university';

const facultyKey = (f) => String(f || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const newUnitId = () => `ou_${crypto.randomBytes(9).toString('base64url')}`;
const parentKind = (kind) => KINDS[KINDS.indexOf(kind) - 1] || null;

function createTree(list = []) {
  const byId = new Map();
  const children = new Map();
  for (const u of list) {
    if (!u || typeof u.id !== 'string') continue;
    byId.set(u.id, u);
  }
  for (const u of byId.values()) {
    if (!u.parentId) continue;
    if (!children.has(u.parentId)) children.set(u.parentId, []);
    children.get(u.parentId).push(u.id);
  }
  const root = [...byId.values()].find((u) => u.kind === 'university' && !u.parentId) || null;
  const rootId = root ? root.id : null;

  function ancestors(id) {
    const out = [];
    const seen = new Set();
    let cur = byId.get(id);
    while (cur && !seen.has(cur.id)) {
      out.push(cur.id);
      seen.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return out;
  }

  function descendants(id) {
    const out = new Set();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      if (out.has(cur) || !byId.has(cur)) continue;
      out.add(cur);
      for (const c of children.get(cur) || []) stack.push(c);
    }
    return out;
  }

  const covers = (scopeId, unitId) => Boolean(scopeId) && ancestors(unitId).includes(scopeId);

  function byName(name, kinds = ['faculty']) {
    const key = facultyKey(name);
    if (!key) return null;
    const match = (u) => kinds.includes(u.kind) && [u.name && u.name.th, u.name && u.name.en].some((n) => n && facultyKey(n) === key);
    return [...byId.values()].find((u) => match(u) && u.active !== false) || [...byId.values()].find(match) || null;
  }

  const bySiteCode = (code) => (code ? [...byId.values()].find((u) => u.siteCode === code) || null : null);
  const facultyOf = (id) => ancestors(id).map((x) => byId.get(x)).find((u) => u.kind === 'faculty') || null;

  return { byId, children, root, rootId, ancestors, descendants, covers, byName, bySiteCode, facultyOf, list: [...byId.values()] };
}

function virtualTree() {
  return createTree([{ id: VIRTUAL_ROOT, kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: '' }, active: true }]);
}

const unitName = (u, lang = 'th') => (u && u.name ? (lang === 'en' ? u.name.en || u.name.th : u.name.th || u.name.en) : '') || '';

const THAI_SCRIPT = /[\u0E00-\u0E7F]/;
const tidy = (v) => (typeof v === 'string' ? v.normalize('NFC').trim().replace(/\s+/g, ' ') : '');

function facultyUnitOf(person, tree) {
  if (!person || !tree) return null;
  const home = person.orgUnitId && tree.byId && tree.byId.has(person.orgUnitId) && typeof tree.facultyOf === 'function' ? tree.facultyOf(person.orgUnitId) : null;
  if (home) return home;
  return typeof tree.byName === 'function' ? tree.byName(person.faculty) : null;
}

function facultyNames(person, tree = null) {
  const unit = facultyUnitOf(person, tree);
  let th = unit && unit.name ? tidy(unit.name.th) : '';
  let en = unit && unit.name ? tidy(unit.name.en) : '';
  if (th && en && th === en) {
    if (THAI_SCRIPT.test(en)) en = '';
    else th = '';
  }
  const own = tidy(person && person.faculty);
  const ownEn = tidy(person && person.facultyEn);
  if (!th && own && THAI_SCRIPT.test(own)) th = own;
  if (!en) en = ownEn || (own && !THAI_SCRIPT.test(own) ? own : '');
  return { th, en };
}

function legacyAssignments(user, tree) {
  const unitFor = (name) => {
    const u = tree.byName(name);
    return u ? u.id : null;
  };
  const home = unitFor(user.faculty) || tree.rootId;
  let roles = [];
  if (user.role === 'student' || user.role === 'teacher') roles = [{ roleId: user.role, scopeUnitId: home }];
  else if (user.role === 'admin') roles = [{ roleId: 'admin', scopeUnitId: tree.rootId }];
  else if (user.role === 'staff') {
    if (!Array.isArray(user.staffFaculties)) roles = [{ roleId: 'staff', scopeUnitId: tree.rootId }];
    else {
      const ids = [...new Set(user.staffFaculties.map(unitFor).filter(Boolean))];
      roles = ids.length ? ids.map((id) => ({ roleId: 'staff', scopeUnitId: id })) : [{ roleId: 'staff', scopeUnitId: null }];
    }
  }
  return { orgUnitId: home, roles };
}

function cleanAssignments(list, { roleExists, unitExists, max = 50 }) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const a of list.slice(0, max + 1)) {
    if (!a || typeof a !== 'object') return null;
    const roleId = typeof a.roleId === 'string' ? a.roleId : '';
    const scopeUnitId = a.scopeUnitId === null ? null : typeof a.scopeUnitId === 'string' ? a.scopeUnitId : undefined;
    if (!roleExists(roleId) || scopeUnitId === undefined || (scopeUnitId !== null && !unitExists(scopeUnitId))) return null;
    const key = `${roleId}|${scopeUnitId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ roleId, scopeUnitId });
  }
  return out.length > max ? null : out;
}

const sameAssignments = (a, b) => {
  const key = (list) => (list || []).map((x) => `${x.roleId}|${x.scopeUnitId}`).sort().join(',');
  return key(a) === key(b);
};

module.exports = {
  KINDS, FACULTY_SUBTYPES, UNIT_CODE, UNIT_ID, VIRTUAL_ROOT, facultyKey, newUnitId, parentKind, createTree, virtualTree,
  unitName, facultyNames, legacyAssignments, cleanAssignments, sameAssignments,
};
