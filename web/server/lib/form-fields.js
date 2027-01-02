'use strict';

/**
 * Online forms: the questions a form asks, set by staff on the document (item.fields), and the student's
 * answers, checked here before they are kept in the request history ({ type: 'form', answers }).
 *
 * Field: { id, type, label: { th, en }, help?: { th, en }, required, options?: [{ th, en }], max? }
 *   type: text (one line) · textarea · number · date (YYYY-MM-DD) · select (one option) · checkbox (yes/no)
 * Only plain text is kept: answers are shown with textContent, never as HTML.
 */

const { HttpError } = require('./http');
const { textMissing } = require('./languages');

const TYPES = new Set(['text', 'textarea', 'number', 'date', 'select', 'checkbox']);
const MAX_FIELDS = 30;
const MAX_OPTIONS = 20;
const TEXT_MAX = { text: 200, textarea: 2000 };

const tidy = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '');
const clean = (v, max) => tidy(v).slice(0, max);

// An answer as text: a string, a number, or '' for none. Anything else (a list, an object) is null: not an answer.
const answerText = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : v == null ? '' : null);

function bilingual(v, max) {
  const out = {};
  if (v && typeof v === 'object') {
    const th = clean(v.th, max);
    const en = clean(v.en, max);
    if (th) out.th = th;
    if (en) out.en = en;
  }
  return Object.keys(out).length ? out : null;
}

function invalid(field, why) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = { [field]: why };
  return err;
}

/** Cleans the list staff send. Throws invalid_fields when a question has no label or a list has no options. */
function cleanFields(list, { settings = null } = {}) {
  if (list == null) return null;
  if (!Array.isArray(list)) throw invalid('fields', 'invalid');
  if (list.length > MAX_FIELDS) throw invalid('fields', 'too_many');
  const missing = (text) => Boolean(settings) && textMissing(text, settings);
  const seen = new Set();
  const out = list.map((f, i) => {
    const type = TYPES.has(f && f.type) ? f.type : 'text';
    const label = bilingual(f && f.label, 200);
    if (!label || missing(label)) throw invalid(`fields.${i}.label`, 'required');
    let id = clean(f.id, 40).replace(/[^a-z0-9_-]/gi, '').toLowerCase();
    if (!id || id in {}) id = `q${i + 1}`;
    while (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    const field = { id, type, label, required: f.required === true };
    const help = bilingual(f.help, 300);
    if (help) field.help = help;
    if (type === 'select') {
      const options = (Array.isArray(f.options) ? f.options : []).map((o) => bilingual(o, 120)).filter(Boolean).slice(0, MAX_OPTIONS);
      if (!options.length || options.some(missing)) throw invalid(`fields.${i}.options`, 'required');
      field.options = options;
    }
    return field;
  });
  return out.length ? out : null;
}

/**
 * Checks a student's answers against the form. Returns { answers } with only known questions,
 * or throws invalid_fields naming each wrong answer (field id → reason).
 */
function checkAnswers(fields, given) {
  const src = given && typeof given === 'object' ? given : {};
  const answers = {};
  const errors = {};
  for (const f of fields || []) {
    const raw = src[f.id];
    const text = answerText(raw);
    let value;
    switch (f.type) {
      case 'checkbox':
        value = raw === true;
        if (f.required && !value) errors[f.id] = 'required';
        break;
      case 'number': {
        const s = clean(text, 30);
        if (text === null || (s && !/^-?\d+(\.\d+)?$/.test(s)) || tidy(text).length > 30) errors[f.id] = 'number';
        value = s;
        break;
      }
      case 'date': {
        const s = clean(text, 10);
        if (text === null || tidy(text).length > 10 || (s && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))))) errors[f.id] = 'date';
        value = s;
        break;
      }
      case 'select': {
        const n = /^\d{1,3}$/.test(text || '') ? Number(text) : NaN;
        value = Number.isInteger(n) && n >= 0 && n < f.options.length ? n : null;
        if (raw !== undefined && raw !== '' && raw !== null && value === null) errors[f.id] = 'option';
        if (f.required && value === null && !errors[f.id]) errors[f.id] = 'required';
        break;
      }
      default:
        value = clean(text, TEXT_MAX[f.type] || 200);
        if (text === null) errors[f.id] = 'invalid';
        else if (tidy(text).length > (TEXT_MAX[f.type] || 200)) errors[f.id] = 'too_long';
    }
    if (f.required && f.type !== 'checkbox' && f.type !== 'select' && !value && !errors[f.id]) errors[f.id] = 'required';
    if (value !== '' && value !== null && value !== false) answers[f.id] = value;
  }
  if (Object.keys(errors).length) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = errors;
    throw err;
  }
  return { answers };
}

/** The latest answers kept in a request's history, or null. */
function latestAnswers(history) {
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].type === 'form') return list[i];
  return null;
}

module.exports = { cleanFields, checkAnswers, latestAnswers, MAX_FIELDS };
