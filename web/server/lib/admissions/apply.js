'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { checkUpload } = require('../file-checks/pool');
const { turnFor } = require('../upload-quota');
const workflow = require('../workflow');
const AR = require('../academics/rules');
const { formatDate } = require('../languages');
const gate = require('./index');
const applicants = require('./applicants');
const { IDS } = require('../../db/admissions/rows');

const CASE_TYPE = 'admissions.application';
const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const ROUND_CODE = /^[A-Za-z0-9_-]{1,40}$/;
const DOC_KEY = /^[A-Za-z0-9_.-]{1,40}$/;
const MAX_UNUSED = 10;
const UNUSED_HOURS = 24;
const CLEANUP_BATCH = 200;
const CLEANUP_ROUNDS = 10;
const DECIDED = ['passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled'];
const WITHDRAWABLE = ['draft', 'sent', 'reviewing'];
const LOCKING = ['sent', 'reviewing', 'passed', 'waitlist', 'confirmed'];
const DEFAULTS = { maxChoices: 1, codeMinutes: 10, confirmDays: 7, retentionDays: 365, publicListing: true };
const RANGES = { maxChoices: [1, 5], codeMinutes: [5, 10], confirmDays: [1, 30], retentionDays: [90, 1825] };

let caseOpener = null;
let caseCloser = null;
const useCaseOpener = (fn) => {
  caseOpener = typeof fn === 'function' ? fn : null;
};
const useCaseCloser = (fn) => {
  caseCloser = typeof fn === 'function' ? fn : null;
};

function settingsOf(ctx) {
  const all = ctx.settings && typeof ctx.settings.get === 'function' ? ctx.settings.get() || {} : {};
  const raw = all.admissions && typeof all.admissions === 'object' ? all.admissions : {};
  const out = { ...DEFAULTS };
  for (const [k, [lo, hi]] of Object.entries(RANGES)) {
    const n = Number(raw[k]);
    if (Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  if (typeof raw.publicListing === 'boolean') out.publicListing = raw.publicListing;
  return out;
}

const fail = (status, code, extra = null) => {
  const err = new HttpError(status, code);
  if (extra) Object.assign(err, extra);
  return err;
};
const conflict = (err) => Boolean(err && err.code === 'SCX_CONFLICT');
const pageOf = (query) => {
  const get = (k) => (query && typeof query.get === 'function' ? query.get(k) : query ? query[k] : undefined);
  const limit = Math.max(1, Math.min(200, Math.floor(Number(get('limit')) || 50)));
  const offset = Math.max(0, Math.min(1e7, Math.floor(Number(get('offset')) || 0)));
  return { limit, offset };
};
const versionOf = (body) => {
  const v = Number(body && body.version);
  return Number.isSafeInteger(v) && v > 0 ? v : 0;
};
const isOpen = (round, now = Date.now()) => Boolean(round) && round.status === 'open' && Boolean(round.opensAt) && Boolean(round.closesAt)
  && Date.parse(round.opensAt) <= now && Date.parse(round.closesAt) > now;

function dbOf(ctx) {
  const db = gate.forCtx(ctx).db();
  if (!db) throw fail(404, 'not_found');
  return db;
}

async function audit(ctx, action, { roundId = null, applicationId = null, by = null, detail = {} } = {}) {
  try {
    await dbOf(ctx).addAdmissionsAudit({ action, roundId, applicationId, by, detail });
  } catch (err) {
    console.warn(`[admissions] could not write the audit line ${action}: ${err.message}`);
  }
}

const curricula = new WeakMap();
async function curriculumOf(ctx, id) {
  if (!id || !ctx.db || typeof ctx.db.getCurriculum !== 'function') return null;
  if (!curricula.has(ctx)) curricula.set(ctx, new Map());
  const cache = curricula.get(ctx);
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.value;
  const c = await ctx.db.getCurriculum(id).catch(() => null);
  const value = c ? { name: c.name || null, degree: c.degree || null, code: c.code || null } : null;
  cache.set(id, { value, until: Date.now() + 60e3 });
  if (cache.size > 2000) cache.clear();
  return value;
}

async function programmesView(ctx, roundId) {
  const list = await dbOf(ctx).listProgrammes(roundId);
  return Promise.all(list.map(async (p) => {
    const c = await curriculumOf(ctx, p.curriculumId);
    return { id: p.id, curriculumId: p.curriculumId, majorId: p.majorId, level: p.level, programType: p.programType, seats: p.seats, minQualification: p.minQualification,
      name: c ? c.name : null, degree: c ? c.degree : null, code: c ? c.code : null };
  }));
}

const documentsView = (docs) => docs.map((d) => ({ key: d.key, name: d.name, required: d.required === true }));

function roundBrief(r) {
  return { code: r.code, name: r.name, kind: r.kind, opensAt: r.opensAt, closesAt: r.closesAt, announceAt: r.announceAt, confirmBy: r.confirmBy };
}

async function roundView(ctx, r) {
  const [programmes, docs] = await Promise.all([programmesView(ctx, r.id), dbOf(ctx).listRoundDocuments(r.id)]);
  const notice = r.privacyNotice && typeof r.privacyNotice === 'object' ? { en: String(r.privacyNotice.en || ''), th: String(r.privacyNotice.th || '') } : null;
  return { ...roundBrief(r), open: isOpen(r), programmes, documents: documentsView(docs), privacyNotice: notice, maxChoices: settingsOf(ctx).maxChoices };
}

async function listRounds(ctx, query) {
  if (!settingsOf(ctx).publicListing) throw fail(404, 'not_found');
  const db = dbOf(ctx);
  const { limit, offset } = pageOf(query);
  const now = new Date().toISOString();
  const filter = { status: 'open', openAt: now };
  const [list, total] = await Promise.all([db.listRounds({ ...filter, limit, offset }), db.countRounds(filter)]);
  return { items: list.map(roundBrief), total, limit, offset };
}

async function openRound(ctx, code) {
  if (!ROUND_CODE.test(String(code || ''))) throw fail(404, 'not_found');
  const r = await dbOf(ctx).getRoundByCode(code);
  if (!r || !isOpen(r)) throw fail(404, 'not_found');
  return r;
}

async function getRound(ctx, code) {
  return { round: await roundView(ctx, await openRound(ctx, code)) };
}

async function ownApplication(ctx, applicant, id) {
  if (!IDS.application.test(String(id || ''))) throw fail(404, 'not_found');
  const a = await dbOf(ctx).getApplication(id);
  if (!a || a.applicantId !== applicant.id) throw fail(404, 'not_found');
  return a;
}

function appBrief(a) {
  return { id: a.id, number: a.number, status: a.status, sentAt: a.sentAt, programmeIds: [...a.programmeIds], version: a.version, createdAt: a.createdAt, updatedAt: a.updatedAt };
}

function filesView(files) {
  return files.filter((f) => f.used !== false).map((f) => ({ id: f.id, docKey: f.docKey, size: f.size, at: f.at }));
}

async function usedFiles(ctx, a, docs) {
  const keys = new Set(docs.map((d) => d.key));
  const newest = new Map();
  for (const f of await dbOf(ctx).listApplicationFiles(a.id)) if (keys.has(f.docKey)) newest.set(f.docKey, f);
  return [...newest.values()];
}

async function resultOf(ctx, a) {
  if (!a || !a.number) return null;
  const review = require('./review').forCtx(ctx);
  if (!review.on()) return null;
  const r = await review.resultOf(a);
  return r && r.published ? r : null;
}

async function applicationView(ctx, applicant, a) {
  const db = dbOf(ctx);
  const round = await db.getRound(a.roundId);
  const docs = await db.listRoundDocuments(a.roundId);
  return {
    application: appBrief(a),
    round: round ? await roundView(ctx, round) : null,
    details: applicants.detailsOf(ctx, applicant),
    files: filesView(await usedFiles(ctx, a, docs)),
    result: await resultOf(ctx, a),
    form: { fields: applicants.fieldsView(), lists: applicants.listsView(), maxChoices: settingsOf(ctx).maxChoices },
    detailsLocked: await detailsLocked(ctx, applicant),
  };
}

async function detailsLocked(ctx, applicant) {
  return (await dbOf(ctx).countApplications({ applicantId: applicant.id, status: LOCKING })) > 0;
}

async function me(ctx, applicant, query) {
  const db = dbOf(ctx);
  const { limit, offset } = pageOf(query);
  const [list, total] = await Promise.all([db.listApplications({ applicantId: applicant.id, limit, offset }), db.countApplications({ applicantId: applicant.id })]);
  const ids = [...new Set(list.map((a) => a.roundId))];
  const rounds = new Map(ids.length ? (await db.listRounds({ ids, limit: ids.length })).map((r) => [r.id, r]) : []);
  return {
    applicant: { email: applicants.emailOf(ctx, applicant), lang: applicant.lang },
    items: await Promise.all(list.map(async (a) => {
      const r = rounds.get(a.roundId) || null;
      return { ...appBrief(a), round: r ? { ...roundBrief(r), open: isOpen(r) } : null, result: await resultOf(ctx, a) };
    })),
    total, limit, offset,
  };
}

const idemHashOf = (applicantId, roundId) => crypto.createHash('sha256').update(JSON.stringify({ applicantId, roundId })).digest('hex');

async function create(ctx, applicant, body) {
  const src = body && typeof body === 'object' ? body : {};
  const idemKey = typeof src.idemKey === 'string' ? src.idemKey : '';
  if (!IDEM.test(idemKey)) throw fail(400, 'bad_idem_key');
  const round = await openRound(ctx, typeof src.round === 'string' ? src.round : '');
  const db = dbOf(ctx);
  let a;
  try {
    a = await db.saveApplication({ roundId: round.id, applicantId: applicant.id, status: 'draft', programmeIds: [], idemKey, idemHash: idemHashOf(applicant.id, round.id) });
  } catch (err) {
    if (conflict(err) && err.field === 'idempotency_mismatch') throw fail(409, 'idempotency_mismatch');
    if (conflict(err) && err.field === 'applied') {
      const mine = (await db.listApplications({ applicantId: applicant.id, roundId: round.id, limit: 1 }))[0];
      throw fail(409, 'already_applied', mine ? { detail: { id: mine.id } } : null);
    }
    throw err;
  }
  if (a.applicantId !== applicant.id) throw fail(409, 'idempotency_mismatch');
  if (a.version === 1 && a.status === 'draft') await audit(ctx, 'apply.draft_created', { roundId: round.id, applicationId: a.id, by: applicant.id });
  return { application: appBrief(a) };
}

async function getOwn(ctx, applicant, id) {
  return applicationView(ctx, applicant, await ownApplication(ctx, applicant, id));
}

function cleanChoices(given, programmes, maxChoices) {
  if (!Array.isArray(given)) throw fail(400, 'bad_choices');
  const ids = given.map((x) => String(x));
  const known = new Set(programmes.map((p) => p.id));
  if (ids.length > maxChoices) throw fail(400, 'too_many_choices');
  if (new Set(ids).size !== ids.length || ids.some((x) => !known.has(x))) throw fail(400, 'bad_choices');
  return ids;
}

async function saveDetails(ctx, applicant, input) {
  const db = dbOf(ctx);
  const x = gate.forCtx(ctx);
  let cur = applicant;
  for (let i = 0; i < 3; i += 1) {
    const next = applicants.cleanDetails(input, applicants.detailsOf(ctx, cur));
    try {
      return await db.saveApplicant({ id: cur.id, sealed: x.sealJson(next) }, { expectedVersion: cur.version });
    } catch (err) {
      if (!conflict(err)) throw err;
      cur = await db.getApplicant(applicant.id);
      if (!cur) throw fail(404, 'not_found');
    }
  }
  throw fail(409, 'application_changed');
}

async function update(ctx, applicant, id, body) {
  const src = body && typeof body === 'object' ? body : {};
  const a = await ownApplication(ctx, applicant, id);
  if (a.status !== 'draft' || versionOf(src) !== a.version) throw fail(409, 'application_changed');
  const db = dbOf(ctx);
  const round = await db.getRound(a.roundId);
  if (!isOpen(round)) throw fail(409, 'round_closed');
  let programmeIds;
  if (src.programmeIds !== undefined) programmeIds = cleanChoices(src.programmeIds, await db.listProgrammes(round.id), settingsOf(ctx).maxChoices);
  if (src.details !== undefined) {
    applicants.cleanDetails(src.details, applicants.detailsOf(ctx, applicant));
    if (await detailsLocked(ctx, applicant)) throw fail(409, 'details_locked');
  }
  let saved = a;
  if (programmeIds !== undefined) {
    try {
      saved = await db.saveApplication({ id: a.id, programmeIds }, { expectedVersion: a.version });
    } catch (err) {
      if (conflict(err)) throw fail(409, 'application_changed');
      throw err;
    }
  }
  let person = applicant;
  if (src.details !== undefined) person = await saveDetails(ctx, applicant, src.details);
  return applicationView(ctx, person, saved);
}

async function upload(ctx, applicant, id, buffer, docKey) {
  const a = await ownApplication(ctx, applicant, id);
  if (a.status !== 'draft') throw fail(409, 'application_changed');
  const db = dbOf(ctx);
  const round = await db.getRound(a.roundId);
  if (!isOpen(round)) throw fail(409, 'round_closed');
  const docs = await db.listRoundDocuments(a.roundId);
  const key = String(docKey || '');
  if (!DOC_KEY.test(key) || !docs.some((d) => d.key === key)) throw fail(400, 'bad_document');
  await checkUpload(buffer, 'student');
  if ((await ownApplication(ctx, applicant, id)).status !== 'draft') throw fail(409, 'application_changed');
  if (!isOpen(round)) throw fail(409, 'round_closed');
  const x = gate.forCtx(ctx);
  let mine = [];
  const usageOf = async () => {
    mine = await db.listApplicantFiles(applicant.id);
    return { files: mine.length, bytes: mine.reduce((sum, f) => sum + (Number(f.size) || 0), 0) };
  };
  const row = await turnFor(ctx.uploads, applicant, buffer, { usageOf })(async () => {
    if (!mine.length) await usageOf();
    if (mine.filter((f) => !f.used).length >= MAX_UNUSED) throw fail(409, 'too_many_files');
    const stored = await x.writeFile(applicant.id, buffer);
    try {
      return await db.addApplicationFile({ id: stored.id, applicationId: a.id, docKey: key, size: stored.size, sha256: stored.sha256 });
    } catch (err) {
      await x.removeFile(applicant.id, stored.id).catch(() => false);
      throw err;
    }
  });
  for (const old of mine.filter((f) => f.applicationId === a.id && f.docKey === key && f.used)) {
    const gone = await db.deleteApplicationFile(old.id).catch(() => null);
    if (gone) await x.removeFile(applicant.id, old.id).catch(() => false);
  }
  await audit(ctx, 'apply.file_added', { roundId: a.roundId, applicationId: a.id, by: applicant.id, detail: { docKey: key, size: row.size } });
  return { file: { id: row.id, docKey: row.docKey, size: row.size, at: row.at } };
}

async function openCase(ctx, a, round) {
  if (!workflow.types.has(CASE_TYPE) || !caseOpener) return null;
  try {
    const caseId = await caseOpener(ctx, { application: a, round });
    if (typeof caseId !== 'string' || !caseId) return null;
    for (let i = 0; i < 3; i += 1) {
      const cur = await dbOf(ctx).getApplication(a.id);
      if (!cur || cur.caseId) return cur;
      try {
        return await dbOf(ctx).saveApplication({ id: cur.id, caseId }, { expectedVersion: cur.version });
      } catch (err) {
        if (!conflict(err)) throw err;
      }
    }
  } catch (err) {
    console.warn(`[admissions] the approval case for ${a.number} was not opened: ${err.message}`);
    await audit(ctx, 'apply.case_not_opened', { roundId: a.roundId, applicationId: a.id, detail: { number: a.number } });
  }
  return null;
}

function mailApplicant(ctx, applicant, subject, letter) {
  const email = applicants.emailOf(ctx, applicant);
  if (!email || !ctx.mail || typeof ctx.mail.letter !== 'function') return false;
  if (ctx.siteMode === 'demo') {
    const domain = require('../site-mode').demoEmailDomain();
    if (!domain || !email.endsWith(`@${domain}`)) return false;
  }
  ctx.mail.letter({ email, name: '', lang: applicant.lang }, subject, letter, { id: `apply:${applicant.id}` });
  return true;
}

function mailReceived(ctx, applicant, a) {
  mailApplicant(ctx, applicant, { th: `ได้รับใบสมัคร ${a.number}`, en: `Application ${a.number} received` }, {
    heading: { th: 'ได้รับใบสมัครแล้ว', en: 'We have received your application' },
    body: {
      th: ['มหาวิทยาลัยได้รับใบสมัครของท่านแล้ว ติดตามสถานะได้ที่หน้าการสมัครของท่าน'],
      en: ['The university has received your application. You can follow it on your applications page.'],
    },
    rows: [{ th: 'เลขที่ใบสมัคร', en: 'Application number', value: a.number }],
    path: '/apply/me',
    button: { th: 'ดูใบสมัคร', en: 'See my applications' },
  });
}

async function mailResults(ctx, { roundId } = {}) {
  const db = gate.forCtx(ctx).db();
  if (!db || !roundId || typeof db.listResults !== 'function' || !ctx.mail || typeof ctx.mail.letter !== 'function') return 0;
  const filter = { roundId, published: true };
  const total = await db.countResults(filter);
  let sent = 0;
  for (let offset = 0; offset < total; offset += CLEANUP_BATCH) {
    const rows = await db.listResults({ ...filter, limit: CLEANUP_BATCH, offset });
    if (!rows.length) break;
    const apps = await db.listApplications({ ids: rows.map((r) => r.applicationId), limit: rows.length });
    for (const a of apps) {
      if (!a.number || ['draft', 'withdrawn'].includes(a.status)) continue;
      const applicant = await db.getApplicant(a.applicantId);
      if (!applicant) continue;
      const done = mailApplicant(ctx, applicant, { th: `ประกาศผลใบสมัคร ${a.number} แล้ว`, en: `Results for application ${a.number} are out` }, {
        heading: { th: 'ประกาศผลการคัดเลือกแล้ว', en: 'The admission results are out' },
        body: {
          th: ['มหาวิทยาลัยประกาศผลการคัดเลือกของรอบที่ท่านสมัครแล้ว ดูผลของท่านได้ที่หน้าผลการสมัคร'],
          en: ['The university has published the results of the round you applied to. You can see your result on your result page.'],
        },
        rows: [{ th: 'เลขที่ใบสมัคร', en: 'Application number', value: a.number }],
        path: `/apply/result/${a.id}`,
        button: { th: 'ดูผลการสมัคร', en: 'See my result' },
      });
      if (done) sent += 1;
    }
  }
  if (sent) await audit(ctx, 'apply.results_mailed', { roundId, detail: { count: sent } });
  return sent;
}

async function mailPromoted(ctx, { applicationIds = [], confirmBy = null } = {}) {
  const db = gate.forCtx(ctx).db();
  if (!db || !confirmBy || !ctx.mail || typeof ctx.mail.letter !== 'function') return 0;
  const timeZone = AR.settingsOf(ctx.settings).timezone;
  const by = { th: formatDate(confirmBy, { lang: 'th', withTime: true, timeZone }), en: formatDate(confirmBy, { lang: 'en', withTime: true, timeZone }) };
  let sent = 0;
  for (const id of applicationIds) {
    const a = await db.getApplication(id);
    if (!a || !a.number || a.status !== 'passed') continue;
    const applicant = await db.getApplicant(a.applicantId);
    if (!applicant) continue;
    const done = mailApplicant(ctx, applicant, { th: `ใบสมัคร ${a.number} ได้สิทธิ์จากรายชื่อสำรอง`, en: `Application ${a.number} has a seat from the waiting list` }, {
      heading: { th: 'ท่านได้รับการเลื่อนจากรายชื่อสำรอง', en: 'You have been moved up from the waiting list' },
      body: {
        th: ['มีที่ว่างในหลักสูตรที่ท่านสมัคร กรุณายืนยันสิทธิ์ภายในกำหนด หากไม่ยืนยันภายในกำหนดจะถือว่าสละสิทธิ์'],
        en: ['A seat in the programme you applied to is now free for you. Please confirm it in time; a seat not confirmed by then is given to the next person.'],
      },
      rows: [{ th: 'เลขที่ใบสมัคร', en: 'Application number', value: a.number }, { th: 'ยืนยันสิทธิ์ภายใน', en: 'Confirm by', value: by }],
      path: `/apply/result/${a.id}`,
      button: { th: 'ยืนยันสิทธิ์', en: 'Confirm your seat' },
    });
    if (done) sent += 1;
  }
  return sent;
}

async function send(ctx, applicant, id, body) {
  const src = body && typeof body === 'object' ? body : {};
  const a = await ownApplication(ctx, applicant, id);
  if (a.status === 'sent' && a.number) return { application: appBrief(a) };
  if (a.status !== 'draft' || versionOf(src) !== a.version) throw fail(409, 'application_changed');
  const db = dbOf(ctx);
  const round = await db.getRound(a.roundId);
  if (!isOpen(round)) throw fail(409, 'round_closed');
  if (src.consent !== true) throw fail(400, 'consent_needed');
  const missing = applicants.missingDetails(applicants.detailsOf(ctx, (await db.getApplicant(applicant.id)) || applicant));
  if (missing.length) throw fail(400, 'details_missing', { fields: Object.fromEntries(missing.map((k) => [k, 'required'])) });
  const programmes = await db.listProgrammes(round.id);
  const known = new Set(programmes.map((p) => p.id));
  if (!a.programmeIds.length || a.programmeIds.some((p) => !known.has(p)) || a.programmeIds.length > settingsOf(ctx).maxChoices) throw fail(400, 'choices_missing');
  const docs = await db.listRoundDocuments(round.id);
  const have = new Set((await usedFiles(ctx, a, docs)).map((f) => f.docKey));
  const lacking = docs.filter((d) => d.required && !have.has(d.key)).map((d) => d.key);
  if (lacking.length) throw fail(409, 'documents_missing', { detail: { documents: lacking } });
  let saved;
  try {
    saved = await db.saveApplication({ id: a.id, status: 'sent', sentAt: new Date().toISOString() }, { expectedVersion: a.version, assignNumber: true });
  } catch (err) {
    if (conflict(err)) throw fail(409, 'application_changed');
    throw err;
  }
  await audit(ctx, 'apply.sent', { roundId: round.id, applicationId: saved.id, by: applicant.id, detail: { number: saved.number, choices: saved.programmeIds.length, documents: have.size, consent: true } });
  const withCase = await openCase(ctx, saved, round);
  mailReceived(ctx, applicant, saved);
  return { application: appBrief(withCase || saved) };
}

async function withdraw(ctx, applicant, id, body) {
  const src = body && typeof body === 'object' ? body : {};
  const a = await ownApplication(ctx, applicant, id);
  if (a.status === 'withdrawn') return { application: appBrief(a) };
  if (!WITHDRAWABLE.includes(a.status) || versionOf(src) !== a.version) throw fail(409, 'application_changed');
  let saved;
  try {
    saved = await dbOf(ctx).saveApplication({ id: a.id, status: 'withdrawn' }, { expectedVersion: a.version });
  } catch (err) {
    if (conflict(err)) throw fail(409, 'application_changed');
    throw err;
  }
  if (a.caseId && caseCloser) {
    try {
      await caseCloser(ctx, { application: saved });
    } catch (err) {
      console.warn(`[admissions] the approval case of ${a.number || a.id} was not closed: ${err.message}`);
    }
  }
  await audit(ctx, 'apply.withdrawn', { roundId: a.roundId, applicationId: a.id, by: applicant.id, detail: { from: a.status } });
  return { application: appBrief(saved) };
}

async function cleanup(ctx, now = Date.now()) {
  const x = gate.forCtx(ctx);
  const db = x.db();
  if (!db) return { skipped: 'off' };
  const before = new Date(now - UNUSED_HOURS * 3600e3).toISOString();
  let files = 0;
  for (let i = 0; i < CLEANUP_ROUNDS; i += 1) {
    const batch = await db.listUnusedApplicationFiles({ before, limit: CLEANUP_BATCH });
    if (!batch.length) break;
    for (const f of batch) {
      const gone = await db.deleteApplicationFile(f.id);
      if (gone) {
        await x.removeFile(f.applicantId, f.id).catch(() => false);
        files += 1;
      }
    }
    if (batch.length < CLEANUP_BATCH) break;
  }
  const access = await db.purgeApplyAccess({ now: new Date(now).toISOString(), idleBefore: new Date(now - applicants.IDLE_MS).toISOString() });
  const idle = await db.purgeIdleApplicants({ before, limit: 1000 });
  if (files || idle) await audit(ctx, 'apply.cleanup', { detail: { files, applicants: idle } });
  return { files, sessions: access.sessions, codes: access.codes, applicants: idle };
}

module.exports = {
  CASE_TYPE, DEFAULTS, MAX_UNUSED, UNUSED_HOURS, DECIDED, WITHDRAWABLE,
  settingsOf, useCaseOpener, useCaseCloser, mailResults, mailPromoted, isOpen, listRounds, getRound, me, create, getOwn, update, upload, send, withdraw, cleanup, pageOf,
};

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('admissions.cleanup')) return;
  ctx.jobs.every('admissions.cleanup', { minutes: 1440, feature: 'admissions' }, () => (gate.forCtx(ctx).on() ? cleanup(ctx) : { skipped: 'off' }));
}

module.exports.registerJobs = registerJobs;
