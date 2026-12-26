'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const languages = require('../lib/languages');
const approvals = require('../lib/approvals');
const AR = require('../lib/academics/rules');

require('../lib/exams/imports');

const opt = { feature: 'examTimetable' };
const WRITES_PER_MINUTE = 60;
const READS_PER_MINUTE = 120;
const PDFS_PER_HOUR = 10;
const PAGE = { size: 'A4', orientation: 'landscape', margins: { top: 14, right: 14, bottom: 14, left: 14 } };

function register(route, ctx) {
  const { db, settings, auth, access } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const writes = createRateLimiter({ max: WRITES_PER_MINUTE, windowMinutes: 1 });
  const reads = createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 });
  const pdfs = createRateLimiter({ max: PDFS_PER_HOUR, windowMinutes: 60 });
  const take = (limiter, user, code) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const exams = () => {
    const x = approvals.attach(ctx).exams;
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  ctx.examNotices = async (user, since) => {
    try {
      return ctx.features.on('examTimetable') ? await approvals.attach(ctx).exams.noticesFor(user, since) : [];
    } catch {
      return [];
    }
  };
  if (ctx.jobs && !ctx.jobs.has('exams.remind')) {
    ctx.jobs.every('exams.remind', { minutes: 1440, feature: 'examTimetable' }, () => {
      const x = approvals.attach(ctx).exams;
      return x.on() ? x.remindDue() : { skipped: 'off' };
    });
  }

  route('GET', '/api/exams/me', async ({ user, query }) => {
    const x = exams();
    take(reads, user, 'too_many_requests');
    return x.me(user, query);
  }, opt);

  route('GET', '/api/exams/me/timetable.pdf', async ({ res, user, query }) => {
    const x = exams();
    if (!x.isStudent(user)) throw new HttpError(403, 'forbidden');
    if (!ctx.features.on('docgen') || !ctx.docgen || typeof ctx.docgen.render !== 'function') throw new HttpError(404, 'not_found');
    take(pdfs, user, 'too_many_requests');
    const lang = languages.known(query.get('lang')) && query.get('lang') === 'th' ? 'th' : 'en';
    const { view, rows } = await x.pdfRows(user, x.termOf(query), lang);
    if (!rows.length) throw new HttpError(409, 'no_exams');
    const th = lang === 'th';
    const at = new Date().toISOString();
    const blocks = [
      { type: 'heading', text: th ? `ตารางสอบ ${view.termId}` : `Exam timetable ${view.termId}`, level: 1, align: 'center' },
      { type: 'fields', rows: [{ label: th ? 'ชื่อ' : 'Name', value: user.name || '' }, { label: th ? 'รหัสนักศึกษา' : 'Student ID', value: user.studentId || '' }, { label: th ? 'พิมพ์เมื่อ' : 'Printed at', value: languages.printedTime(at, lang, AR.settingsOf(settings).timezone) }] },
      {
        type: 'table',
        columns: [{ label: th ? 'รหัสวิชา' : 'Code', width: 1.3, align: 'left' }, { label: th ? 'ชื่อรายวิชา' : 'Course', width: 4, align: 'left' }, { label: th ? 'กลุ่ม' : 'Section', width: 0.9, align: 'center' },
          { label: th ? 'สอบกลางภาค' : 'Midterm', width: 3, align: 'left' }, { label: th ? 'สอบปลายภาค' : 'Final', width: 3, align: 'left' }],
        rows,
      },
      { type: 'paragraph', text: th ? 'ตารางสอบอาจเปลี่ยนแปลง กรุณาตรวจสอบอีกครั้งก่อนวันสอบ 1 วัน' : 'The exam timetable may change. Check it again one day before each exam.', align: 'left' },
    ];
    const { pdf } = await ctx.docgen.render({ page: PAGE, blocks, title: { en: 'Exam timetable', th: 'ตารางสอบ' }, lang, issuedAt: at, code: '', verifyUrl: '', fingerprint: `exams-${user.id}-${at}` });
    res.writeHead(200, downloadHeaders({ mime: 'application/pdf', size: pdf.length, name: `exam-timetable-${view.termId}.pdf`, inline: query.get('inline') === '1' }));
    res.end(pdf);
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/exams/office', async ({ user, query }) => {
    const x = exams();
    take(reads, user, 'too_many_requests');
    return x.office(user, query);
  }, opt);

  route('GET', '/api/exams/sections', async ({ user, query }) => {
    const x = exams();
    take(reads, user, 'too_many_requests');
    return x.sectionChoices(user, query);
  }, opt);

  route('POST', '/api/exams/slots', async ({ res, user, body }) => {
    const x = exams();
    take(writes, user, 'too_many_changes');
    const out = await x.createSlot(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/exams/slots/:id', async ({ user, params, body }) => {
    const x = exams();
    take(writes, user, 'too_many_changes');
    return x.updateSlot(user, params.id, body);
  }, opt);

  route('POST', '/api/exams/slots/:id/cancel', async ({ user, params }) => {
    const x = exams();
    take(writes, user, 'too_many_changes');
    return x.cancelSlot(user, params.id);
  }, opt);

  route('GET', '/api/exams/slots/:id/seats', async ({ user, params }) => {
    const x = exams();
    take(reads, user, 'too_many_requests');
    return x.seatsView(user, params.id);
  }, opt);

  route('GET', '/api/exams/conflicts', async ({ user, query }) => {
    const x = exams();
    take(reads, user, 'too_many_requests');
    return x.conflicts(user, query);
  }, opt);

  route('POST', '/api/exams/batches', async ({ req, res, user, body }) => {
    const x = exams();
    take(writes, user, 'too_many_changes');
    const out = await x.submitBatch(user, body, { prove: () => proof.prove(req, user, body) });
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/exams/batches/:id/withdraw', async ({ user, params }) => {
    const x = exams();
    take(writes, user, 'too_many_changes');
    return x.withdrawBatch(user, params.id);
  }, opt);

  const rootManager = (user) => access.can(user, 'exams.manage', { unitId: access.tree().rootId }) && !(typeof access.isHeld === 'function' && access.isHeld(user));

  route('GET', '/api/exams/settings', async ({ user }) => {
    const x = exams();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/exams/settings', async ({ req, user, body }) => {
    const x = exams();
    if (!rootManager(user)) throw new HttpError(403, 'forbidden');
    take(writes, user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('exams', next);
    settings.audit({ action: 'exam_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
