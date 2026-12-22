'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/calendar');

const SAMPLES = [
  { who: '64000001', name: { en: 'My classes and exams', th: 'ตารางเรียนและตารางสอบของฉัน' }, sources: ['classes', 'exams', 'academic', 'assignments'], lang: 'th' },
  { who: 'teacher-001', name: { en: 'Teaching and advising', th: 'การสอนและการให้คำปรึกษา' }, sources: ['classes', 'exams', 'appointments'], lang: 'en' },
];

async function main() {
  const dry = process.argv.includes('--dry');
  const origin = (process.argv.find((a) => a.startsWith('--origin=')) || '--origin=').slice(9).replace(/\/+$/, '');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo calendar links');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no calendar links.`);
  let added = 0;
  for (const s of SAMPLES) {
    const [person] = await db.findUsersByStudentIds([s.who]);
    if (!person || person.active === false) {
      console.log(`  ${s.who}: no such active account, skipped`);
      continue;
    }
    if (await db.countCalendarFeeds({ userId: person.id, status: 'active' })) {
      console.log(`  ${s.who}: already has a calendar link`);
      continue;
    }
    added += 1;
    if (dry) {
      console.log(`  would add "${s.name.en}" for ${s.who} (${s.sources.join(', ')})`);
      continue;
    }
    const token = crypto.randomBytes(32).toString('base64url');
    await db.saveCalendarFeed({
      id: `cf_${crypto.randomUUID()}`, userId: person.id, name: s.name[s.lang] || s.name.en, sources: s.sources, lang: s.lang,
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'), tokenHint: token.slice(-4), status: 'active', revokedReason: null,
      createdAt: new Date().toISOString(), lastFetchedAt: null, fetches: 0, revokedAt: null,
    }, { expectedVersion: 0 });
    console.log(`  added "${s.name.en}" for ${s.who}; its link, shown only now: ${origin}/api/calendar/feed/${token}.ics`);
  }
  console.log(added ? `${added} sample calendar link(s) ${dry ? 'would be' : 'were'} added.` : 'Nothing to add: the accounts are missing or already have a link.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
