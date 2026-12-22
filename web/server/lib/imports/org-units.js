'use strict';

const { HttpError } = require('../http');
const { KINDS, FACULTY_SUBTYPES, newUnitId, createTree } = require('../org');
const { createUnitRules } = require('../org-rules');
const selfGrant = require('../records/self-grant');
const { assertUnitKeepsRights } = require('../admin-guard');
const grants = require('../grants');
const { registerType } = require('./index');
const { requiredLang, pick } = require('../languages');

const FIELD_COLUMNS = { kind: 'kind', code: 'code', parentId: 'parent_code', siteCode: 'site_code', active: 'active', subtype: 'subtype' };
const FIELD_CODES = { 'parentId:invalid': 'bad_parent', 'kind:invalid': 'not_allowed', 'code:invalid': 'bad_code', 'siteCode:invalid': 'unknown_site', 'siteCode:taken': 'site_taken', 'active:root': 'root_stays_on' };

const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const lower = (s) => norm(s).toLowerCase();
const depth = (kind) => KINDS.indexOf(kind);
const byDepth = (list) => [...list].sort((a, b) => depth(a.value.kind) - depth(b.value.kind));

function sample(ctx) {
  const tree = ctx.access ? ctx.access.tree() : null;
  const loaded = Boolean(ctx.access && ctx.access.loaded());
  const campus = loaded ? tree.list.find((u) => u.kind === 'campus' && u.active !== false) : null;
  if (campus) return { code: 'example-faculty', kind: 'faculty', parent_code: campus.code, name_en: 'Faculty of Example', name_th: 'คณะตัวอย่าง', subtype: 'faculty' };
  if (loaded && tree.root) return { code: 'example-campus', kind: 'campus', parent_code: tree.root.code, name_en: 'Example Campus', name_th: 'วิทยาเขตตัวอย่าง', subtype: '' };
  return { code: 'university', kind: 'university', parent_code: '', name_en: 'Example University', name_th: 'มหาวิทยาลัยตัวอย่าง', subtype: '' };
}

const columns = [
  {
    key: 'code', required: true, type: 'text', max: 30,
    name: { en: 'Code', th: 'รหัสหน่วยงาน' },
    help: { en: 'Short code: lower-case letters, digits and -, starting with a letter (2 to 30). An existing code changes that unit.', th: 'รหัสสั้น ใช้อักษรอังกฤษตัวเล็ก ตัวเลข และ - ขึ้นต้นด้วยตัวอักษร (2 ถึง 30 ตัว) รหัสที่มีอยู่แล้วคือการแก้ไขหน่วยงานนั้น' },
    example: (ctx) => sample(ctx).code,
  },
  {
    key: 'kind', required: true, type: 'enum', enum: KINDS,
    name: { en: 'Level', th: 'ระดับ' },
    help: { en: 'university, campus, faculty, department or program. It cannot change later.', th: 'university (มหาวิทยาลัย), campus (วิทยาเขต), faculty (คณะ), department (สาขา) หรือ program (หลักสูตร) เปลี่ยนภายหลังไม่ได้' },
    example: (ctx) => sample(ctx).kind,
  },
  {
    key: 'parent_code', type: 'text', max: 30,
    name: { en: 'Parent unit code', th: 'รหัสหน่วยงานต้นสังกัด' },
    help: { en: 'Code of the unit one level up (a campus for a faculty, and so on). Empty only for the university.', th: 'รหัสของหน่วยงานระดับที่สูงกว่าหนึ่งขั้น (คณะสังกัดวิทยาเขต ฯลฯ) เว้นว่างได้เฉพาะมหาวิทยาลัย' },
    example: (ctx) => sample(ctx).parent_code,
  },
  {
    key: 'name_en', lang: 'en', required: true, type: 'text', max: 120,
    name: { en: 'Name in English', th: 'ชื่อภาษาอังกฤษ' },
    help: { en: 'The English name. Needed while English is on.', th: 'ชื่อภาษาอังกฤษ ต้องกรอกเมื่อเปิดใช้ภาษาอังกฤษ' },
    example: (ctx) => sample(ctx).name_en,
  },
  {
    key: 'name_th', lang: 'th', required: true, type: 'text', max: 120,
    name: { en: 'Name in Thai', th: 'ชื่อภาษาไทย' },
    help: { en: 'The Thai name. Needed while English is off.', th: 'ชื่อภาษาไทย ต้องกรอกเมื่อปิดภาษาอังกฤษ' },
    example: (ctx) => sample(ctx).name_th,
  },
  {
    key: 'subtype', type: 'enum', enum: FACULTY_SUBTYPES,
    name: { en: 'Faculty type', th: 'ประเภทคณะ' },
    help: { en: 'Faculties only: faculty, institute, division or school. Empty means faculty.', th: 'เฉพาะคณะ: faculty (คณะ), institute (สถาบัน), division (สำนัก) หรือ school (วิทยาลัย) ว่าง = คณะ' },
    example: (ctx) => sample(ctx).subtype,
  },
  {
    key: 'site_code', type: 'text', max: 40,
    name: { en: 'Website code', th: 'รหัสเว็บไซต์' },
    help: { en: 'Code of the faculty website this unit edits, if any. Needs the importer\'s password again.', th: 'รหัสเว็บไซต์คณะที่หน่วยงานนี้ดูแล ถ้ามี ต้องยืนยันรหัสผ่านอีกครั้ง' },
    example: '',
  },
  {
    key: 'active', type: 'bool',
    name: { en: 'In use', th: 'ใช้งาน' },
    help: { en: 'true or empty = in use; false = turned off (kept, hidden from choices).', th: 'true หรือว่าง = ใช้งาน · false = ปิดใช้ (ข้อมูลยังอยู่ ไม่แสดงให้เลือก)' },
    example: 'true',
  },
];

function exportRow(u, tree) {
  const parent = u.parentId ? tree.byId.get(u.parentId) : null;
  return {
    code: u.code,
    kind: u.kind,
    parent_code: parent ? parent.code : '',
    name_en: (u.name && u.name.en) || '',
    name_th: (u.name && u.name.th) || '',
    subtype: u.kind === 'faculty' ? u.subtype || 'faculty' : '',
    site_code: u.siteCode || '',
    active: u.active !== false ? 'true' : 'false',
  };
}

const rulesOf = (ctx) => {
  if (!ctx.state.rules) ctx.state.rules = createUnitRules({ access: ctx.access, facultySites: ctx.facultySites, settings: ctx.settings });
  return ctx.state.rules;
};

function prepare(ctx) {
  rulesOf(ctx);
  const loaded = ctx.access.loaded();
  const list = loaded ? ctx.access.tree().list.map((u) => ({ ...u, name: { ...u.name } })) : [];
  Object.assign(ctx.state, { loaded, list, tree: createTree(list), byCode: new Map(list.map((u) => [u.code, u])) });
}

function isUnchanged(raw, ctx) {
  const u = ctx.state.byCode.get(lower(raw.code));
  if (!u) return false;
  const ex = exportRow(u, ctx.state.tree);
  const active = lower(raw.active);
  return lower(raw.kind) === ex.kind && lower(raw.parent_code) === ex.parent_code && norm(raw.name_en) === norm(ex.name_en) && norm(raw.name_th) === norm(ex.name_th)
    && (u.kind !== 'faculty' || (lower(raw.subtype) || 'faculty') === ex.subtype) && norm(raw.site_code) === ex.site_code
    && (active === '' || ['true', 'yes', 'y', '1', 'ใช่', 'จริง'].includes(active)) === (ex.active === 'true');
}

function parseRow(typed) {
  return {
    value: {
      code: typed.code.toLowerCase(),
      kind: typed.kind,
      parentCode: typed.parent_code.toLowerCase(),
      name: { en: typed.name_en, th: typed.name_th },
      subtype: typed.subtype || 'faculty',
      siteCode: typed.site_code,
      active: typed.active !== false,
    },
  };
}

function bodyOf(value, current, parentId) {
  return {
    kind: value.kind, code: value.code, name: value.name, parentId, siteCode: value.siteCode,
    ...(value.kind === 'faculty' ? { subtype: value.subtype } : {}),
    ...(current ? { active: value.active } : {}),
  };
}

function fieldErrors(line, fields, ctx) {
  const columns = { ...FIELD_COLUMNS, name: `name_${requiredLang(ctx.settings)}` };
  return Object.entries(fields).map(([field, code]) => ({ line, column: columns[field] || '', code: FIELD_CODES[`${field}:${code}`] || code }));
}

function currentRow(raw, ctx) {
  const u = ctx.state.byCode.get(lower(raw.code));
  return u ? exportRow(u, ctx.state.tree) : null;
}

function checkAll(items, ctx) {
  const rules = rulesOf(ctx);
  const actor = ctx.user;
  const watched = Boolean(actor) && selfGrant.givesRecords(ctx.access, ctx.access.assignmentsOf(actor));
  const list = ctx.state.list.map((u) => ({ ...u }));
  let loaded = ctx.state.loaded;
  let tree = createTree(list);
  const find = (code) => list.find((u) => u.code === code) || null;
  const seen = new Set();
  const errors = [];
  for (const { line, value } of byDepth(items)) {
    if (seen.has(value.code)) {
      errors.push({ line, column: 'code', code: 'duplicate_in_file' });
      continue;
    }
    seen.add(value.code);
    const current = find(value.code);
    if (current && current.kind !== value.kind) {
      errors.push({ line, column: 'kind', code: 'kind_fixed' });
      continue;
    }
    let parentId = null;
    if (value.kind !== 'university') {
      if (!value.parentCode) {
        errors.push({ line, column: 'parent_code', code: 'required' });
        continue;
      }
      const parent = find(value.parentCode);
      if (!parent) {
        errors.push({ line, column: 'parent_code', code: 'unknown_parent' });
        continue;
      }
      parentId = parent.id;
    } else if (value.parentCode) {
      errors.push({ line, column: 'parent_code', code: 'bad_parent' });
      continue;
    }
    const { unit, fields } = rules.unitFields(bodyOf(value, current, parentId), current, { tree, loaded });
    if (Object.keys(fields).length) {
      errors.push(...fieldErrors(line, fields, ctx));
      continue;
    }
    if (current && watched && Object.keys(unit).some((k) => JSON.stringify(unit[k]) !== JSON.stringify(current[k]))) {
      const units = list.map((u) => (u === current ? { ...u, ...unit } : u));
      if (selfGrant.gainedBySelf(ctx.access, actor, { units }).length) {
        errors.push({ line, column: 'parent_code', code: 'records_no_self_grant' });
        continue;
      }
    }
    if (current) Object.assign(current, unit);
    else list.push({ id: `new:${value.code}`, ...unit, active: value.active });
    if (value.kind === 'university') loaded = true;
    tree = createTree(list);
  }
  return errors;
}

async function commit(items, ctx) {
  const rules = rulesOf(ctx);
  const { db, access, user, settings } = ctx;
  const log = (entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const out = { created: 0, updated: 0, errors: [], waiting: [] };
  const asks = [];
  await access.reload(db);
  for (const { line, value } of byDepth(items)) {
    const tree = access.tree();
    const current = access.loaded() ? tree.list.find((u) => u.code === value.code) || null : null;
    const parent = value.kind === 'university' ? null : tree.list.find((u) => u.code === value.parentCode) || null;
    try {
      const unit = rules.readUnit(bodyOf(value, current, parent ? parent.id : null), current);
      if (current) {
        const before = { ...current, parentId: current.parentId || null, active: current.active !== false, siteCode: current.siteCode || '', subtype: current.subtype || '' };
        const keys = Object.keys(unit).filter((k) => JSON.stringify(unit[k]) !== JSON.stringify(before[k]));
        if (!keys.length) continue;
        const patch = Object.fromEntries(keys.map((k) => [k, unit[k]]));
        let widening = null;
        const saved = await selfGrant.serial(db, async () => {
          await access.reload(db);
          await selfGrant.assertUnitChange({ db, access, user, id: current.id, patch });
          await assertUnitKeepsRights(db, access, (await db.findUserById(user.id)) || { ...user, active: false }, current.id, patch);
          widening = await grants.attach(ctx).planUnit(user, current.id, patch);
          if (widening) return current;
          const changed = await db.updateOrgUnit(current.id, patch);
          await access.reload(db);
          return changed;
        });
        if (!saved) throw new HttpError(404, 'not_found');
        if (widening) {
          asks.push({ line, code: current.code, unitId: current.id, patch, widening });
          out.waiting.push({ line, code: current.code });
          log({ action: 'org_unit_change_waiting', name: `${current.code}: ${keys.join(', ')}` });
          continue;
        }
        log({ action: 'org_unit_updated', name: `${current.code}: ${keys.map((k) => `${k} ${JSON.stringify(current[k] ?? null)} → ${JSON.stringify(patch[k])}`).join('; ')}` });
        out.updated += 1;
      } else {
        const made = await db.createOrgUnit({ id: newUnitId(), ...unit, active: value.active, sort: 0 });
        log({ action: 'org_unit_created', name: `${made.kind} ${made.code} (${pick(made.name, requiredLang(settings), settings)})` });
        out.created += 1;
      }
      await access.reload(db);
    } catch (err) {
      if (err.fields) out.errors.push(...fieldErrors(line, err.fields, ctx));
      else if (err.code === 'SCX_CONFLICT') out.errors.push({ line, column: 'code', code: err.field === 'university' ? 'one_university' : 'code_taken' });
      else if (err instanceof HttpError) out.errors.push({ line, column: '', code: err.code });
      else throw err;
    }
  }
  const list = [];
  for (const a of asks) list.push(await grants.attach(ctx).askUnit(user, a.unitId, a.patch, a.widening));
  const asked = list.filter(Boolean);
  if (asked.length) {
    out.grant = {
      unit: true,
      units: asks.length,
      waiting: {
        cases: asked.flatMap((w) => w.cases),
        confirmers: Math.min(...asked.map((w) => w.confirmers)),
        noConfirmer: asked.some((w) => w.noConfirmer),
        paused: asked.some((w) => w.paused),
        failed: asked.some((w) => w.failed),
      },
    };
  }
  return out;
}

function exportRows(ctx) {
  if (!ctx.access.loaded()) return [];
  const tree = ctx.access.tree();
  const level = (u) => tree.ancestors(u.id).length;
  return [...tree.list]
    .sort((a, b) => level(a) - level(b) || (Number(a.sort) || 0) - (Number(b.sort) || 0) || a.code.localeCompare(b.code))
    .map((u) => exportRow(u, tree));
}

registerType('org-units', {
  feature: 'admin',
  permission: 'admin.org',
  name: { en: 'Organisation units', th: 'หน่วยงานในองค์กร' },
  maxRows: 2000,
  columns,
  prepare,
  currentRow,
  isUnchanged,
  parseRow,
  checkAll,
  summarize: (values, ctx) => {
    const update = values.filter((v) => ctx.state.byCode.has(v.code)).length;
    return { create: values.length - update, update };
  },
  commit,
  exportRows,
});
