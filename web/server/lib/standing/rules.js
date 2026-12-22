'use strict';

const { HttpError } = require('../http');

const DEFAULTS = {
  fromRegularTerm: 2, countSummer: false,
  retireBelow: 1.5, lowProbationBelow: 1.75, probationBelow: 2,
  retireAfterLowProbation: 2, retireAfterProbation: 4, retireOverMaxYears: true,
  honours: { first: 3.6, second: 3.25, noFOrU: true, noRepeat: true, withinNormalYears: true, allowTransfer: false },
};
const TOP = new Set(Object.keys(DEFAULTS));
const HONOURS = new Set(Object.keys(DEFAULTS.honours));
const STATUSES = ['normal', 'probation', 'low_probation', 'retire', 'not_assessed'];

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const copy = (v) => JSON.parse(JSON.stringify(v));
const twoDecimals = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-7;

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function readSettings(body, { maxPoints = 4 } = {}) {
  if (!isPlain(body)) throw invalid({ body: 'invalid' });
  const fields = {};
  for (const k of Object.keys(body)) if (!TOP.has(k)) fields[k] = 'unknown_setting';
  const out = copy(DEFAULTS);
  const pointsOk = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= maxPoints && twoDecimals(v);
  for (const k of ['retireBelow', 'lowProbationBelow', 'probationBelow']) {
    if (body[k] === undefined) continue;
    if (pointsOk(body[k])) out[k] = body[k];
    else fields[k] = 'invalid';
  }
  for (const k of ['retireAfterLowProbation', 'retireAfterProbation']) {
    if (body[k] === undefined) continue;
    if (Number.isInteger(body[k]) && body[k] >= 1 && body[k] <= 12) out[k] = body[k];
    else fields[k] = 'invalid';
  }
  if (body.fromRegularTerm !== undefined) {
    if (Number.isInteger(body.fromRegularTerm) && body.fromRegularTerm >= 1 && body.fromRegularTerm <= 4) out.fromRegularTerm = body.fromRegularTerm;
    else fields.fromRegularTerm = 'invalid';
  }
  for (const k of ['countSummer', 'retireOverMaxYears']) {
    if (body[k] === undefined) continue;
    if (typeof body[k] === 'boolean') out[k] = body[k];
    else fields[k] = 'invalid';
  }
  if (!fields.retireBelow && !fields.lowProbationBelow && !fields.probationBelow && !(out.retireBelow <= out.lowProbationBelow && out.lowProbationBelow <= out.probationBelow)) fields.probationBelow = 'order';
  if (body.honours !== undefined) {
    if (!isPlain(body.honours)) fields.honours = 'invalid';
    else {
      for (const k of Object.keys(body.honours)) if (!HONOURS.has(k)) fields[`honours.${k}`] = 'unknown_setting';
      for (const k of ['first', 'second']) {
        if (body.honours[k] === undefined) continue;
        if (pointsOk(body.honours[k])) out.honours[k] = body.honours[k];
        else fields[`honours.${k}`] = 'invalid';
      }
      for (const k of ['noFOrU', 'noRepeat', 'withinNormalYears', 'allowTransfer']) {
        if (body.honours[k] === undefined) continue;
        if (typeof body.honours[k] === 'boolean') out.honours[k] = body.honours[k];
        else fields[`honours.${k}`] = 'invalid';
      }
      if (!fields['honours.first'] && !fields['honours.second'] && out.honours.second > out.honours.first) fields['honours.second'] = 'order';
    }
  }
  if (Object.keys(fields).length) throw invalid(fields);
  return out;
}

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).standing : null;
  if (!isPlain(saved)) return copy(DEFAULTS);
  try {
    return readSettings(saved, { maxPoints: 10 });
  } catch {
    return copy(DEFAULTS);
  }
}

function saveSettings(settings, value) {
  settings.saveOverrides({ ...settings.getOverrides(), standing: value });
}

function assess({ terms, per, settings, yearOf = () => null, maxYears = null }) {
  const s = settings || DEFAULTS;
  const byTerm = new Map((per || []).map((p) => [p.termId, p]));
  const out = new Map();
  let regular = 0;
  let low = 0;
  let any = 0;
  for (const t of terms) {
    const summer = t.kind === 'summer';
    if (summer && !s.countSummer) continue;
    const entry = byTerm.get(t.id);
    if (!entry) continue;
    if (!summer) regular += 1;
    const cum = entry.cumulative || {};
    const gpax = cum.gpa === undefined ? null : cum.gpa;
    const ca = Number(cum.ca) || 0;
    const reasonCodes = [];
    let status;
    if (regular < s.fromRegularTerm || ca === 0 || gpax === null) {
      status = 'not_assessed';
      reasonCodes.push(regular < s.fromRegularTerm ? 'first_terms' : 'no_credits');
    } else {
      if (gpax < s.retireBelow) {
        status = 'retire';
        reasonCodes.push('retire_below');
      } else if (gpax < s.lowProbationBelow) {
        status = 'low_probation';
        reasonCodes.push('low_probation_below');
      } else if (gpax < s.probationBelow) {
        status = 'probation';
        reasonCodes.push('probation_below');
      } else status = 'normal';
      low = status === 'low_probation' ? low + 1 : 0;
      any = status === 'low_probation' || status === 'probation' ? any + 1 : 0;
      if (status === 'low_probation' && low >= s.retireAfterLowProbation) {
        status = 'retire';
        reasonCodes.push('consecutive_low_probation');
      }
      if ((status === 'probation' || status === 'low_probation' || reasonCodes.includes('consecutive_low_probation')) && any >= s.retireAfterProbation) {
        status = 'retire';
        reasonCodes.push('consecutive_probation');
      }
    }
    const year = yearOf(t);
    if (s.retireOverMaxYears && maxYears && year !== null && year > maxYears) {
      status = 'retire';
      reasonCodes.push('max_years');
    }
    out.set(t.id, { status, gpax, ca, reasonCodes });
  }
  return out;
}

module.exports = { DEFAULTS, STATUSES, readSettings, settingsOf, saveSettings, assess };
