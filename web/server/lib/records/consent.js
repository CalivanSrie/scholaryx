'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./fields');

const WORDING_KEYS = ['recpage.consent', 'recpage.consentWithdraw'];

function wordingVersion(dir = path.join(__dirname, '..', '..', '..', 'public', 'i18n')) {
  const texts = [];
  for (const lang of ['en', 'th']) {
    let dict = {};
    try {
      dict = JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), 'utf8'));
    } catch {
      dict = {};
    }
    for (const key of WORDING_KEYS) texts.push(typeof dict[key] === 'string' ? dict[key] : '');
  }
  return crypto.createHash('sha256').update(JSON.stringify(texts)).digest('hex').slice(0, 16);
}

const hasConsent = (record) => Boolean(record && record.consent && record.consent.given === true);

const consentView = (record) => ({
  sensitive: hasConsent(record),
  at: record && record.consent ? record.consent.at : null,
  wording: record && record.consent && typeof record.consent.wording === 'string' ? record.consent.wording : null,
});

function lacking(record, values) {
  if (hasConsent(record)) return [];
  return Object.entries(values).filter(([key, value]) => F.needsConsent(key, value)).map(([key]) => key);
}

const without = (values) => Object.fromEntries(Object.entries(values || {}).filter(([key]) => !F.CONSENT_KEYS.includes(key)));

function createConsent({ db, evidence, store, closeCase }) {
  async function set(student, given) {
    const record = await store.readRecord(student);
    if (hasConsent(record) === given) return record;
    const at = new Date().toISOString();
    if (given) {
      const saved = await store.writeRecord(student, (values) => values, { given: true, at, wording: wordingVersion() });
      await store.addHistory(student.id, student.id, 'consent_given', F.CONSENT_KEYS, null);
      return saved;
    }
    const changes = await db.listRecordChanges({ userId: student.id, limit: 5000 });
    const touched = changes.filter((c) => c.fields.some((k) => F.CONSENT_KEYS.includes(k)));
    const cases = new Set();
    for (const change of touched) {
      if (change.status !== 'pending') continue;
      await store.markClosed(change, 'withdrawn', student.id);
      if (change.caseId) cases.add(change.caseId);
    }
    const saved = await store.writeRecord(student, without, { given: false, at, wording: wordingVersion() });
    await scrub(student, changes, touched);
    for (const id of cases) await closeCase(id);
    await store.addHistory(student.id, student.id, 'consent_withdrawn', F.CONSENT_KEYS, null);
    return saved;
  }

  async function scrub(student, changes, touched) {
    const dropped = [];
    for (const change of touched) {
      const inner = store.unseal(change.sealed);
      const next = { ...inner, values: without(inner.values) };
      if (inner.before) next.before = without(inner.before);
      if (inner.evidence && change.fields.includes('other.disability')) {
        dropped.push(inner.evidence);
        delete next.evidence;
      }
      await db.updateRecordChange(change.id, { sealed: store.seal(next) });
    }
    if (!dropped.length || !evidence) return;
    const gone = new Set(touched.filter((c) => c.fields.includes('other.disability')).map((c) => c.id));
    const used = new Set();
    for (const change of changes) {
      if (gone.has(change.id)) continue;
      const ref = store.unseal(change.sealed).evidence;
      if (ref) used.add(ref.id);
    }
    for (const ref of dropped) if (!used.has(ref.id)) await evidence.remove(student.studentId, ref);
  }

  return { set };
}

module.exports = { createConsent, hasConsent, consentView, lacking, wordingVersion };
