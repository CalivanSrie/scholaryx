'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { createKeyedLock } = require('../lib/keyed-lock');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');
const { downloadHeaders } = require('../lib/uploads');
const { ANY, rejectUnknown } = require('../lib/admin-guard');
const { validSpec } = require('../lib/features');
const languages = require('../lib/languages');
const approvals = require('../lib/approvals');
const transcript = require('../lib/grades/transcript');

const FEATURE = { feature: 'grades' };
const PDFS_PER_HOUR = 10;
const REQUESTS_PER_HOUR = 10;
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
const CERTIFICATE = approvals.certificates.TYPE;

function register(route, ctx) {
  if (!validSpec('grades')) return;
  const { db, settings, auth, access, config } = ctx;
  const server = (config && config.app && config.app.server) || {};
  transcript.bindContext(ctx);
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const pdfs = createRateLimiter({ max: PDFS_PER_HOUR, windowMinutes: 60 });
  const asks = createRateLimiter({ max: REQUESTS_PER_HOUR, windowMinutes: 60 });

  const oneAtATime = createKeyedLock();

  const lang = (v) => (languages.known(v) ? v : '');
  const limit = (limiter, user) => {
    const wait = limiter.take(user.id);
    if (wait) throw new RateLimited('too_many_requests', wait);
  };

  function originOf(req) {
    const publicUrl = ((settings.get().site || {}).publicUrl || '').replace(/\/+$/, '');
    if (publicUrl) return publicUrl;
    const proto = (server.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (server.trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  }

  function maker() {
    if (!ctx.features.on('docgen') || !ctx.docgen || !approvals.attach(ctx).grades.on()) throw new HttpError(404, 'not_found');
    return ctx.docgen;
  }

  async function studentOf(user) {
    if (!access.is.student(user)) throw new HttpError(403, 'not_allowed');
    const subject = await db.findUserById(user.id);
    if (!subject || subject.active === false) throw new HttpError(403, 'not_allowed');
    return subject;
  }

  async function pendingFor(subject) {
    const open = await db.listCases({ type: CERTIFICATE, status: ['pending', 'returned'], subjectUserId: subject.id, limit: 100 });
    return open.some((c) => c && c.subjectUserId === subject.id && c.payload && c.payload.templateKey === transcript.OFFICIAL);
  }

  route('GET', '/api/grades/me/transcript.pdf', async ({ res, user, query }) => {
    const engine = maker();
    const subject = await studentOf(user);
    limit(pdfs, user);
    const view = await transcript.viewOf(ctx, subject, subject);
    if (!transcript.hasGrades(view)) throw new HttpError(409, 'no_grades');
    const pdf = await engine.renderUnissued({ templateKey: transcript.UNOFFICIAL, subject, lang: lang(query.get('lang')), viewer: subject });
    await db.addGradeView({ id: `gv_${crypto.randomBytes(12).toString('base64url')}`, studentId: subject.id, viewerId: subject.id, at: new Date().toISOString(), what: 'transcript' });
    res.writeHead(200, downloadHeaders({ mime: 'application/pdf', size: pdf.length, name: `transcript-unofficial-${subject.studentId || 'student'}.pdf`, inline: query.get('inline') === '1' }));
    res.end(pdf);
  }, { ...FEATURE, download: true });

  route('POST', '/api/grades/me/transcript/request', async ({ req, res, user, body }) => {
    const engine = maker();
    const subject = await studentOf(user);
    rejectUnknown(body, { lang: ANY }, { code: 'invalid_fields' });
    limit(asks, user);
    const view = await transcript.viewOf(ctx, subject, subject);
    if (!transcript.hasGrades(view)) throw new HttpError(409, 'no_grades');
    if (transcript.anyLocked(view)) throw new HttpError(409, 'grades_locked');
    const template = await engine.getTemplate(transcript.OFFICIAL);
    if (!template) throw new HttpError(404, 'not_found');
    const c = await oneAtATime(subject.id, async () => {
      if (await pendingFor(subject)) throw new HttpError(409, 'transcript_pending');
      await proof.prove(req, user, body);
      return approvals.attach(ctx).certificates.request({ template, subject, lang: lang(body.lang), fields: {}, by: subject, origin: originOf(req) });
    });
    settings.audit({ action: 'grade_transcript_requested', name: `${transcript.OFFICIAL} · ${c.reference}`, by: user.id, byName: user.name, ip: clientIp(req, Boolean(server.trustProxy)) });
    res.statusCode = 202;
    return { pending: { caseId: c.id, reference: c.reference } };
  }, FEATURE);
}

module.exports = { register };
