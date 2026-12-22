'use strict';

const crypto = require('node:crypto');
const money = require('../money');

const ZERO = '0'.repeat(64);
const BUCKETS = new Set(['charge', 'payment', 'credit']);
const SEQ_TOKEN = /\{seq:(\d)\}/g;
const FORMAT = /^(?:[A-Z0-9/-]|\{YYYY\}|\{BE\}|\{YY\}|\{seq:[4-8]\})+$/;

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const stableHash = (value) => sha(JSON.stringify(canonical(value === undefined ? null : value)));

function hashOf(prevHash, e) {
  const body = {
    id: e.id, studentId: e.studentId, seq: e.seq, invoiceId: e.invoiceId, kind: e.kind, amountSatang: e.amountSatang, currency: e.currency,
    reverses: e.reverses || null, paymentId: e.paymentId || null, creditId: e.creditId || null, by: e.by, at: e.at,
  };
  return sha(`${prevHash}|${JSON.stringify(canonical(body))}`);
}

function verifyChain(entries, startPrev = ZERO) {
  let prev = startPrev;
  let seq = entries.length ? entries[0].seq - 1 : 0;
  const byId = new Map();
  for (const e of entries) {
    if (e.seq !== seq + 1 || e.prevHash !== prev || hashOf(prev, e) !== e.hash || !money.isSigned(e.amountSatang)) return { ok: false, brokenAt: e.seq };
    const target = e.reverses ? byId.get(e.reverses) : null;
    const bucket = e.kind === 'reversal' ? (target ? target.bucket || target.kind : null) : e.kind;
    if (!BUCKETS.has(e.bucket) || (bucket !== null && e.bucket !== bucket)) return { ok: false, brokenAt: e.seq };
    byId.set(e.id, e);
    prev = e.hash;
    seq = e.seq;
  }
  return { ok: true, brokenAt: null, last: prev };
}

function validFormat(format) {
  if (typeof format !== 'string' || !format || format.length > 30 || !FORMAT.test(format)) return false;
  return (format.match(SEQ_TOKEN) || []).length === 1;
}

function numberSpec(format, date) {
  const year = String(date).slice(0, 4);
  const be = String(Number(year) + 543);
  const filled = format.replace(/\{YYYY\}/g, year).replace(/\{BE\}/g, be).replace(/\{YY\}/g, year.slice(2));
  const m = /\{seq:(\d)\}/.exec(filled);
  const width = Number(m[1]);
  const head = filled.slice(0, m.index);
  const tail = filled.slice(m.index + m[0].length);
  return { key: `${head}{seq}${tail}`, head, tail, width, on: /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : null };
}

const makeNumber = (spec, n) => `${spec.head}${String(n).padStart(spec.width, '0')}${spec.tail}`;

const bucketOf = (kind, reversedKind) => (kind === 'reversal' ? reversedKind || 'charge' : kind);

function sumsOf(entries) {
  let charged = 0;
  let paid = 0;
  let credit = 0;
  for (const e of entries) {
    if (e.bucket === 'charge') charged += e.amountSatang;
    else if (e.bucket === 'payment') paid -= e.amountSatang;
    else if (e.bucket === 'credit') credit -= e.amountSatang;
  }
  return { chargedSatang: charged, paidSatang: paid, creditSatang: credit, outstandingSatang: charged - paid - credit };
}

function planDue(plan, outstanding, today, graceDays, addDays) {
  const parts = Array.isArray(plan.parts) ? plan.parts : [];
  const total = money.sum(parts.map((p) => p.amountSatang));
  const paidToward = total - outstanding;
  let due = 0;
  for (const p of parts) if (addDays(p.dueOn, graceDays) < today) due += p.amountSatang;
  const over = due - paidToward;
  return over > 0 ? Math.min(over, outstanding) : 0;
}

function nextPart(plan, outstanding) {
  const parts = Array.isArray(plan.parts) ? plan.parts : [];
  const total = money.sum(parts.map((p) => p.amountSatang));
  const paidToward = total - outstanding;
  let running = 0;
  for (const p of parts) {
    running += p.amountSatang;
    if (running > paidToward) return { n: p.n, dueOn: p.dueOn, amountSatang: Math.min(running - paidToward, outstanding) };
  }
  return null;
}

function unpaidParts(plan, outstanding) {
  const parts = Array.isArray(plan.parts) ? plan.parts : [];
  const paidToward = money.sum(parts.map((p) => p.amountSatang)) - outstanding;
  let running = 0;
  const out = [];
  for (const p of parts) {
    running += p.amountSatang;
    if (running > paidToward) out.push(p);
  }
  return out;
}

module.exports = { ZERO, canonical, stableHash, hashOf, verifyChain, validFormat, numberSpec, makeNumber, bucketOf, sumsOf, planDue, nextPart, unpaidParts };
