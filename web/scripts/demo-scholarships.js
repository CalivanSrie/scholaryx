'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createFeatures } = require('../server/lib/features');
const { createAccess } = require('../server/lib/access');
const { initVault } = require('../server/lib/vault');
const { createEngine } = require('../server/lib/workflow');
const approvals = require('../server/lib/approvals');
const { QUICK_TRY } = require('../server/lib/site-mode');
const { FACULTIES, STUDENTS, castStudents } = require('./lib/demo-cast');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/scholarships');
const AR = require('../server/lib/academics/rules');
const { addDays } = require('../server/lib/exams/common');

const paper = (key, th, en) => ({ key, name: { th, en }, required: false });
const TRANSCRIPT = paper('transcript', 'ใบแสดงผลการเรียน', 'Transcript');
const ESSAY = paper('essay', 'เรียงความแนะนำตัว 1 หน้า', 'A one-page personal statement');

const CALLS = [
  {
    code: 'SCH-MERIT', name: { en: 'Merit scholarship', th: 'ทุนเรียนดี' }, sponsor: 'สมาคมศิษย์เก่ามหาวิทยาลัยตัวอย่าง', kind: 'tuition', amountSatang: 1900000, awards: 30, minReviews: 1, showGpax: true, opened: -14, open: 21,
    description: { th: 'สำหรับนักศึกษาที่มีผลการเรียนดี คณะกรรมการพิจารณาจากเกรดเฉลี่ยสะสมและความประพฤติ ทุนหักจากค่าเล่าเรียนหลังประกาศผล', en: 'For students with good results. The committee looks at the grade point average and conduct. The award is taken off the tuition fee after the results are announced.' },
    documents: [TRANSCRIPT, ESSAY],
  },
  {
    code: 'SCH-NEED', name: { en: 'Tuition support', th: 'ทุนช่วยเหลือค่าเล่าเรียน' }, sponsor: 'กองทุนมหาวิทยาลัยตัวอย่าง', kind: 'tuition', amountSatang: 1200000, awards: 50, minReviews: 1, showGpax: false, opened: -7, open: 30,
    description: { th: 'สำหรับนักศึกษาที่ครอบครัวมีรายได้น้อย เกรดเฉลี่ยสะสม 2.00 ขึ้นไป แนบหนังสือรับรองรายได้ของครอบครัวและเรียงความ 1 หน้า', en: 'For students from low-income families with a grade point average of 2.00 or more. Attach proof of family income and a one-page statement.' },
    documents: [paper('income', 'หนังสือรับรองรายได้ของครอบครัว', 'Proof of family income'), ESSAY],
  },
  {
    code: 'SCH-ACT', name: { en: 'Outstanding activity scholarship', th: 'ทุนกิจกรรมดีเด่น' }, sponsor: 'กองทุนพัฒนานักศึกษา', kind: 'grant', amountSatang: 1000000, awards: 15, minReviews: 1, showGpax: false, opened: -7, open: 30,
    description: { th: 'สำหรับนักศึกษาที่ทำกิจกรรมต่อเนื่องและมีชั่วโมงกิจกรรมครบตามเกณฑ์ แนบใบแสดงผลกิจกรรมและภาพผลงาน', en: 'For students who have kept up their activities and have the required activity hours. Attach the activity transcript and pictures of the work.' },
    documents: [paper('activities', 'ใบแสดงผลกิจกรรม', 'Activity transcript'), paper('portfolio', 'ภาพหรือแฟ้มผลงาน', 'Pictures or portfolio')],
  },
];

const STATEMENTS = [
  'วันเสาร์อาทิตย์ผมช่วยที่บ้านขายของ ทุนนี้จะใช้ซื้ออุปกรณ์การเรียนและทำให้มีเวลาอ่านหนังสือมากขึ้น',
  'ผลการเรียนของผมดีขึ้นต่อเนื่อง ทุนนี้จะช่วยให้มีเวลาเรียนมากขึ้น',
  'หนูทำกิจกรรมจิตอาสาทุกภาคเรียนและเป็นกรรมการชมรมมาสองปี อยากทำต่อโดยไม่ต้องรับงานพิเศษเพิ่ม',
  'ที่บ้านมีรายได้น้อย ทุนนี้ช่วยเรื่องค่าเล่าเรียนได้มาก',
];

async function applications(db, config, envState) {
  const { lead, made } = await castStudents(db);
  if (!made.length || typeof db.countScholarshipApplications !== 'function') return 0;
  const settings = createSettings({ appConfig: config.app, envState });
  initVault(settings);
  const features = createFeatures({ settings });
  const access = createAccess(config.app, { features });
  await access.reload(db);
  const ctx = { db, settings, access, features, mail: null };
  ctx.workflow = createEngine({ db, access, settings, features: () => features });
  const service = approvals.attach(ctx).scholarships;
  const calls = [];
  for (const c of CALLS) calls.push(...await db.listScholarshipCalls({ code: c.code, limit: 1 }));
  const engineering = made.filter((u) => STUDENTS.some((s) => s.studentId === u.studentId && s.faculty === 'eng')).slice(0, 8);
  let added = 0;
  for (const [i, user] of [...(lead ? [lead] : []), ...engineering].entries()) {
    const call = calls[(i + 1) % calls.length];
    if (!call || call.status !== 'open' || await db.countScholarshipApplications({ studentId: user.id })) continue;
    const given = { callId: call.id, statement: STATEMENTS[i % STATEMENTS.length], idemKey: `demo-scholarship-${user.studentId}` };
    const { application } = await service.createApplication(user, call.eligibility.showGpax ? { ...given, shareGpax: true } : given);
    if (i % 4 !== 3) await service.submit(user, application.id, { version: application.version });
    console.log(`  added a scholarship application of ${user.studentId} for ${call.code}`);
    added += 1;
  }
  return added;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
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
  let callUnit = top.id;
  if (!committee.length) {
    const faculty = (await db.listOrgUnits()).find((u) => u.name.th === FACULTIES.eng.th);
    const first = await db.findUserByLogin(QUICK_TRY.teacher);
    if (faculty && first && (first.roles || []).some((a) => roleIds.includes(a.roleId) && a.scopeUnitId === faculty.id)) committee.push(first.id);
    for (const roleId of faculty ? roleIds : []) {
      for (const u of await db.listUsers({ roleId, active: true, limit: 50 })) {
        if ((u.roles || []).some((a) => roleIds.includes(a.roleId) && a.scopeUnitId === faculty.id) && !committee.includes(u.id) && committee.length < 3) committee.push(u.id);
      }
    }
    if (committee.length) callUnit = faculty.id;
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
      id: `sc_${crypto.randomUUID()}`, unitId: callUnit, code: c.code, name: c.name, description: c.description, sponsor: c.sponsor, kind, amountSatang: c.amountSatang, currency: 'THB',
      awards: c.awards, opensOn: addDays(today, c.opened), closesOn: addDays(today, c.open), termId: kind === 'tuition' ? term : null,
      eligibility: { unitIds: [], admitYears: [], minGpax: null, showGpax: c.showGpax }, documents: c.documents, committeeIds: committee, minReviews: Math.min(c.minReviews, Math.max(1, committee.length)),
      advisorStep: false, status, createdBy: 'demo', updatedBy: 'demo',
    }, { expectedVersion: 0 });
  }
  if (!dry) added += await applications(db, config, envState);
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
