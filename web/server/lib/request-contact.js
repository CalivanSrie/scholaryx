'use strict';

const { HttpError } = require('./http');
const { sealText, openText } = require('./vault');

const PHONE_MAX = 20;
const EMAIL_MAX = 254;
const INPUT_MAX = 60;
const PHONE_SHAPES = [/^\+[1-9]\d{7,14}$/, /^0\d{8,9}$/];
const EMAIL = /^[^\s@<>"',;:()[\]\\\p{Cc}]{1,64}@[^\s@<>"',;:()[\]\\\p{Cc}]+\.[^\s@<>"',;:()[\]\\\p{Cc}]{2,}$/u;

function normalizePhone(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > INPUT_MAX) return '';
  const compact = raw.replace(/[\s().-]/g, '');
  if (compact.length > PHONE_MAX) return '';
  return PHONE_SHAPES.some((re) => re.test(compact)) ? compact : '';
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  if (!email || email.length > EMAIL_MAX || email.includes('..')) return '';
  return EMAIL.test(email) ? email : '';
}

function problem(value, normal) {
  if (typeof value !== 'string' || !value.trim()) return 'required';
  return normal ? '' : 'invalid';
}

function checkContact(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const phone = normalizePhone(src.phone);
  const email = normalizeEmail(src.email);
  const fields = {};
  const phoneProblem = problem(src.phone, phone);
  const emailProblem = problem(src.email, email);
  if (phoneProblem) fields.contactPhone = phoneProblem;
  if (emailProblem) fields.contactEmail = emailProblem;
  if (Object.keys(fields).length) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    throw err;
  }
  return { phone, email };
}

function sealContact(contact) {
  return sealText('files', JSON.stringify({ phone: contact.phone, email: contact.email }));
}

function openContact(sealed) {
  if (!sealed || typeof sealed !== 'string') return null;
  try {
    const parsed = JSON.parse(openText('files', sealed));
    return parsed && typeof parsed.phone === 'string' ? { phone: parsed.phone, email: String(parsed.email || '') } : null;
  } catch {
    return null;
  }
}

module.exports = { normalizePhone, normalizeEmail, checkContact, sealContact, openContact, PHONE_MAX, EMAIL_MAX };
