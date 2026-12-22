'use strict';

const { str } = require('./http');
const { KINDS, FACULTY_SUBTYPES, UNIT_CODE, parentKind } = require('./org');
const { invalid } = require('./account-rules');
const { nameMissing } = require('./languages');

const MAX_NAME = 120;

const cleanName = (v) => ({ en: str(v && v.en, MAX_NAME), th: str(v && v.th, MAX_NAME) });
const has = (body, key) => Object.prototype.hasOwnProperty.call(body, key);

function createUnitRules({ access, facultySites, settings = null }) {
  const sites = () => (facultySites && typeof facultySites.list === 'function' ? facultySites.list() : []);
  const siteExists = (code) => sites().some((s) => s.code === code);

  function unitFields(body, current = null, { tree = access.tree(), loaded = access.loaded() } = {}) {
    const fields = {};
    const out = {};
    const kind = current ? current.kind : str(body.kind, 20);
    if (!KINDS.includes(kind)) fields.kind = 'invalid';
    if (!current || has(body, 'name')) {
      out.name = cleanName(body.name);
      if (nameMissing(out.name, settings)) fields.name = 'required';
    }
    if (!current || has(body, 'code')) {
      out.code = str(body.code, 40).toLowerCase();
      if (!UNIT_CODE.test(out.code)) fields.code = 'invalid';
    }
    if (!current || has(body, 'parentId')) {
      const parentId = typeof body.parentId === 'string' ? body.parentId : null;
      if (kind === 'university') {
        if (parentId) fields.parentId = 'invalid';
        else if (!current && loaded) fields.kind = 'one_university';
        out.parentId = null;
      } else {
        const parent = parentId ? tree.byId.get(parentId) : null;
        if (!parent || parent.kind !== parentKind(kind) || (current && tree.ancestors(parent.id).includes(current.id))) fields.parentId = 'invalid';
        out.parentId = parentId;
      }
    }
    if (kind === 'faculty' && (!current || has(body, 'subtype'))) {
      out.subtype = FACULTY_SUBTYPES.includes(body.subtype) ? body.subtype : 'faculty';
    } else if (!current) out.subtype = '';
    if (!current || has(body, 'siteCode')) {
      out.siteCode = str(body.siteCode, 40);
      if (out.siteCode && !siteExists(out.siteCode)) fields.siteCode = 'invalid';
      else if (out.siteCode && tree.list.some((u) => u.siteCode === out.siteCode && (!current || u.id !== current.id))) fields.siteCode = 'taken';
    }
    if (has(body, 'sort')) out.sort = typeof body.sort === 'number' && Number.isFinite(body.sort) ? Math.max(0, Math.min(100000, Math.floor(body.sort))) : 0;
    if (current && has(body, 'active')) {
      out.active = body.active === true;
      if (!out.active && current.id === tree.rootId) fields.active = 'root';
    }
    if (current && current.id === tree.rootId && out.parentId) fields.parentId = 'invalid';
    if (!current) out.kind = kind;
    return { unit: out, fields };
  }

  function readUnit(body, current = null, options = {}) {
    const { unit, fields } = unitFields(body, current, options);
    if (Object.keys(fields).length) throw invalid(fields);
    return unit;
  }

  return { sites, siteExists, unitFields, readUnit };
}

module.exports = { createUnitRules, cleanName, MAX_NAME };
