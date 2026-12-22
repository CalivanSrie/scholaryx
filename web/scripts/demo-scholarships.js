'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/scholarships');
const AR = require('../server/lib/academics/rules');
const { addDays } = require('../server/lib/exams/common');

const CALLS = [
  { code: 'DEMO-MERIT', name: { en: 'Merit scholarship', th: 'ทุนเรียนดี' }, sponsor: 'Alumni association', kind: 'grant', amountSatang: 1000000, awards: 5, minReviews: 1, showGpax: true },
  { code: 'DEMO-NEED', name: { en: 'Tuition support', th: 'ทุนช่วยเหลือค่าเล่าเรียน' }, sponsor: 'University fund', kind: 'tuition', amountSatang: 1500000, awards: 10, minReviews: 1, showGpax: false },
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo scholarships');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no scholarships.`);
  const top = (await db.listOrgUnits()).find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const roleIds = (await db.listRoles()).filter((r) => (r.permissions || []).includes('scholarships.review')).map((r) => r.id);
  const committee = [];
  for (const roleId of roleIds) {
    for (const u of await db.listUsers({ roleId, active: true, limit: 50 })) {
      if ((u.roles || []).some((a) => roleIds.includes(a.roleId) && a.scopeUnitId === top.id) && !committee.includes(u.id) && committee.length < 3) committee.push(u.id);
    }
  }
  const terms = typeof db.listTerms === 'function' ? await db.listTerms() : [];
  const term = terms.length ? terms[terms.length - 1].id : null;
  const today = AR.today(AR.DEFAULT_SETTINGS.timezone);
  let added = 0;
  for (const c of CALLS) {
    if (await db.countScholarshipCalls({ code: c.code })) continue;
    const kind = c.kind === 'tuition' && !term ? 'grant' : c.kind;
    const status = committee.length ? 'open' : 'draft';
    console.log(`  ${dry ? 'would add' : 'added'} ${c.code} (${status})`);
    added += 1;
    if (dry) continue;
    await db.saveScholarshipCall({
      id: `sc_${crypto.randomUUID()}`, unitId: top.id, code: c.code, name: c.name, description: { en: '', th: '' }, sponsor: c.sponsor, kind, amountSatang: c.amountSatang, currency: 'THB',
      awards: c.awards, opensOn: today, closesOn: addDays(today, 30), termId: kind === 'tuition' ? term : null,
      eligibility: { unitIds: [], admitYears: [], minGpax: null, showGpax: c.showGpax }, documents: [], committeeIds: committee, minReviews: Math.min(c.minReviews, Math.max(1, committee.length)),
      advisorStep: false, status, createdBy: 'demo', updatedBy: 'demo',
    }, { expectedVersion: 0 });
  }
  console.log(added ? `${added} sample call(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
