'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const languages = require('../lib/languages');
const approvals = require('../lib/approvals');
const AR = require('../lib/academics/rules');
const RS = require('../lib/registration/settings');
const regDocs = require('../lib/registration/docgen');

require('../lib/registration/imports');

const opt = { feature: 'registration' };
const WRITES_PER_MINUTE = 60;
const READS_PER_MINUTE = 120;
const SEARCHES_PER_MINUTE = 60;
const SUBMITS_PER_HOUR = 10;
const PDFS_PER_HOUR = 10;

function register(route, ctx) {
  const { db, settings, auth } = ctx;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limiters = {
    writes: createRateLimiter({ max: WRITES_PER_MINUTE, windowMinutes: 1 }),
    reads: createRateLimiter({ max: READS_PER_MINUTE, windowMinutes: 1 }),
    searches: createRateLimiter({ max: SEARCHES_PER_MINUTE, windowMinutes: 1 }),
    submits: createRateLimiter({ max: SUBMITS_PER_HOUR, windowMinutes: 60 }),
    pdfs: createRateLimiter({ max: PDFS_PER_HOUR, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limiters[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const reg = () => {
    const r = approvals.attach(ctx).registration;
    if (!r.on()) throw new HttpError(404, 'not_found');
    return r;
  };
  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');
  const JOBS = [['registration.holds', 60, 'holdsJob'], ['registration.waitlist', 15, 'waitlistJob']];
  for (const [name, minutes, fn] of JOBS) {
    if (!ctx.jobs || ctx.jobs.has(name)) continue;
    ctx.jobs.every(name, { minutes, feature: 'registration' }, () => {
      const r = approvals.attach(ctx).registration;
      return r.on() ? r[fn]() : { skipped: 'off' };
    });
  }

  route('GET', '/api/registration/me', async ({ res, user, query }) => {
    const r = reg();
    take('reads', user);
    noStore(res);
    return r.me(user, query);
  }, opt);

  route('GET', '/api/registration/sections', async ({ res, user, query }) => {
    const r = reg();
    take('searches', user);
    noStore(res);
    return r.searchSections(user, query);
  }, opt);

  route('PUT', '/api/registration/me/cart', async ({ res, user, body }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.saveCart(user, body);
  }, opt);

  route('POST', '/api/registration/me/cart/submit', async ({ res, user, body }) => {
    const r = reg();
    r.requireStudent(user);
    take('submits', user);
    noStore(res);
    const out = await r.submit(user, body);
    res.statusCode = 202;
    return out;
  }, opt);

  route('POST', '/api/registration/requests/:id/withdraw', async ({ res, user, params }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.withdraw(user, params.id);
  }, opt);

  route('POST', '/api/registration/requests/:id/revise', async ({ res, user, params }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.revise(user, params.id);
  }, opt);

  route('POST', '/api/registration/requests/:id/confirm', async ({ res, user, params }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.confirm(user, params.id);
  }, opt);

  route('POST', '/api/registration/me/waitlist', async ({ res, user, body }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.join(user, body);
  }, opt);

  route('GET', '/api/registration/me/history', async ({ res, user, query }) => {
    const r = reg();
    take('reads', user);
    noStore(res);
    return r.myHistory(user, query);
  }, opt);

  route('GET', '/api/registration/me/result.pdf', async ({ res, user, query }) => {
    const r = reg();
    r.requireStudent(user);
    if (!ctx.features.on('docgen') || !ctx.docgen) throw new HttpError(404, 'not_found');
    const termId = r.termOf(query.get('termId') || '');
    const subject = await db.findUserById(user.id);
    if (!subject || subject.active === false) throw new HttpError(403, 'forbidden');
    const rows = (await db.listSectionEnrollments({ userId: user.id, termId })).filter((e) => e.status === 'enrolled' || e.status === 'audit');
    if (!rows.length) throw new HttpError(409, 'nothing_enrolled');
    take('pdfs', user);
    const lang = languages.known(query.get('lang')) ? query.get('lang') : '';
    const pdf = await regDocs.renderResult(ctx.docgen, { subject, termId, lang });
    res.writeHead(200, { ...downloadHeaders({ mime: 'application/pdf', size: pdf.length, name: `registration-${termId}-${subject.studentId || 'student'}.pdf`, inline: query.get('inline') === '1' }), 'Cache-Control': 'no-store' });
    res.end(pdf);
  }, { ...opt, download: true });

  route('PUT', '/api/registration/sections/:id/class-code', async ({ res, user, params, body }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.setClassCode(user, params.id, body);
  }, opt);

  route('GET', '/api/registration/office/requests', async ({ res, user, query }) => {
    const r = reg();
    take('reads', user);
    noStore(res);
    return r.officeList(user, query);
  }, opt);

  route('POST', '/api/registration/office/requests', async ({ res, user, body }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    const out = await r.behalf(user, body);
    res.statusCode = 202;
    return out;
  }, opt);

  route('GET', '/api/registration/office/sections/:id/waitlist', async ({ res, user, params }) => {
    const r = reg();
    take('reads', user);
    noStore(res);
    return r.queueView(user, params.id);
  }, opt);

  route('POST', '/api/registration/office/sections/:id/waitlist/move', async ({ res, user, params, body }) => {
    const r = reg();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return r.move(user, params.id, body);
  }, opt);

  route('GET', '/api/registration/students/:userId', async ({ res, user, params, query }) => {
    const r = reg();
    take('reads', user);
    noStore(res);
    return r.studentView(user, params.userId, query);
  }, opt);

  route('GET', '/api/registration/settings', async ({ res, user }) => {
    const r = reg();
    if (!r.rights.root(user)) throw new HttpError(r.rights.office(user) ? 403 : 403, 'forbidden');
    noStore(res);
    return { settings: RS.settingsOf(settings), creditLimit: AR.settingsOf(settings).creditLimit };
  }, opt);

  route('POST', '/api/registration/settings', async ({ req, res, user, body }) => {
    const r = reg();
    if (!r.rights.root(user)) throw new HttpError(403, 'forbidden');
    take('writes', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = RS.readSettings(given, { current: RS.settingsOf(settings) });
    if (next.minCredits.regular > AR.settingsOf(settings).creditLimit) throw r.invalid({ 'minCredits.regular': 'over_max' });
    await proof.prove(req, user, { password, code });
    RS.saveSettings(settings, next);
    settings.audit({ action: 'registration_settings_changed', name: 'registration', by: user.id, byName: user.name });
    noStore(res);
    return { settings: next, creditLimit: AR.settingsOf(settings).creditLimit };
  }, opt);
}

module.exports = { register };
