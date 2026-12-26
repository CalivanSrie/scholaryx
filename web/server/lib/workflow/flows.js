'use strict';

const { HttpError } = require('../http');
const P = require('../permissions');
const { textMissing } = require('../languages');

const MAX_STEPS = 12;
const MAX_APPROVERS = 5;
const MAX_SLA_HOURS = 24 * 365;
const STEP_ID = /^[a-z0-9][a-z0-9_-]{0,29}$/;
const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const KINDS = ['role', 'advisor', 'permission', 'context'];
const MODES = ['any', 'all'];

function invalid(field, code = 'invalid') {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = { [field]: code };
  return err;
}

const text = (v, max) => (typeof v === 'string' ? v.normalize('NFC').trim().slice(0, max) : '');

function cleanApprover(a, field, { roleExists }) {
  if (!a || typeof a !== 'object' || !KINDS.includes(a.kind)) throw invalid(field);
  if (a.kind === 'role') {
    if (typeof a.roleId !== 'string' || !P.ROLE_ID.test(a.roleId) || !roleExists(a.roleId)) throw invalid(field, 'unknown_role');
    return { kind: 'role', roleId: a.roleId, scope: 'case' };
  }
  if (a.kind === 'permission') {
    if (!P.KEYS.has(a.permission)) throw invalid(field, 'unknown_permission');
    return { kind: 'permission', permission: a.permission };
  }
  if (a.kind === 'context') {
    if (typeof a.key !== 'string' || !CONTEXT_KEY.test(a.key)) throw invalid(field);
    return { kind: 'context', key: a.key };
  }
  return { kind: 'advisor' };
}

function cleanSteps(list, { roleExists = () => true, settings = null } = {}) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_STEPS) throw invalid('steps');
  const seen = new Set();
  const out = list.map((s, i) => {
    const at = `steps.${i}`;
    if (!s || typeof s !== 'object') throw invalid(at);
    const id = typeof s.id === 'string' && s.id ? s.id : `s${i + 1}`;
    if (!STEP_ID.test(id) || seen.has(id)) throw invalid(`${at}.id`);
    seen.add(id);
    const name = { en: text(s.name && s.name.en, 120), th: text(s.name && s.name.th, 120) };
    if ((!name.en && !name.th) || (settings && textMissing(name, settings))) throw invalid(`${at}.name`, 'required');
    if (!Array.isArray(s.approvers) || !s.approvers.length || s.approvers.length > MAX_APPROVERS) throw invalid(`${at}.approvers`);
    const approvers = s.approvers.map((a, j) => cleanApprover(a, `${at}.approvers.${j}`, { roleExists }));
    const mode = s.mode === undefined ? 'any' : s.mode;
    if (!MODES.includes(mode)) throw invalid(`${at}.mode`);
    const given = s.slaHours === undefined || s.slaHours === null ? 0 : s.slaHours;
    const sla = typeof given === 'number' ? given : Number.NaN;
    if (!Number.isInteger(sla) || sla < 0 || sla > MAX_SLA_HOURS) throw invalid(`${at}.slaHours`);
    const escalateTo = s.escalateTo ? cleanApprover(s.escalateTo, `${at}.escalateTo`, { roleExists }) : null;
    const onlyIf = s.onlyIf === undefined || s.onlyIf === null || s.onlyIf === '' ? '' : s.onlyIf;
    if (onlyIf && (typeof onlyIf !== 'string' || !CONTEXT_KEY.test(onlyIf))) throw invalid(`${at}.onlyIf`);
    return { id, name, approvers, mode, parallel: s.parallel === true, slaHours: sla, escalateTo, requireProof: s.requireProof === true, onlyIf };
  });
  if (out.every((s) => s.onlyIf)) throw invalid('steps', 'all_optional');
  return out;
}

function stagesOf(steps) {
  const out = [];
  steps.forEach((s, i) => {
    const last = out[out.length - 1];
    if (s.parallel && last && steps[last[last.length - 1]].parallel) last.push(i);
    else out.push([i]);
  });
  return out;
}

module.exports = { cleanSteps, cleanApprover, stagesOf, KINDS, MODES, MAX_STEPS, MAX_APPROVERS, MAX_SLA_HOURS };
