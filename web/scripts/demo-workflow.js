// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createFeatures } = require('../server/lib/features');
const { createAccess } = require('../server/lib/access');
const { initVault } = require('../server/lib/vault');
const { initSigning } = require('../server/lib/signing');
const { createEngine } = require('../server/lib/workflow');
const approvals = require('../server/lib/approvals');
const AR = require('../server/lib/academics/rules');
const S = require('../server/lib/grades/scale');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { QUICK_TRY, lockedMode } = require('../server/lib/site-mode');
const { castStudents } = require('./lib/demo-cast');
const clock = require('./lib/demo-clock');

const FLOWS = {
  'absences.termleave': ['advisor', 'head', 'registrar'],
  'registration.request': ['advisor', 'registrar'],
  'grades.change': ['review', 'registrar'],
  'graduation.apply': ['dean', 'registrar'],
  'standing.term': ['registrar'],
  'thesis.result': ['registrar'],
};
const LONG_WINDOW = 60;
const { now: TERM, next: { id: NEXT_TERM }, past: [, , { id: LAST_TERM }] } = clock.terms();
const NOW_TERM = TERM.id;
const PAST = { termId: LAST_TERM, courseCode: 'EE201', section: '01', letters: ['B', 'A', 'B+', 'C+', 'A', 'B', 'B+'] };
const REVIEWED = { courseCode: 'CS2102', letters: ['A', 'B+', 'B', 'A', 'C+', 'B', 'B+'] };
const COLLEAGUES = [
  { login: 'teacher-002', courseCode: 'ACC101', leaveAge: 1, awayAge: 5 },
  { login: 'teacher-006', courseCode: 'CS1101', leaveAge: 6, awayAge: 2 },
  { login: 'teacher-011', courseCode: 'CS1102', leaveAge: 0, awayAge: 13 },
];
const OPEN_REQUESTS = ['submitted', 'processing', 'attention'];

const filed = { ago: 0 };
const daysAgo = (days) => {
  filed.ago = days * clock.DAY;
};
const proven = { prove: async () => {} };
const dayFrom = (offset) => new Date(Date.now() + 7 * 36e5 + offset * 864e5).toISOString().slice(0, 10);
const weekday = (offset) => {
  let n = offset;
  while ([0, 6].includes(new Date(`${dayFrom(n)}T00:00:00Z`).getUTCDay())) n += 1;
  return dayFrom(n);
};

async function shortenFlows(engine) {
  const types = new Map((await engine.typeList()).map((x) => [x.type, x]));
  let changed = 0;
  for (const [type, ids] of Object.entries(FLOWS)) {
    const flow = types.get(type);
    if (!flow || flow.custom) continue;
    await engine.saveFlow(type, ids.map((id) => flow.defaultSteps.find((s) => s.id === id)), { id: 'demo', name: 'demo' });
    console.log(`  ${type}: ${ids.join(' → ')}`);
    changed += 1;
  }
  return changed;
}

function widenWindows(settings) {
  const saved = settings.getOverrides();
  settings.saveOverrides({ ...saved, absences: { ...saved.absences, missedExamDays: LONG_WINDOW }, grades: { ...S.settingsOf(settings), appealDays: LONG_WINDOW } });
}

async function approve(ctx, caseId, user) {
  const c = await ctx.db.getCase(caseId);
  await ctx.workflow.decide(caseId, user, { action: 'approve', version: c.version, note: '' }, proven);
  return true;
}

async function sendSheet(services, section, teacher, letters) {
  const view = await services.grades.view(teacher, section.id);
  await services.grades.saveEntries(teacher, section.id, {
    sheetVersion: view.sheet.version, items: view.entries.map((e, k) => ({ userId: e.userId, version: e.version || 0, letter: letters[k % letters.length] })),
  });
  const ready = await services.grades.view(teacher, section.id);
  return services.grades.submit(teacher, section.id, { version: ready.sheet.version, digest: ready.currentDigest }, proven);
}

async function publishedClass(ctx, services, people) {
  const { db } = ctx;
  const id = `${PAST.termId}|${PAST.courseCode}|${PAST.section}`;
  const course = await db.getCourse(PAST.courseCode);
  if (!course || await db.getSection(id)) return 0;
  const free = [];
  for (const u of [people.lead, ...people.others]) {
    if (free.length < PAST.letters.length && !(await db.listGrades({ userId: u.id, status: 'current', limit: 500 })).some((g) => g.courseCode === PAST.courseCode)) free.push(u);
  }
  const section = AR.readSection({ termId: PAST.termId, courseCode: PAST.courseCode, section: PAST.section, seats: 40, schedule: [], unitId: people.teacher.orgUnitId || '' }, { tree: ctx.access.tree() });
  await db.saveSection({ ...section, teacherIds: [people.teacher.id] });
  for (const u of free) await db.setEnrollment({ sectionId: id, userId: u.id, status: 'enrolled', source: 'staff', by: '' });
  daysAgo(10);
  const { caseId } = await sendSheet(services, section, people.teacher, PAST.letters);
  await approve(ctx, caseId, people.approver);
  await approve(ctx, caseId, people.staff);
  await services.grades.releaseDue();
  const [grade, ...rest] = (await db.listGrades({ sectionId: id, status: 'current', limit: 50 })).filter((g) => g.userId !== people.lead.id);
  if (!grade) return 0;
  daysAgo(4);
  await services.grades.appeal(await db.findUserById(grade.userId), { gradeId: grade.id, reason: 'ขอให้ตรวจคะแนนสอบปลายภาคข้อ 4 อีกครั้ง' });
  const miscounted = rest.find((g) => g.letter === 'B');
  if (!miscounted) return 1;
  daysAgo(8);
  await services.grades.createChange(people.teacher, { sectionId: id, items: [{ userId: miscounted.userId, to: 'B+', reason: 'รวมคะแนนสอบปลายภาคข้อ 4 ผิด' }] }, proven);
  console.log('  added a waiting grade change');
  return 2;
}

async function fileRequests(ctx, services) {
  for (const status of OPEN_REQUESTS) {
    for (const r of await ctx.db.listAllRequests({ status, limit: 500, sort: 'oldest' })) {
      filed.ago = Math.max(0, Date.now() - Date.parse(r.createdAt));
      await services.requests.sync(r.id);
    }
  }
}

async function placement(ctx, people) {
  const { db } = ctx;
  if (await db.countInternPlacements({ termId: NEXT_TERM })) return;
  const [company] = await db.listInternCompanies({ status: 'active', limit: 1 });
  if (!company) return;
  await db.saveInternPlacement({
    companyId: company.id, unitId: ctx.access.tree().rootId, termId: NEXT_TERM, kind: 'internship', title: { en: 'Engineering intern, next semester', th: 'นักศึกษาฝึกงานด้านวิศวกรรม ภาคเรียนหน้า' },
    description: { en: 'Work with the maintenance and software teams.', th: 'ทำงานร่วมกับทีมซ่อมบำรุงและทีมซอฟต์แวร์' }, seats: 8, fromDate: dayFrom(160), toDate: dayFrom(250),
    applyFrom: dayFrom(-7), applyTo: dayFrom(90), unitIds: [], status: 'open', createdBy: people.staff.id,
  }, { expectedVersion: 0 });
}

function samples(ctx, services, people) {
  const { db } = ctx;
  const { teacher, staff, others } = people;
  const [a, b, c, d, e] = people.advised;
  const register = async (user) => {
    const section = (await db.listSections({ termId: NEXT_TERM, limit: 50 })).find((s) => (s.seats || 0) > 10);
    if (!section) return null;
    const out = await services.registration.saveCart(user, { termId: NEXT_TERM, version: 0, items: [{ action: 'add', sectionId: section.id }] });
    const draft = out.cart || out.request;
    return services.registration.submit(user, { termId: NEXT_TERM, version: draft.version, digest: draft.digest });
  };
  const leave = (user) => services.absences.create(user, { kind: 'term_leave', termId: NEXT_TERM, reasonCode: 'family', note: 'ดูแลครอบครัวที่ต่างจังหวัด' });
  const topic = (user, en, th) => services.thesis.propose(user, { kind: 'project', title: { en, th }, advisorId: teacher.id });
  const transfer = async (user) => {
    const known = await db.getStudentRecord(people.lead.id);
    const own = await db.getStudentRecord(user.id);
    if (!known || !known.open.curriculumId) return null;
    if (!own || !own.open.curriculumId) {
      await db.saveStudentRecord({ userId: user.id, open: { ...(own ? own.open : {}), curriculumId: known.open.curriculumId }, sealed: own ? own.sealed : '' }, { expectedVersion: own ? own.version : 0 });
    }
    const { draft } = await services.transfer.saveDraft(user, {
      version: 0, institution: { name: 'วิทยาลัยเทคนิคตัวอย่าง', country: 'TH' }, evidenceIds: [], items: [{ from: { code: 'NET201', name: 'Computer Networks', credits: 3, letter: 'A', term: '2566-2' }, to: 'CS3102' }],
    });
    return services.transfer.submit(user, { version: draft.version }, proven);
  };
  const mobile = (user, number) => services.records.submit(user, { group: 'personal', values: { mobile: number } });
  const help = (user) => services.assistance.create(user, {
    needs: ['extra_time'], extraMinutes: 30, description: 'ขอเวลาสอบเพิ่มตามใบรับรองแพทย์', validTo: dayFrom(120), consentShare: true,
  }, proven);
  const classLeave = async (courseCode, n, note, by = teacher) => {
    if (dayFrom(0) < TERM.startsOn || dayFrom(0) > TERM.endsOn) return null;
    const section = (await db.listSections({ termId: NOW_TERM, limit: 500 })).find((s) => s.courseCode === courseCode && s.teacherIds.includes(by.id));
    const list = section ? (await db.listSectionEnrollments({ sectionId: section.id })).filter((x) => x.status === 'enrolled' && x.userId !== people.lead.id) : [];
    if (!list[n]) return null;
    return services.absences.create(await db.findUserById(list[n].userId), { kind: 'class', termId: NOW_TERM, from: dayFrom(0), to: dayFrom(0), sectionIds: [section.id], reasonCode: 'sick', note });
  };
  const missedExam = async () => {
    const today = dayFrom(0);
    const slot = (await db.listExamSlots({ termId: NOW_TERM, limit: 5000 })).find((s) => s.published && s.published.date < today && s.published.date > dayFrom(1 - LONG_WINDOW));
    const seat = slot ? (await db.listExamSeats({ slotId: slot.id })).find((s) => s.userId !== people.lead.id) : null;
    return seat && services.absences.create(await db.findUserById(seat.userId), { kind: 'missed_exam', examSlotId: slot.id, reasonCode: 'sick', note: 'ป่วยในวันสอบ' });
  };
  const book = async (user, code, on) => {
    const [resource] = await db.listBookingResources({ q: code, limit: 1 });
    return resource && services.bookings.book(user, { resourceId: resource.id, fromDate: on, toDate: on, purpose: 'ใช้นำเสนอโครงงานในชั้นเรียน' });
  };
  const apply = async (user) => {
    const [place] = await db.listInternPlacements({ termId: NEXT_TERM, limit: 1 });
    if (!place) return null;
    const { internship } = await services.internships.createApplication(user, { idemKey: `demo-intern-${user.studentId}`, placementId: place.id, role: 'ผู้ช่วยทีมซอฟต์แวร์' });
    return services.internships.submitApplication(user, internship.id, { version: internship.version });
  };
  const pay = async () => {
    const invoice = (await db.listFeeInvoices({ status: 'issued', limit: 200 })).find((x) => x.outstandingSatang > 0 && x.studentId !== people.lead.id);
    return invoice && services.fees.recordPayment(staff, { invoiceId: invoice.id, amountSatang: invoice.outstandingSatang, channel: 'cash', paidOn: dayFrom(0), reference: '', idemKey: 'demo-counter-payment' });
  };
  const review = async () => {
    const [found] = await db.listCases({ type: 'scholarships.application', status: 'pending', limit: 1 });
    if (!found) return null;
    const app = await db.getScholarshipApplication(found.payload.applicationId);
    await services.scholarships.review(teacher, app.id, { version: app.version, score: 86, note: 'ผลการเรียนดีและทำกิจกรรมสม่ำเสมอ' });
    return approve(ctx, found.id, teacher);
  };
  const sheet = async () => {
    const section = (await db.listSections({ termId: NOW_TERM, limit: 500 })).find((s) => s.courseCode === REVIEWED.courseCode && s.teacherIds.includes(teacher.id));
    return section && sendSheet(services, section, teacher, REVIEWED.letters);
  };
  const seenByAdvisor = async (made) => {
    const out = await made;
    if (!out) return null;
    const caseId = out.caseId || (out.internship ? out.internship.caseId : (out.request.cases || out.request.caseIds)[0].caseId);
    return approve(ctx, caseId, teacher);
  };
  const colleagueWork = people.colleagues.flatMap(({ user, advisee, courseCode, leaveAge, awayAge }) => [
    ['class leave (another teacher)', leaveAge, () => classLeave(courseCode, 1, 'มีไข้สูง แพทย์ให้พัก 2 วัน', user)],
    ['leave of absence (another advisor)', awayAge, () => advisee && leave(advisee)],
  ]);
  return [
    ['class leave', 0, () => classLeave('CS2101', 0, 'มีไข้ แพทย์ให้พัก 1 วัน')],
    ['class leave', 1, () => classLeave('CPE231', 2, 'ไปพบแพทย์ตามนัด')],
    ['missed exam', 2, missedExam],
    ['course registration', 1, () => register(a)],
    ['course registration (registrar)', 3, () => seenByAdvisor(register(b))],
    ['project topic', 5, () => topic(c, 'Smart parking for the campus', 'ระบบที่จอดรถอัจฉริยะในมหาวิทยาลัย')],
    ['project topic (head)', 2, () => seenByAdvisor(topic(d, 'Energy use of a teaching building', 'การใช้พลังงานของอาคารเรียน'))],
    ['leave of absence (head)', 9, () => seenByAdvisor(leave(e))],
    ['contact change', 0, () => mobile(others[14], '+66810000014')],
    ['contact change', 15, () => mobile(others[20], '+66810000020')],
    ['special assistance', 1, () => help(others[16])],
    ['equipment booking', 0, () => book(others[15], 'PROJ-01', weekday(3))],
    ['equipment booking', 3, () => book(others[22], 'CAM-01', weekday(4))],
    ['internship application', 2, () => apply(c)],
    ['internship application (office)', 12, () => seenByAdvisor(apply(b))],
    ['counter payment', 0, pay],
    ['scholarship award', 0, review],
    ['grade sheet', 1, sheet],
    ['credit transfer', 16, () => transfer(a)],
    ...colleagueWork,
  ];
}

async function colleaguesOf(db, made) {
  const out = [];
  for (const entry of COLLEAGUES) {
    const user = await db.findUserByLogin(entry.login);
    if (!user) continue;
    const [advisee] = made.filter((u) => u.advisorId === user.id).sort((a, b) => b.studentId.localeCompare(a.studentId));
    out.push({ ...entry, user, advisee });
  }
  return out;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo approvals');
  const db = await createDb(config.database, { root: config.root });
  const [lead, teacher, staff, approver] = await Promise.all(['student', 'teacher', 'staff', 'approver'].map((who) => db.findUserByLogin(QUICK_TRY[who])));
  const { made } = await castStudents(db);
  if (dry || lockedMode() !== 'demo' || !lead || !teacher || !staff || !approver || made.length < 30) {
    console.log('Nothing was added: work that waits for an approval is made only on a demo site with the sample accounts.');
    process.exit(0);
  }
  const settings = createSettings({ appConfig: config.app, envState });
  initVault(settings);
  initSigning(settings);
  const features = createFeatures({ settings });
  const access = createAccess(config.app, { features });
  await access.reload(db);
  const ctx = { db, settings, access, features, mail: null };
  ctx.workflow = createEngine({ db, access, settings, features: () => features, now: () => Date.now() - filed.ago });
  const services = approvals.attach(ctx);
  if (!(await shortenFlows(ctx.workflow))) {
    console.log('Everything was already there.');
    process.exit(0);
  }
  widenWindows(settings);
  const people = { lead, teacher, staff, approver, others: made, advised: made.filter((u) => u.advisorId === teacher.id), colleagues: await colleaguesOf(db, made) };
  await placement(ctx, people);
  let added = await publishedClass(ctx, services, people);
  daysAgo(0);
  await services.standing.computeDue();
  for (const [name, age, make] of samples(ctx, services, people)) {
    daysAgo(age);
    try {
      if (!(await make())) continue;
    } catch (err) {
      throw new Error(`${name}: ${err.code || err.message} ${JSON.stringify(err.fields || err.extra || '')}`);
    }
    console.log(`  added a waiting ${name}`);
    added += 1;
  }
  await fileRequests(ctx, services);
  console.log(`${added} piece(s) of work wait for the sample teachers, staff member or approver.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
