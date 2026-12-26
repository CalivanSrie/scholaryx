'use strict';

const workflow = require('../workflow');
const R = require('./requests');
const C = require('./certificates');
const E = require('./enrolment');
const RC = require('./records');
const GR = require('./grades');
const RG = require('./registration');
const EX = require('./exams');
const AS = require('./assistance');
const AB = require('./absences');
const GD = require('./graduation');
const SD = require('./standing');
const CT = require('./competency');
const TR = require('./transfer');
const TH = require('./thesis');
const IN = require('./integrity');
const EV = require('./evaluation');
const BK = require('./bookings');
const FE = require('./fees');
const SCH = require('./scholarships');
const AC = require('./activities');
const IS = require('./internships');
const RTN = require('./retention');
const ITG = require('./integrations');
const ADM = require('./admissions');
const F = require('./facts');
const grants = require('../grants');

const flows = new WeakMap();

function flowFor(db) {
  const f = db ? flows.get(db) : null;
  if (!f) {
    const err = new Error('approvals_not_ready');
    err.code = 'approvals_not_ready';
    throw err;
  }
  return f;
}

let registered = false;

function registerTypes(registry = workflow) {
  if (registered && registry === workflow) return;
  registry.registerType(R.TYPE, {
    feature: 'requests',
    name: { en: 'Document request', th: 'คำร้องขอเอกสาร' },
    defaultSteps: R.STEPS,
    quiet: true,
    describe: R.describe,
    facts: F.documentRequest,
    filed: F.documentFiled,
    href: R.href,
    actions: R.actions,
    guard: (c, opts) => flowFor(opts.db).requests.guard(c, opts),
    personal: R.isSignerStep,
    onDecided: (c, { db }) => flowFor(db).requests.onDecided(c),
  });
  registry.registerType(C.TYPE, {
    feature: 'docgen',
    name: { en: 'Certificate to issue', th: 'หนังสือรับรองที่ขอออก' },
    defaultSteps: C.STEPS,
    describe: C.describe,
    href: C.href,
    actions: ['approve', 'reject'],
    guard: (c, opts) => flowFor(opts.db).certificates.guard(c, opts),
    onDecided: (c, { db }) => flowFor(db).certificates.onDecided(c),
  });
  registry.registerType(E.TYPE, {
    feature: 'academics',
    name: { en: 'Course registration', th: 'การลงทะเบียนรายวิชา' },
    defaultSteps: E.STEPS,
    describe: E.describe,
    facts: F.enrolment,
    onDecided: (c, { db }) => flowFor(db).enrolment.onDecided(c),
  });
  RC.registerTypes(registry, flowFor);
  GR.registerTypes(registry, flowFor);
  RG.registerTypes(registry, flowFor);
  EX.registerTypes(registry, flowFor);
  AS.registerTypes(registry, flowFor);
  AB.registerTypes(registry, flowFor);
  GD.registerTypes(registry, flowFor);
  SD.registerTypes(registry, flowFor);
  CT.registerTypes(registry, flowFor);
  TR.registerTypes(registry, flowFor);
  TH.registerTypes(registry, flowFor);
  IN.registerTypes(registry, flowFor);
  EV.registerTypes(registry, flowFor);
  BK.registerTypes(registry, flowFor);
  FE.registerTypes(registry, flowFor);
  SCH.registerTypes(registry, flowFor);
  AC.registerTypes(registry, flowFor);
  IS.registerTypes(registry, flowFor);
  RTN.registerTypes(registry, flowFor);
  ITG.registerTypes(registry, flowFor);
  ADM.registerTypes(registry, flowFor);
  require('../admissions/enrol').registerTypes(registry, flowFor);
  if (registry === workflow) registered = true;
}

async function startUp(ctx, log = console) {
  try {
    const kept = await C.keepEarlierTemplates(ctx.db, ctx.settings);
    if (kept) log.log(`[approvals] document templates saved before the approval choice keep issuing at once: ${kept}`);
  } catch (err) {
    log.warn(`[approvals] could not mark the earlier document templates: ${err.message}`);
  }
  try {
    const out = await attach(ctx).requests.migrate();
    if (out.moved || out.failed) log.log(`[approvals] open requests moved to the approval steps: ${out.moved}${out.failed ? `, not moved: ${out.failed}` : ''}`);
    return out;
  } catch (err) {
    log.warn(`[approvals] could not move the open requests to the approval steps: ${err.message}`);
    return null;
  }
}

function attach(ctx) {
  registerTypes();
  grants.attach(ctx);
  if (flows.has(ctx.db)) return flows.get(ctx.db);
  const engine = () => ctx.workflow || null;
  const made = {
    requests: R.createRequestFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, mail: ctx.mail, uploads: ctx.uploads, features: ctx.features, engine }),
    certificates: C.createCertificateFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, docgen: () => ctx.docgen || null }),
    enrolment: E.createEnrolmentFlow({ db: ctx.db, settings: ctx.settings, features: ctx.features, engine }),
    records: RC.createRecordFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads, mail: ctx.mail, demoGuard: ctx.demoGuard }),
    grades: GR.createGradeFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail, privateDir: ctx.settings && ctx.settings.privateDir ? ctx.settings.privateDir : '' }),
    registration: RG.createRegistrationFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail }),
    exams: EX.createExamFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail }),
    assistance: AS.createAssistFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail, uploads: ctx.uploads }),
    absences: AB.createAbsenceFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail, uploads: ctx.uploads, exams: () => flows.get(ctx.db).exams, records: () => flows.get(ctx.db).records }),
    graduation: GD.createGraduationFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine }),
    standing: SD.createStandingFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, mail: ctx.mail }),
    competency: CT.createCompetencyFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine }),
    transfer: TR.createTransferFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads }),
    thesis: TH.createThesisFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads, mail: ctx.mail }),
    integrity: IN.createIntegrityFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads, mail: ctx.mail }),
    evaluation: EV.createEvaluationFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine }),
    bookings: BK.createBookingFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine }),
    fees: FE.createFeeFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, docgen: () => ctx.docgen || null, uploads: ctx.uploads }),
    scholarships: SCH.createScholarshipFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads }),
    activities: AC.createActivityFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine, uploads: ctx.uploads, docgen: () => ctx.docgen || null }),
    internships: IS.createInternshipFlow({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, engine }),
    retention: RTN.createRetentionFlow({ ctx }),
    integrations: ITG.createIntegrationsFlow({ ctx }),
    admissions: ADM.createAdmissionsFlow({ ctx }),
    admissionsEnrol: require('../admissions/enrol').createEnrolFlow({ ctx }),
  };
  flows.set(ctx.db, made);
  return made;
}

module.exports = { attach, startUp, registerTypes, flowFor, requests: R, certificates: C, enrolment: E, records: RC, grades: GR, registration: RG, exams: EX, assistance: AS, absences: AB, graduation: GD, standing: SD, competency: CT, transfer: TR, thesis: TH, integrity: IN, evaluation: EV, bookings: BK, fees: FE, scholarships: SCH, activities: AC, internships: IS, retention: RTN, integrations: ITG, admissions: ADM };
