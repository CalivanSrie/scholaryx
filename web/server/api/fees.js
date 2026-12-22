'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const languages = require('../lib/languages');
const { forCtx } = require('../lib/fees');
const { registerJobs } = require('../lib/fees/jobs');

require('../lib/fees/imports');
require('../lib/fees/docgen');

const opt = { feature: 'fees' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    pdf: createRateLimiter({ max: 30, windowMinutes: 60 }),
    upload: createRateLimiter({ max: 20, windowMinutes: 60 }),
    slips: createRateLimiter({ max: 10, windowMinutes: 60 }),
    plans: createRateLimiter({ max: 5, windowMinutes: 1440 }),
    payments: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  const langOf = (query) => (languages.isEnabled(query.get('lang'), settings) ? query.get('lang') : languages.defaultLang(settings));
  const created = (res, out) => {
    res.statusCode = 201;
    return out;
  };
  const sendPdf = (res, { pdf, name }) => {
    res.writeHead(200, downloadHeaders({ mime: 'application/pdf', size: pdf.length, name, inline: false }));
    res.end(pdf);
  };
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('fees') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);
  if (ctx.features && ctx.features.on('fees')) {
    Promise.resolve().then(() => forCtx(ctx).seed()).catch((err) => console.warn(`[fees] could not add the starting fee items: ${err.message}`));
  }

  route('GET', '/api/fees/me', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/fees/me/invoices/:id', async ({ user, params }) => {
    const x = ready();
    take('me', user);
    return x.myInvoice(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/fees/me/invoices/:id/pdf', async ({ res, user, params, query }) => {
    const x = ready();
    take('pdf', user);
    sendPdf(res, await x.invoicePdf(user, str(params.id, 60), langOf(query)));
  }, { ...opt, download: true });

  route('POST', '/api/fees/me/uploads', async ({ res, user, body }) => {
    const x = ready();
    take('upload', user, 'too_many_changes');
    return created(res, await x.uploadSlip(user, body));
  }, { ...opt, upload: 'student' });

  route('POST', '/api/fees/me/slips', async ({ res, user, body }) => {
    const x = ready();
    take('slips', user, 'too_many_changes');
    return created(res, await x.sendSlip(user, body));
  }, opt);

  route('POST', '/api/fees/me/plans', async ({ res, user, body }) => {
    const x = ready();
    take('plans', user, 'too_many_changes');
    return created(res, await x.askPlan(user, body));
  }, opt);

  route('POST', '/api/fees/payments/:id/withdraw', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.withdrawPayment(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/fees/plans/:id/cancel', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancelPlan(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/fees/me/receipts', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.myReceipts(user, query);
  }, opt);

  route('GET', '/api/fees/me/receipts/:id/pdf', async ({ res, user, params }) => {
    const x = ready();
    take('pdf', user);
    sendPdf(res, await x.receiptPdf(user, str(params.id, 60)));
  }, { ...opt, download: true });

  route('GET', '/api/fees/office/options', async ({ user }) => {
    const x = ready();
    take('reads', user);
    return x.options(user);
  }, opt);

  route('GET', '/api/fees/office/students', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeStudents(user, query);
  }, opt);

  route('GET', '/api/fees/office/students/:userId', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    const out = await x.officeStudent(user, str(params.userId, 80));
    await accessLog.log(ctx, { viewer: user, what: 'fees.student', ref: str(params.userId, 80), answer: out });
    return out;
  }, opt);

  route('GET', '/api/fees/office/invoices', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeInvoices(user, query);
  }, opt);

  route('GET', '/api/fees/office/invoices/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.officeInvoice(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/fees/office/invoices', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.manualInvoice(user, body);
    return created(res, { invoice: out.invoice });
  }, opt);

  route('GET', '/api/fees/office/payments', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officePayments(user, query);
  }, opt);

  route('POST', '/api/fees/office/payments', async ({ res, user, body }) => {
    const x = ready();
    take('payments', user, 'too_many_changes');
    return created(res, await x.recordPayment(user, body));
  }, opt);

  route('GET', '/api/fees/office/payments/:id/slip', async ({ res, user, params }) => {
    const x = ready();
    take('reads', user);
    const file = await x.slipFile(user, str(params.id, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
  }, { ...opt, download: true });

  route('POST', '/api/fees/office/plans', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return created(res, await x.askPlan(user, body, { staff: true }));
  }, opt);

  route('GET', '/api/fees/office/receipts', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeReceipts(user, query);
  }, opt);

  route('GET', '/api/fees/office/receipts/:id/pdf', async ({ res, user, params }) => {
    const x = ready();
    take('pdf', user);
    sendPdf(res, await x.receiptPdf(user, str(params.id, 60), { staff: true }));
  }, { ...opt, download: true });

  route('POST', '/api/fees/office/corrections', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return created(res, await x.askCorrection(user, body));
  }, opt);

  route('GET', '/api/fees/office/items', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.listItems(user, query);
  }, opt);

  route('POST', '/api/fees/office/items', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.holds(user, 'fees.manage')) throw new HttpError(403, 'forbidden');
    take('writes', user, 'too_many_changes');
    return created(res, await x.saveItem(user, null, body));
  }, opt);

  route('PUT', '/api/fees/office/items/:id', async ({ user, params, body }) => {
    const x = ready();
    if (!x.rights.holds(user, 'fees.manage')) throw new HttpError(403, 'forbidden');
    take('writes', user, 'too_many_changes');
    return x.saveItem(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/fees/office/rules', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.listRules(user, query);
  }, opt);

  route('POST', '/api/fees/office/rules', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return created(res, await x.saveRule(user, null, body));
  }, opt);

  route('PUT', '/api/fees/office/rules/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.saveRule(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/fees/office/runs', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.listRuns(user, query);
  }, opt);

  route('POST', '/api/fees/office/runs', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return created(res, await x.startRun(user, body));
  }, opt);

  route('GET', '/api/fees/office/runs/:id/diffs', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.runDiffs(user, str(params.id, 60), query);
  }, opt);

  route('POST', '/api/fees/office/runs/:id/diffs/:userId/supplement', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return created(res, await x.supplement(user, str(params.id, 60), str(params.userId, 80), body));
  }, opt);

  route('GET', '/api/fees/office/report', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/fees/office/chain/:userId', async ({ user, params }) => {
    const x = ready();
    if (!x.rights.holds(user, 'fees.manage')) throw new HttpError(403, 'forbidden');
    take('reads', user);
    return x.chainOf(user, str(params.userId, 80));
  }, opt);

  route('GET', '/api/fees/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config(), channels: ['cash', 'bank_transfer', 'promptpay', 'cheque'] };
  }, opt);

  route('POST', '/api/fees/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    await proof.prove(req, user, { password, code });
    return { settings: await x.saveConfig(user, given) };
  }, opt);
}

module.exports = { register };
