'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { createBase, sha, isPlain } = require('../exams/common');
const { createApprover } = require('../graduation/approver');
const AR = require('../academics/rules');
const languages = require('../languages');
const F = require('../records/fields');
const { customLists } = require('../records/lists');
const { createStore } = require('../records/store');
const { createAccountRules, EMAIL, STUDENT_ID } = require('../account-rules');
const { unitName } = require('../org');
const gate = require('./index');
const { IDS } = require('../../db/admissions/rows');

const FEATURE = 'admissions';
const TYPE = 'admissions.enrolment';
const RIGHT = 'admissions.enrol';
const BATCH_MAX = 200;
const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const BODY_KEYS = ['applicationIds', 'idemKey', 'password', 'code'];
const MAIN_METHODS = ['claimAdmissionEnrolment', 'getAdmissionEnrolment', 'listAdmissionEnrolments', 'finishAdmissionEnrolment', 'getCurriculum', 'findUserByLogin', 'createUser', 'updateUser'];
const ADM_METHODS = ['admissionsRoundCounts', 'getAdmissionsRoundCounts', 'keepAdmissionsRoundCounts', 'markAdmissionsRoundPurged', 'listAdmissionsRoundsToPurge',
  'admissionsPlacements', 'admissionsApplicantsByIds', 'purgeAdmissionsApplication', 'deleteAdmissionsApplicantIfUnused'];
const RECORD_METHODS = ['getStudentRecord', 'saveStudentRecord'];
const ENROL_ROUND_STATUSES = ['announced', 'done'];
const LIST_STATUSES = ['confirmed', 'enrolled'];
const SHOWN_ROUND_STATUSES = ['open', 'closed', 'reviewing', 'announced', 'done'];
const TAB_RIGHTS = [RIGHT, 'admissions.view', 'admissions.manage'];
const DEFAULT_FORMAT = '{YY}{faculty:2}{seq:4}';
const SETTINGS_DEFAULTS = Object.freeze({ retentionDays: 365, studentIdFormat: DEFAULT_FORMAT });
const METHOD_OF_KIND = { quota: 'quota', portfolio: 'portfolio', exam: 'admission', direct: 'direct' };
const COPIED = ['name.th', 'name.en', 'birth.date', 'nationality', 'mobile', 'email.personal', 'previous.qualification', 'previous.institution'];
const ADDRESS_GROUPS = new Set(['registered', 'current']);
const STEPS = [{
  id: 'enrol', name: { en: 'Second enrolment officer', th: 'เจ้าหน้าที่ขึ้นทะเบียนคนที่สอง' }, approvers: [{ kind: 'permission', permission: RIGHT }],
  mode: 'any', parallel: false, slaHours: 168, escalateTo: null, requireProof: true,
}];

function parseFormat(text) {
  const src = typeof text === 'string' ? text : '';
  if (!src || src.length > 60) return null;
  const parts = [];
  const re = /\{(YYYY|YY|faculty:([1-4])|seq:([3-9]))\}|([A-Za-z0-9-]+)/gy;
  let m;
  let at = 0;
  while (at < src.length) {
    re.lastIndex = at;
    m = re.exec(src);
    if (!m) return null;
    at = re.lastIndex;
    if (m[4]) parts.push({ kind: 'text', value: m[4] });
    else if (m[1] === 'YYYY' || m[1] === 'YY') parts.push({ kind: m[1] });
    else if (m[2]) parts.push({ kind: 'faculty', width: Number(m[2]) });
    else parts.push({ kind: 'seq', width: Number(m[3]) });
  }
  const seqs = parts.filter((p) => p.kind === 'seq');
  if (seqs.length !== 1) return null;
  const fixed = parts.reduce((n, p) => n + (p.kind === 'text' ? p.value.length : p.kind === 'YYYY' ? 4 : p.kind === 'YY' ? 2 : p.width), 0);
  if (fixed < 3 || fixed > 32) return null;
  return parts;
}

function renderFormat(parts, { year, faculty }) {
  const at = parts.findIndex((p) => p.kind === 'seq');
  const piece = (p) => {
    if (p.kind === 'text') return p.value;
    if (p.kind === 'YYYY') return String(year).padStart(4, '0').slice(-4);
    if (p.kind === 'YY') return String(year).padStart(4, '0').slice(-2);
    return String(faculty || '').replace(/\D/g, '').padStart(p.width, '0').slice(-p.width);
  };
  const before = parts.slice(0, at).map(piece).join('');
  const after = parts.slice(at + 1).map(piece).join('');
  return { before, after, width: parts[at].width, counterKey: `${before}_${after}` };
}

function readSettings(saved) {
  const src = isPlain(saved) ? saved : {};
  const days = Number.isInteger(src.retentionDays) && src.retentionDays >= 90 && src.retentionDays <= 1825 ? src.retentionDays : SETTINGS_DEFAULTS.retentionDays;
  const format = typeof src.studentIdFormat === 'string' && parseFormat(src.studentIdFormat) ? src.studentIdFormat : DEFAULT_FORMAT;
  return { retentionDays: days, studentIdFormat: format };
}

function createEnrol(ctx, { log = console } = {}) {
  const { db, settings, access } = ctx;
  const base = createBase({ db, settings, access, features: ctx.features, engine: () => ctx.workflow || null, mail: ctx.mail, log, feature: FEATURE, tag: 'admissions' });
  const svc = Object.assign(base, { ctx, FEATURE, TYPE, RIGHT, BATCH_MAX });
  const approver = createApprover({ db, access });
  const x = () => gate.forCtx(ctx);
  const has = (o, list) => Boolean(o) && list.every((m) => typeof o[m] === 'function');
  svc.adb = () => x().db();
  svc.on = () => x().on() && has(svc.adb(), ADM_METHODS);
  svc.enrolReady = () => svc.on() && has(db, MAIN_METHODS) && has(db, RECORD_METHODS) && Boolean(ctx.features && ctx.features.on('studentRecords'));
  svc.hook = async () => {};
  svc.clock = () => Date.now();
  svc.rootId = () => access.tree().rootId;
  svc.settings = () => readSettings(settings && typeof settings.get === 'function' ? (settings.get() || {}).admissions : null);
  svc.zone = () => AR.settingsOf(settings).timezone;
  svc.era = () => AR.settingsOf(settings).yearEra;
  svc.mode = () => (ctx.siteMode === 'demo' ? 'demo' : 'real');
  svc.over = (user, right, round) => base.can(user, right, { unitId: (round && round.unitId) || '' });
  svc.holds = (user, right) => base.can(user, right);
  svc.idOk = (kind, id) => typeof id === 'string' && IDS[kind].test(id);
  svc.admAudit = (entry) => svc.adb().addAdmissionsAudit(entry);

  svc.session = (user) => {
    if (!svc.on()) return null;
    const out = { enrol: svc.enrolReady() && svc.holds(user, RIGHT), view: svc.holds(user, 'admissions.view'), manage: svc.holds(user, 'admissions.manage') };
    return out.enrol || out.view || out.manage ? out : null;
  };

  svc.roundFor = async (user, id, rights) => {
    if (!svc.idOk('round', id)) throw svc.fail(404, 'not_found');
    if (!rights.some((r) => svc.holds(user, r))) throw svc.fail(403, 'forbidden');
    const round = await svc.adb().getRound(id);
    if (!round || !rights.some((r) => svc.over(user, r, round))) throw svc.fail(404, 'not_found');
    return round;
  };

  const locks = new Map();
  svc.serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };

  const programmeName = (cur) => (cur ? { en: (cur.name && cur.name.en) || cur.code || '', th: (cur.name && cur.name.th) || cur.code || '' } : null);
  async function programmesOf(round) {
    const list = await svc.adb().listProgrammes(round.id);
    const curricula = new Map();
    for (const p of list) if (p.curriculumId && !curricula.has(p.curriculumId)) curricula.set(p.curriculumId, typeof db.getCurriculum === 'function' ? await db.getCurriculum(p.curriculumId) : null);
    return list.map((p) => ({ id: p.id, curriculumId: p.curriculumId, majorId: p.majorId, level: p.level, programType: p.programType, name: programmeName(curricula.get(p.curriculumId)) }));
  }
  svc.programmesOf = programmesOf;
  const roundView = (r) => ({ id: r.id, code: r.code, name: r.name, kind: r.kind, status: r.status, unitId: r.unitId, confirmBy: r.confirmBy });
  svc.roundView = roundView;

  svc.batchOf = (c) => {
    try {
      const b = c && c.payload && typeof c.payload.sealed === 'string' ? x().openJson(c.payload.sealed) : null;
      if (!isPlain(b) || !svc.idOk('round', b.roundId) || !Array.isArray(b.applicationIds)) return null;
      return { roundId: b.roundId, applicationIds: b.applicationIds.filter((id) => svc.idOk('application', id)).slice(0, BATCH_MAX) };
    } catch {
      return null;
    }
  };

  async function pendingCases(roundId) {
    if (typeof db.listCases !== 'function') return [];
    const out = [];
    for (const c of await db.listCases({ type: TYPE, status: 'pending', limit: 500 })) {
      const batch = svc.batchOf(c);
      if (batch && batch.roundId === roundId) out.push({ ...c, batch });
    }
    return out;
  }

  svc.rounds = async (user, query) => {
    const rights = TAB_RIGHTS.filter((r) => svc.holds(user, r));
    if (!rights.length) throw svc.fail(403, 'forbidden');
    const scope = svc.scopeOf(user, rights);
    const filter = { status: SHOWN_ROUND_STATUSES, ...(scope === null ? {} : { unitIds: scope }) };
    const { limit, offset } = svc.pageOf(query);
    if (scope !== null && !scope.length) return { items: [], total: 0, limit, offset };
    const [items, total] = await Promise.all([svc.adb().listRounds({ ...filter, limit, offset }), svc.adb().countRounds(filter)]);
    const ready = svc.enrolReady();
    return {
      limit, offset, total,
      items: items.map((r) => ({
        ...roundView(r),
        enrol: ready && ENROL_ROUND_STATUSES.includes(r.status) && svc.over(user, RIGHT, r), view: svc.over(user, 'admissions.view', r), manage: svc.over(user, 'admissions.manage', r),
      })),
    };
  };

  function nameOf(details) {
    const v = isPlain(details && details.values) ? details.values : isPlain(details) ? details : {};
    const th = typeof v['name.th'] === 'string' ? v['name.th'] : '';
    const en = typeof v['name.en'] === 'string' ? v['name.en'] : '';
    return { th, en };
  }
  svc.detailsOf = (applicant) => {
    if (!applicant || !applicant.sealed) return {};
    try {
      const d = x().openJson(applicant.sealed);
      return isPlain(d && d.values) ? d.values : isPlain(d) ? d : {};
    } catch {
      return {};
    }
  };
  svc.emailOf = (applicant) => {
    try {
      return applicant && applicant.emailSealed ? x().normalEmail(x().open(applicant.emailSealed)) : '';
    } catch {
      return '';
    }
  };

  svc.applications = async (user, roundId, query) => {
    if (!svc.enrolReady()) throw svc.fail(403, 'forbidden');
    const round = await svc.roundFor(user, roundId, [RIGHT]);
    const status = svc.get(query, 'status') || 'confirmed';
    if (!LIST_STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const adb = svc.adb();
    const [items, total] = await Promise.all([adb.listApplications({ roundId: round.id, status, limit, offset }), adb.countApplications({ roundId: round.id, status })]);
    const ids = items.map((a) => a.id);
    const [enrolments, placements, programmes, pending] = await Promise.all([
      ids.length ? db.listAdmissionEnrolments({ applicationIds: ids }) : [], ids.length ? adb.admissionsPlacements(ids) : new Map(), programmesOf(round), pendingCases(round.id),
    ]);
    const byApp = new Map(enrolments.map((e) => [e.applicationId, e]));
    const waiting = new Map();
    for (const c of pending) for (const id of c.batch.applicationIds) waiting.set(id, c.reference || c.id);
    const names = svc.over(user, 'admissions.view', round);
    const people = names && items.length ? await adb.admissionsApplicantsByIds(items.map((a) => a.applicantId)) : new Map();
    return {
      round: roundView(round), programmes, total, limit, offset, names, batchMax: BATCH_MAX,
      items: items.map((a) => {
        const e = byApp.get(a.id);
        const placed = placements.get(a.id);
        return {
          id: a.id, number: a.number, status: a.status, programmeId: (placed && placed.programmeId) || a.programmeIds[0] || null,
          studentId: e && e.status === 'done' ? e.studentId : null, waiting: waiting.get(a.id) || null,
          ...(names ? { name: nameOf(svc.detailsOf(people.get(a.applicantId))) } : {}),
        };
      }),
    };
  };

  function readBody(body) {
    if (!isPlain(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!BODY_KEYS.includes(k)) throw svc.invalid({ [k]: 'unknown_field' });
    if (typeof body.idemKey !== 'string' || !IDEM.test(body.idemKey)) throw svc.invalid({ idemKey: 'invalid' });
    const list = Array.isArray(body.applicationIds) ? body.applicationIds : null;
    if (!list || !list.length || list.length > BATCH_MAX) throw svc.invalid({ applicationIds: list && list.length > BATCH_MAX ? 'too_many' : 'required' });
    if (list.some((id) => !svc.idOk('application', id))) throw svc.invalid({ applicationIds: 'invalid' });
    if (new Set(list).size !== list.length) throw svc.invalid({ applicationIds: 'duplicate' });
    return { applicationIds: list, idemKey: body.idemKey };
  }

  const caseIdOf = (user, idemKey) => `wf_${crypto.createHash('sha256').update(`admissions.enrol|${user.id}|${idemKey}`).digest('base64url').slice(0, 16)}`;

  svc.request = async (user, roundId, body, { prove }) => {
    if (!svc.enrolReady()) throw svc.fail(404, 'not_found');
    const round = await svc.roundFor(user, roundId, [RIGHT]);
    const given = readBody(body);
    const idemHash = sha({ roundId: round.id, applicationIds: given.applicationIds });
    const caseId = caseIdOf(user, given.idemKey);
    return svc.serial(`round|${round.id}`, async () => {
      const seen = typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
      if (seen) {
        if (!seen.payload || seen.payload.idemHash !== idemHash || seen.type !== TYPE) throw svc.fail(409, 'idempotency_mismatch');
        return { caseId: seen.id, reference: seen.reference, count: seen.payload.count };
      }
      const e = svc.requireEngine();
      const adb = svc.adb();
      const apps = await adb.listApplications({ ids: given.applicationIds, limit: BATCH_MAX });
      const byId = new Map(apps.map((a) => [a.id, a]));
      const bad = given.applicationIds.filter((id) => {
        const a = byId.get(id);
        return !a || a.roundId !== round.id || a.status !== 'confirmed';
      });
      if (bad.length) throw svc.fail(409, 'not_confirmed', { count: bad.length });
      const done = (await db.listAdmissionEnrolments({ applicationIds: given.applicationIds })).filter((r) => r.status === 'done');
      if (done.length) throw svc.fail(409, 'not_confirmed', { count: done.length });
      const busy = new Set((await pendingCases(round.id)).flatMap((c) => c.batch.applicationIds));
      const clash = given.applicationIds.filter((id) => busy.has(id));
      if (clash.length) throw svc.fail(409, 'enrol_pending', { count: clash.length });
      await prove();
      const n = given.applicationIds.length;
      const made = await e.start({
        id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: round.unitId || svc.rootId(),
        title: { en: `Enrol ${n} applicants of round ${round.code}`, th: `ขึ้นทะเบียนผู้สมัคร ${n} คน รอบ ${round.code}` },
        payload: { code: round.code, count: n, askedOn: AR.today(svc.zone()), idemHash, sealed: x().sealJson({ roundId: round.id, applicationIds: given.applicationIds }) },
      });
      svc.audit({ action: 'admissions_enrol_requested', name: `${round.code} ${made.reference} count=${n}` }, user);
      await svc.admAudit({ action: 'enrol.requested', roundId: round.id, by: user.id, detail: { count: n, caseId: made.id } }).catch(() => {});
      return { caseId: made.id, reference: made.reference, count: n };
    });
  };

  svc.eligible = async (c, user, step) => {
    if (!svc.on() || !user) return false;
    const batch = svc.batchOf(c);
    const round = batch ? await svc.adb().getRound(batch.roundId) : null;
    if (!round || !svc.over(user, RIGHT, round)) return false;
    return approver.eligible(c, user, step);
  };

  svc.guard = async (c, { action }) => {
    if (action !== 'approve') return;
    if (!svc.enrolReady()) throw svc.fail(409, 'enrol_unavailable');
    const batch = svc.batchOf(c);
    const round = batch ? await svc.adb().getRound(batch.roundId) : null;
    if (!round) throw svc.fail(409, 'round_missing');
  };

  function actingAccess(actor) {
    const allowed = (u, k) => Boolean(u) && u.id === actor.id && k === 'admin.users';
    return Object.assign(Object.create(access), {
      can: (u, k, target) => allowed(u, k) || access.can(u, k, target),
      require: (u, k, target) => (allowed(u, k) ? undefined : access.require(u, k, target)),
    });
  }

  function yearsOf(round) {
    const day = AR.today(svc.zone());
    const ce = (round && round.academicYear) || Number(day.slice(0, 4));
    return { day, ce, shown: svc.era() === 'BE' ? ce + F.BE_OFFSET : ce };
  }

  function facultyNumber(unitId) {
    const tree = access.tree();
    const fac = unitId && tree.byId.has(unitId) ? tree.facultyOf(unitId) : null;
    if (!fac) return { unit: null, digits: '0' };
    const digits = String(fac.code || '').replace(/\D/g, '');
    if (digits) return { unit: fac, digits };
    const list = tree.list.filter((u) => u.kind === 'faculty').sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.code).localeCompare(String(b.code)) || a.id.localeCompare(b.id));
    return { unit: fac, digits: String(list.findIndex((u) => u.id === fac.id) + 1) };
  }

  function seedValues(details, round, programme, years) {
    const custom = customLists(settings);
    const out = {};
    const put = (key, v) => {
      const f = F.BY_KEY.get(key);
      if (!f || f.source || v === undefined || v === null || v === '') return;
      try {
        const clean = F.cleanValue(f, v, custom);
        if (clean !== null) out[key] = clean;
      } catch {
        return;
      }
    };
    put('admission.year', years.ce);
    put('admission.date', years.day);
    put('admission.method', METHOD_OF_KIND[round.kind] || 'other');
    if (!out['admission.method']) put('admission.method', 'other');
    if (programme) {
      put('curriculumId', programme.curriculumId);
      put('majorId', programme.majorId);
      put('level', programme.level);
      put('programType', programme.programType);
    }
    const first = (F.listOf('studentStatus', custom) || [])[0];
    if (first) put('status', first.key);
    for (const key of COPIED) put(key, details[key]);
    for (const [key, v] of Object.entries(details)) {
      const f = F.BY_KEY.get(key);
      if (f && ADDRESS_GROUPS.has(f.group) && key !== 'registered.houseCode') put(key, v);
    }
    return out;
  }
  svc.seedValues = seedValues;
  svc.COPIED = COPIED;

  const permanent = (code) => {
    const err = new HttpError(409, code);
    err.permanent = true;
    return err;
  };

  async function findOwnAccount(claim, email) {
    const u = claim.userId ? await db.findUserById(claim.userId) : await db.findUserByLogin(claim.studentId);
    if (!u) return null;
    if (String(u.studentId).toLowerCase() !== String(claim.studentId).toLowerCase() || u.role !== 'student' || String(u.email).toLowerCase() !== email) throw permanent('student_id_taken');
    return u;
  }

  svc.enrolOne = (applicationId, actor, caseId) => svc.serial(`app|${applicationId}`, async () => {
    const adb = svc.adb();
    let app = await adb.getApplication(applicationId);
    if (!app) throw permanent('application_missing');
    if (app.status === 'enrolled') return { state: 'already' };
    if (app.status !== 'confirmed') throw permanent('not_confirmed');
    const round = await adb.getRound(app.roundId);
    const applicant = await adb.getApplicant(app.applicantId);
    if (!round || !applicant) throw permanent('application_missing');
    const details = svc.detailsOf(applicant);
    const email = svc.emailOf(applicant);
    const name = (() => {
      const n = nameOf(details);
      return String(n.th || n.en || '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 120);
    })();
    if (!EMAIL.test(email) || email.length > 254) throw permanent('email_invalid');
    if (!name) throw permanent('name_missing');
    const placed = (await adb.admissionsPlacements([app.id])).get(app.id);
    const programmeId = (placed && placed.programmeId) || app.programmeIds[0] || null;
    const programme = programmeId ? (await adb.listProgrammes(round.id)).find((p) => p.id === programmeId) || null : null;
    const curriculum = programme && programme.curriculumId ? await db.getCurriculum(programme.curriculumId) : null;
    const tree = access.tree();
    const unitId = curriculum && curriculum.unitId && tree.byId.has(curriculum.unitId) ? curriculum.unitId : round.unitId && tree.byId.has(round.unitId) ? round.unitId : tree.rootId;
    const years = yearsOf(round);
    let claim = await db.getAdmissionEnrolment(app.id);
    if (!claim) {
      const other = await db.findUserByLogin(email);
      if (other) throw permanent('email_taken');
      const parts = parseFormat(svc.settings().studentIdFormat) || parseFormat(DEFAULT_FORMAT);
      const fmt = renderFormat(parts, { year: years.shown, faculty: facultyNumber(unitId).digits });
      claim = await db.claimAdmissionEnrolment({ applicationId: app.id, ...fmt, by: actor.id, at: new Date(svc.clock()).toISOString() });
    }
    if (!STUDENT_ID.test(claim.studentId)) throw permanent('student_id_invalid');
    await svc.hook('claim', app.id);
    let user = await findOwnAccount(claim, email);
    if (!user) {
      const fac = facultyNumber(unitId).unit;
      const rules = createAccountRules({ db, auth: ctx.auth || {}, settings, access: actingAccess(actor), mail: ctx.mail || null });
      try {
        user = (await rules.create({ studentId: claim.studentId, email, name, faculty: fac ? unitName(fac, 'th') : '', role: 'student', staffFaculties: null, teaching: null }, actor, { invite: true })).created;
      } catch (err) {
        if (err instanceof HttpError && (err.code === 'email_taken' || err.code === 'student_id_taken')) {
          user = await findOwnAccount(claim, email);
          if (!user) throw permanent(err.code);
        } else throw err;
      }
    }
    await svc.hook('account', app.id);
    const roles = [{ roleId: 'student', scopeUnitId: unitId }];
    const sameRoles = Array.isArray(user.roles) && user.roles.length === 1 && user.roles[0].roleId === 'student' && user.roles[0].scopeUnitId === unitId;
    if (user.orgUnitId !== unitId || !sameRoles || user.mustChangePassword !== true) {
      user = (await db.updateUser(user.id, { orgUnitId: unitId, roles, mustChangePassword: true })) || user;
      await access.reload(db);
    }
    const store = createStore({ db, log });
    const seeded = seedValues(details, round, programme, years);
    await store.writeRecord(user, (v) => ({ ...v, ...seeded }), undefined);
    await store.addHistory(user.id, actor.id, 'admitted', Object.keys(seeded), null);
    await svc.hook('record', app.id);
    const finished = await db.finishAdmissionEnrolment(app.id, { userId: user.id, at: new Date(svc.clock()).toISOString() });
    if (!finished) throw new Error('admissions: the enrolment row is missing');
    await svc.hook('enrolment', app.id);
    let invited = Boolean(user.invitedAt);
    if (!invited && !user.passwordHash) {
      const rules = createAccountRules({ db, auth: ctx.auth || {}, settings, access, mail: ctx.mail || null });
      if (rules.invites.ready()) {
        try {
          await rules.invites.send(user, actor);
          invited = true;
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
        }
      }
    }
    await svc.hook('invite', app.id);
    for (let tries = 0; tries < 4; tries += 1) {
      try {
        await adb.saveApplication({ id: app.id, status: 'enrolled' }, { expectedVersion: app.version });
        break;
      } catch (err) {
        if (!svc.conflict(err) || tries === 3) throw err;
        app = await adb.getApplication(app.id);
        if (!app || app.status === 'enrolled') break;
      }
    }
    svc.audit({ action: 'admissions_enrolled', name: `${round.code} ${claim.studentId}` }, actor);
    await svc.admAudit({ action: 'enrol.done', roundId: round.id, applicationId: app.id, by: actor.id, detail: { caseId: caseId || '', invited } }).catch(() => {});
    return { state: 'enrolled', studentId: claim.studentId, userId: user.id, invited };
  });

  async function actorOf(c) {
    const h = [...(c.history || [])].reverse().find((e) => e && e.action === 'approve' && e.by);
    for (const id of [h && h.by, c.createdBy]) {
      const u = id ? await db.findUserById(id) : null;
      if (u) return u;
    }
    throw new Error('admissions: nobody to enrol as');
  }

  svc.onDecided = async (c) => {
    if (c.status !== 'approved') return;
    const actor = await actorOf(c);
    const batch = svc.batchOf(c);
    if (!batch) throw svc.fail(409, 'enrol_unavailable');
    const ids = batch.applicationIds;
    const out = { enrolled: 0, already: 0, refused: {} };
    let transient = null;
    for (const id of ids) {
      try {
        const r = await svc.enrolOne(id, actor, c.id);
        out[r.state === 'already' ? 'already' : 'enrolled'] += 1;
      } catch (err) {
        if (err && err.permanent) out.refused[err.code] = (out.refused[err.code] || 0) + 1;
        else transient = transient || err;
      }
    }
    const refused = Object.values(out.refused).reduce((s, n) => s + n, 0);
    if (refused) svc.audit({ action: 'admissions_enrol_refused', name: `${c.reference || c.id} ${Object.entries(out.refused).map(([k, n]) => `${k}=${n}`).join(' ')}` });
    if (transient) throw transient;
    return out;
  };

  return svc;
}

const byCtx = new WeakMap();

function forCtx(ctx) {
  if (!byCtx.has(ctx)) byCtx.set(ctx, createEnrol(ctx));
  return byCtx.get(ctx);
}

function askedOn(c, lang) {
  const day = (c.payload || {}).askedOn;
  return languages.formatDate(day || c.createdAt, { lang, timeZone: day ? 'UTC' : AR.settingsOf().timezone });
}

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).admissionsEnrol;
  registry.registerType(TYPE, {
    feature: FEATURE,
    name: { en: 'Enrolment of admitted applicants', th: 'การขึ้นทะเบียนผู้ผ่านการคัดเลือก' },
    defaultSteps: STEPS,
    describe: (c, lang) => [
      { label: { en: 'Round', th: 'รอบรับสมัคร' }, value: String((c.payload || {}).code || '') },
      { label: { en: 'Applicants to enrol', th: 'จำนวนผู้สมัครที่จะขึ้นทะเบียน' }, value: String(Number.isInteger((c.payload || {}).count) ? c.payload.count : 0) },
      { label: { en: 'Asked on', th: 'ขอเมื่อ' }, value: askedOn(c, lang) },
    ],
    href: () => '/admissions-office#enrol',
    actions: ['approve', 'reject'],
    forceProof: true,
    requiredSteps: ['enrol'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending',
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createEnrolFlow = ({ ctx }) => forCtx(ctx);

module.exports = { createEnrol, forCtx, registerTypes, createEnrolFlow, parseFormat, renderFormat, readSettings, TYPE, RIGHT, FEATURE, STEPS, BATCH_MAX, ADM_METHODS, MAIN_METHODS, DEFAULT_FORMAT, SETTINGS_DEFAULTS };
