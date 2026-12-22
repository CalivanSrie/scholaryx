'use strict';

const { HttpError } = require('../http');

const KEY = /^[a-z][a-z0-9_]{1,29}$/;
const PART_KEY = /^[a-z0-9_]{1,20}$/;
const MODES = ['total', 'each', 'both'];
const TYPE_KEYS = new Set(['key', 'name', 'parts', 'pass', 'certificate', 'active', 'version']);
const SETUP_KEY = 'competencySetup';

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const twoDecimals = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-7;

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

const threeParts = () => [1, 2, 3].map((n) => ({ key: `part${n}`, name: { en: `Part ${n}`, th: `ส่วนที่ ${n}` }, max: 100 }));
const SEEDS = [
  { key: 'english_entry', name: { en: 'English test for new students', th: 'ภาษาอังกฤษสำหรับนักศึกษาใหม่' } },
  { key: 'english_exit', name: { en: 'English test before graduation', th: 'ภาษาอังกฤษก่อนสำเร็จการศึกษา' } },
  { key: 'it_exit', name: { en: 'Information technology test before graduation', th: 'เทคโนโลยีสารสนเทศก่อนสำเร็จการศึกษา' } },
].map((t) => ({ ...t, parts: threeParts(), pass: { mode: 'total', total: 150, each: {} }, certificate: true, active: true }));

function readType(body, { key: fixedKey = '' } = {}) {
  if (!isPlain(body)) throw invalid({ body: 'invalid' });
  const fields = {};
  for (const k of Object.keys(body)) if (!TYPE_KEYS.has(k)) fields[k] = 'unknown_setting';
  const key = fixedKey || (typeof body.key === 'string' ? body.key : '');
  if (!KEY.test(key)) fields.key = 'invalid';
  const name = { en: text(isPlain(body.name) ? body.name.en : '', 160), th: text(isPlain(body.name) ? body.name.th : '', 160) };
  if (!name.en) fields.name = 'name_required';
  const parts = [];
  if (!Array.isArray(body.parts) || body.parts.length < 1 || body.parts.length > 6) fields.parts = 'invalid';
  else {
    body.parts.forEach((p, i) => {
      const at = `parts.${i}`;
      if (!isPlain(p)) {
        fields[at] = 'invalid';
        return;
      }
      const pk = typeof p.key === 'string' ? p.key : '';
      if (!PART_KEY.test(pk) || parts.some((x) => x.key === pk)) fields[`${at}.key`] = 'invalid';
      const pn = { en: text(isPlain(p.name) ? p.name.en : '', 80), th: text(isPlain(p.name) ? p.name.th : '', 80) };
      if (!pn.en) fields[`${at}.name`] = 'name_required';
      if (!Number.isInteger(p.max) || p.max < 1 || p.max > 1000) fields[`${at}.max`] = 'invalid';
      parts.push({ key: pk, name: pn, max: p.max });
    });
  }
  const pass = isPlain(body.pass) ? body.pass : {};
  const mode = MODES.includes(pass.mode) ? pass.mode : '';
  if (!mode) fields['pass.mode'] = 'invalid';
  const sum = parts.reduce((n, p) => n + (Number(p.max) || 0), 0);
  let total = null;
  if (mode === 'total' || mode === 'both') {
    total = pass.total;
    if (typeof total !== 'number' || !Number.isFinite(total) || total < 0 || total > sum || !twoDecimals(total)) fields['pass.total'] = 'invalid';
  }
  const each = {};
  if (mode === 'each' || mode === 'both') {
    if (!isPlain(pass.each) || !Object.keys(pass.each).length) fields['pass.each'] = 'invalid';
    else {
      for (const [pk, min] of Object.entries(pass.each)) {
        const part = parts.find((p) => p.key === pk);
        if (!part || typeof min !== 'number' || !Number.isFinite(min) || min < 0 || min > part.max || !twoDecimals(min)) fields[`pass.each.${pk}`] = 'invalid';
        else each[pk] = min;
      }
    }
  }
  if (body.certificate !== undefined && typeof body.certificate !== 'boolean') fields.certificate = 'invalid';
  if (body.active !== undefined && typeof body.active !== 'boolean') fields.active = 'invalid';
  if (Object.keys(fields).length) throw invalid(fields);
  return { key, name, parts, pass: { mode, total, each }, certificate: body.certificate !== false, active: body.active !== false };
}

function totalOf(parts) {
  const values = Object.values(parts || {}).filter((v) => v !== null && v !== undefined);
  if (!values.length) return null;
  return Math.round(values.reduce((a, b) => a + Number(b), 0) * 100) / 100;
}

function passedOf(type, parts) {
  const p = (type && type.pass) || {};
  const total = totalOf(parts);
  const byTotal = total !== null && total >= Number(p.total);
  const byEach = Object.entries(p.each || {}).every(([k, min]) => parts && parts[k] !== null && parts[k] !== undefined && Number(parts[k]) >= Number(min)) && Object.keys(p.each || {}).length > 0;
  if (p.mode === 'total') return byTotal;
  if (p.mode === 'each') return byEach;
  if (p.mode === 'both') return byTotal && byEach;
  return false;
}

async function seedTypes({ db, settings, log = console }) {
  if (typeof db.saveCompetencyType !== 'function' || !settings || typeof settings.getOverrides !== 'function') return 0;
  if (settings.getOverrides()[SETUP_KEY] === true) return 0;
  let made = 0;
  for (const t of SEEDS) {
    if (await db.getCompetencyType(t.key)) continue;
    try {
      await db.saveCompetencyType({ ...t, updatedBy: 'system' }, { expectedVersion: 0 });
      made += 1;
    } catch (err) {
      if (!(err && err.code === 'SCX_CONFLICT')) log.warn(`[competency] could not add the test type ${t.key}: ${err.message}`);
    }
  }
  settings.saveOverrides({ ...settings.getOverrides(), [SETUP_KEY]: true });
  return made;
}

module.exports = { KEY, PART_KEY, MODES, SEEDS, SETUP_KEY, readType, totalOf, passedOf, seedTypes };
