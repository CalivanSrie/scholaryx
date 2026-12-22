'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { initVault, hasKey } = require('../server/lib/vault');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/privacy');
const BR = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');
const store = require('../server/lib/records/store');
const { NOTICE } = require('./lib/demo-privacy-notice');

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DAY = 864e5;

const PURPOSES = [
  { key: 'research.surveys', name: { en: 'Invitations to research surveys', th: 'คำเชิญตอบแบบสำรวจวิจัย' }, description: { en: 'Researchers of the university may invite you to answer surveys. Saying no changes nothing else.', th: 'นักวิจัยของมหาวิทยาลัยอาจเชิญท่านตอบแบบสำรวจ การไม่ยินยอมไม่มีผลต่อสิ่งอื่น' }, audience: 'everyone' },
  { key: 'alumni.news', name: { en: 'News for alumni after graduation', th: 'ข่าวสารศิษย์เก่าหลังสำเร็จการศึกษา' }, description: { en: 'The alumni office may send you news after you graduate.', th: 'งานศิษย์เก่าอาจส่งข่าวสารถึงท่านหลังสำเร็จการศึกษา' }, audience: 'students' },
];

const newRef = () => {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += BASE32[bytes[i] & 31];
  return `PR-${out}`;
};

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo privacy data');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no privacy notices.`);
  initVault(createSettings({ appConfig: config.app, envState }));
  const students = (await db.listUsers({ role: 'student', active: true, limit: 3 })).filter((u) => u.id);
  const staff = (await db.listUsers({ role: 'staff', active: true, limit: 1 })).filter((u) => u.id);
  if (!students.length || !staff.length) throw new Error('No students or staff accounts yet: add some first.');
  const by = staff[0].id;
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  let added = 0;
  const say = (text) => {
    console.log(`  ${dry ? 'would add' : 'added'} ${text}`);
    added += 1;
  };

  if (!(await db.countPrivacyNotices({ kind: 'privacy', audience: 'everyone', status: 'published' }))) {
    say('a published privacy notice for everyone');
    if (!dry) {
      const draft = await db.savePrivacyNotice({ id: `pn_${crypto.randomUUID()}`, audience: 'everyone', number: null, ...NOTICE, status: 'draft', publishedAt: null, publishedBy: null, createdBy: by, createdAt: iso(now), updatedAt: iso(now) }, { expectedVersion: 0 });
      await db.publishPrivacyNotice({ id: draft.id, expectedVersion: draft.version, by, at: iso(now) });
    }
  }

  for (const p of PURPOSES) {
    if (await db.getConsentPurpose(p.key)) continue;
    say(`the consent purpose ${p.key}`);
    if (!dry) await db.saveConsentPurpose({ ...p, source: 'custom', feature: null, textVersion: 1, status: 'active', createdBy: by, updatedAt: iso(now) }, { expectedVersion: 0 });
  }

  for (const [i, s] of students.entries()) {
    if (await db.countConsents({ userId: s.id, purposeKey: PURPOSES[0].key })) continue;
    say(`consent history for ${s.studentId || s.id}`);
    if (dry) continue;
    await db.addConsent({ id: `cn_${crypto.randomUUID()}`, userId: s.id, purposeKey: PURPOSES[0].key, textVersion: 1, given: true, at: iso(now - (10 + i) * DAY) });
    if (i === 1) await db.addConsent({ id: `cn_${crypto.randomUUID()}`, userId: s.id, purposeKey: PURPOSES[0].key, textVersion: 1, given: false, at: iso(now - 2 * DAY) });
  }

  if (!hasKey('records')) console.log('  no privacy request: the records key is not set (SCX_RECORDS_KEY)');
  else if (!(await db.countPrivacyRequests({ userId: students[0].id }))) {
    say(`a privacy request from ${students[0].studentId || students[0].id}`);
    if (!dry) {
      const today = BR.dayOf(now, AR.DEFAULT_SETTINGS.timezone);
      const dueOn = BR.addDays(today, 30);
      await db.savePrivacyRequest({
        id: `pr_${crypto.randomUUID()}`, ref: newRef(), userId: students[0].id, kind: 'access', sealed: store.seal({ text: 'Please send me a copy of the data you keep about me.' }), status: 'open', dueOn,
        answerSealed: '', refusedReason: null, handledBy: null, idemKey: null, idemHash: null, createdAt: iso(now), updatedAt: iso(now), closedAt: null,
      }, { expectedVersion: 0 });
    }
  }

  console.log(added ? `${added} sample item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
