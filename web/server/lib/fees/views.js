'use strict';

const money = require('../money');
const L = require('./ledger');
const promptpay = require('./promptpay');

const entryShown = (e) => ({ seq: e.seq, kind: e.kind, invoiceId: e.invoiceId, amountSatang: e.amountSatang, at: e.at, by: e.by });
const CREDIT_LABEL = { scholarship: { en: 'Scholarship', th: 'ทุนการศึกษา' } };

module.exports = function views(svc) {
  const { db } = svc;

  svc.overdueOf = (i) => {
    if (i.status !== 'issued' || !(i.outstandingSatang > 0)) return false;
    const grace = svc.config().hold.graceDays;
    const today = svc.today();
    if (i.plan && i.plan.status === 'approved') return L.planDue(i.plan, i.outstandingSatang, today, grace, svc.addDays) > 0;
    return svc.addDays(i.dueOn, grace) < today;
  };

  svc.pubInvoice = (i, staff = false) => ({
    id: i.id, number: i.number, studentId: i.studentId, termId: i.termId, kind: i.kind, status: i.status, currency: i.currency, totalSatang: i.totalSatang, dueOn: i.dueOn, lines: i.lines,
    issuedAt: i.issuedAt, chargedSatang: i.chargedSatang, paidSatang: i.paidSatang, creditSatang: i.creditSatang, pendingSatang: i.pendingSatang, outstandingSatang: i.outstandingSatang,
    overdue: svc.overdueOf(i), replaces: i.replaces, replacedBy: i.replacedBy, cancelReason: i.cancelReason, version: i.version, plan: svc.pubPlan(i.plan || null),
    ...(staff ? { issuedBy: i.issuedBy, cancelledBy: i.cancelledBy, cancelledAt: i.cancelledAt, unitId: i.unitId } : {}),
  });
  svc.pubReceipt = (r, staff = false) => ({
    id: r.id, number: r.number, paymentId: r.paymentId, invoiceId: r.invoiceId, amountSatang: r.amountSatang, currency: r.currency, issuedOn: r.issuedOn, lang: r.lang, status: r.status,
    ready: Boolean(r.documentId), cancelReason: r.cancelReason, replaces: r.replaces, replacedBy: r.replacedBy, version: r.version, ...(staff ? { studentId: r.studentId, cancelledBy: r.cancelledBy } : {}),
  });

  async function balancesOf(studentId) {
    const [bal, receipts, credits, terms] = await Promise.all([db.feeBalances({ studentId }), db.listFeeReceipts({ studentId, status: 'valid', limit: 2000 }),
      db.listFeeCredits({ studentId, limit: 200 }), svc.termsMap()]);
    const byInvoice = new Map();
    for (const r of receipts) {
      if (!byInvoice.has(r.invoiceId)) byInvoice.set(r.invoiceId, []);
      byInvoice.get(r.invoiceId).push({ id: r.id, number: r.number, issuedOn: r.issuedOn, ready: Boolean(r.documentId) });
    }
    return { bal, byInvoice, credits, terms };
  }

  function e4({ bal, byInvoice, credits, terms }, { view = 'terms', termId = '' } = {}) {
    const cfg = svc.config();
    const groups = new Map();
    const totals = { chargedSatang: 0, paidSatang: 0, creditSatang: 0, outstandingSatang: 0, overdueSatang: 0 };
    for (const i of bal.invoices) {
      if (i.status === 'issued' || i.paidSatang || i.creditSatang) {
        totals.chargedSatang += i.chargedSatang;
        totals.paidSatang += i.paidSatang;
        totals.creditSatang += i.creditSatang;
        totals.outstandingSatang += i.outstandingSatang;
      }
      const overdue = svc.overdueOf(i);
      if (overdue) totals.overdueSatang += i.plan && i.plan.status === 'approved' ? L.planDue(i.plan, i.outstandingSatang, svc.today(), cfg.hold.graceDays, svc.addDays) : i.outstandingSatang;
      if (view === 'outstanding' && !(i.status === 'issued' && i.outstandingSatang > 0)) continue;
      if (termId && i.termId !== termId) continue;
      const key = i.termId || '';
      if (!groups.has(key)) {
        const t = terms.get(key);
        groups.set(key, { termId: i.termId || null, year: t ? t.year : null, term: t ? t.code : null, name: t ? t.name : null, startsOn: t ? t.startsOn : '', invoices: [] });
      }
      groups.get(key).invoices.push({
        id: i.id, number: i.number, kind: i.kind, status: i.status, issuedAt: i.issuedAt, dueOn: i.dueOn, overdue, lines: i.lines, totalSatang: i.totalSatang, paidSatang: i.paidSatang,
        creditSatang: i.creditSatang, pendingSatang: i.pendingSatang, outstandingSatang: i.outstandingSatang, receipts: byInvoice.get(i.id) || [], plan: svc.pubPlan(i.plan),
      });
    }
    const list = [...groups.values()].sort((a, b) => String(b.startsOn || '').localeCompare(String(a.startsOn || '')) || String(b.termId || '').localeCompare(String(a.termId || '')));
    return {
      currency: cfg.currency, totals, terms: list.map(({ startsOn, ...g }) => g),
      credits: credits.map((c) => ({ source: c.source, label: CREDIT_LABEL[c.source] || CREDIT_LABEL.scholarship, termId: c.termId, amountSatang: c.amountSatang, appliedSatang: c.appliedSatang, status: c.status })),
    };
  }

  svc.me = async (user, query) => {
    if (!svc.rights.isStudent(user) || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const view = svc.get(query, 'view') === 'outstanding' ? 'outstanding' : 'terms';
    const termId = svc.termOf(query);
    const cfg = svc.config();
    return { ...e4(await balancesOf(user.id), { view, termId }), slips: svc.slipsOn(), installments: cfg.installments.enabled ? { maxParts: cfg.installments.maxParts, minPartSatang: cfg.installments.minPartSatang, lastDueDays: cfg.installments.lastDueDays } : null };
  };

  svc.promptPayFor = (invoice) => {
    const cfg = svc.config();
    const pp = cfg.promptPay;
    if (!pp.enabled || cfg.currency !== 'THB' || invoice.status !== 'issued') return null;
    const amountSatang = svc.slipAmount(invoice);
    if (amountSatang <= 0) return null;
    return { payload: promptpay.payload({ kind: pp.kind, id: pp.id, amountSatang }), name: pp.name, amountSatang };
  };

  const refusalNote = async (user, p) => {
    const c = p.caseId && !p.batchId && p.studentId === user.id && typeof db.getCase === 'function' ? await db.getCase(p.caseId) : null;
    if (!c || c.subjectUserId !== user.id) return '';
    const e = [...(c.history || [])].reverse().find((x) => x && x.action === 'reject');
    return e && typeof e.note === 'string' ? e.note : '';
  };

  svc.myInvoice = async (user, id) => {
    const invoice = await svc.ownInvoice(user, id);
    const [list, receipts] = await Promise.all([db.listFeePayments({ invoiceId: invoice.id, limit: 200 }), db.listFeeReceipts({ invoiceId: invoice.id, limit: 200 })]);
    const notes = new Map();
    for (const p of list) if (p.status === 'rejected' && p.reason === 'rejected') notes.set(p.id, await refusalNote(user, p));
    return {
      invoice: svc.pubInvoice(invoice), slipAmountSatang: svc.slipAmount(invoice), slips: svc.slipsOn(),
      payments: list.map((p) => ({
        id: p.id, amountSatang: p.amountSatang, paidOn: p.paidOn, channel: p.channel, status: p.status, version: p.version, mine: p.recordedBy === user.id, ...(notes.get(p.id) ? { note: notes.get(p.id) } : {}),
      })),
      receipts: receipts.map((r) => svc.pubReceipt(r)), plan: svc.pubPlan(invoice.plan), promptPay: svc.promptPayFor(invoice),
    };
  };

  svc.invoicePdf = async (user, id, lang) => {
    const invoice = await svc.ownInvoice(user, id);
    const maker = svc.docgen();
    if (!maker) throw svc.fail(404, 'not_found');
    const pp = svc.promptPayFor(invoice);
    const pdf = await maker.renderUnissued({ templateKey: 'fee_invoice', subject: user, lang, viewer: user, fields: { invoice_id: invoice.id }, qrText: pp ? pp.payload : '' });
    return { pdf, name: `invoice-${invoice.number}.pdf` };
  };

  svc.myReceipts = async (user, query) => {
    if (!svc.rights.isStudent(user) || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listFeeReceipts({ studentId: user.id, limit, offset }), db.countFeeReceipts({ studentId: user.id })]);
    return { items: list.map((r) => svc.pubReceipt(r)), total };
  };

  svc.receiptPdf = async (user, id, { staff = false } = {}) => {
    const r = svc.idOf('receipt', id) ? await db.getFeeReceipt(id) : null;
    const student = r ? await db.findUserById(r.studentId) : null;
    const allowed = student && (staff ? svc.rights.sees(user, student) : svc.rights.own(user, student));
    if (!r || !allowed) throw svc.fail(404, 'not_found');
    if (!r.documentId) throw svc.fail(409, 'receipt_preparing');
    const maker = svc.docgen();
    const record = typeof db.getIssuedDocument === 'function' ? await db.getIssuedDocument(r.documentId) : null;
    if (!maker || !record) throw svc.fail(409, 'receipt_preparing');
    return { pdf: await maker.pdfOf(record), name: `receipt-${r.number}.pdf` };
  };

  const officeScope = (user, unitId = '') => svc.unitScope(user, svc.rights.RIGHTS, unitId);
  const needOffice = (user) => {
    if (!svc.rights.anyRight(user)) throw svc.fail(403, 'forbidden');
  };
  const unitFilter = (user, query) => {
    const scope = officeScope(user, svc.get(query, 'unitId'));
    return scope ? { unitIds: scope } : {};
  };
  const overdueDay = () => svc.addDays(svc.today(), -svc.config().hold.graceDays);

  svc.officeStudents = async (user, query) => {
    needOffice(user);
    const { limit, offset } = svc.pageOf(query);
    const filter = unitFilter(user, query);
    const q = svc.text(svc.get(query, 'q'), 60);
    if (q) filter.q = q;
    if (svc.get(query, 'outstanding') === 'true') filter.outstanding = true;
    if (svc.get(query, 'overdue') === 'true') filter.overdueOn = overdueDay();
    const day = filter.overdueOn || overdueDay();
    const [list, total, counts] = await Promise.all([db.feeStudents({ ...filter, day, limit, offset }), db.countFeeStudents(filter),
      db.feeCounts({ ...unitFilter(user, query), today: day })]);
    const tree = svc.tree();
    return {
      items: list.map((s) => ({ userId: s.userId, studentId: s.studentId, name: s.name, unit: s.unitId && tree.byId.has(s.unitId) ? { id: s.unitId, name: tree.byId.get(s.unitId).name } : null,
        outstandingSatang: s.outstandingSatang, overdue: s.overdue > 0 })),
      total, counts, currency: svc.config().currency,
    };
  };

  svc.officeStudent = async (user, userId) => {
    const student = await svc.studentOf(userId);
    if (!student || !svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
    const base = await balancesOf(student.id);
    const [list, entries, plans] = await Promise.all([db.listFeePayments({ studentId: student.id, limit: 200 }), db.listFeeEntries({ studentId: student.id, limit: 500 }),
      db.listFeePlans({ studentId: student.id, limit: 50 })]);
    const names = await svc.namesOf([...list.map((p) => p.recordedBy), ...list.map((p) => p.decidedBy)].filter((x) => x && x !== 'system'));
    const nameOf = (id) => (names.get(id) ? names.get(id).name || '' : '');
    return {
      student: svc.person(student), ...e4(base), invoices: base.bal.invoices.map((i) => svc.pubInvoice(i, true)),
      payments: list.map((p) => ({ ...svc.pubPayment(p, true), recorder: nameOf(p.recordedBy), decider: nameOf(p.decidedBy) })),
      entries: entries.map(entryShown),
      plans: plans.map(svc.pubPlan), collect: svc.rights.collects(user, student), manage: svc.rights.manages(user, student.orgUnitId),
    };
  };

  svc.officeInvoices = async (user, query) => {
    needOffice(user);
    const { limit, offset } = svc.pageOf(query);
    const filter = unitFilter(user, query);
    const termId = svc.termOf(query);
    if (termId) filter.termId = termId;
    const kind = svc.get(query, 'kind');
    if (['term', 'graduation', 'other'].includes(kind)) filter.kind = kind;
    const status = svc.get(query, 'status');
    if (['issued', 'cancelled'].includes(status)) filter.status = status;
    if (svc.get(query, 'outstanding') === 'true') filter.outstanding = true;
    if (svc.get(query, 'overdue') === 'true') filter.overdueOn = overdueDay();
    const q = svc.text(svc.get(query, 'q'), 40);
    if (q) filter.q = q;
    const [list, total] = await Promise.all([db.listFeeInvoices({ ...filter, limit, offset }), db.countFeeInvoices(filter)]);
    const [names, plans] = await Promise.all([svc.namesOf(list.map((i) => i.studentId)), list.length ? db.listFeePlans({ invoiceIds: list.map((i) => i.id), status: 'approved', limit: 500 }) : []]);
    const planOf = new Map(plans.map((p) => [p.invoiceId, p]));
    return { items: list.map((i) => ({ ...svc.pubInvoice({ ...i, plan: planOf.get(i.id) || null }, true), student: svc.person(names.get(i.studentId)) })), total };
  };

  svc.officeInvoice = async (user, id) => {
    const invoice = await svc.invoiceFor(id);
    const student = invoice ? await db.findUserById(invoice.studentId) : null;
    if (!invoice || !student || !svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
    const [plan] = await db.listFeePlans({ invoiceId: invoice.id, status: ['pending', 'approved'], limit: 1 });
    const [list, entries] = await Promise.all([db.listFeePayments({ invoiceId: invoice.id, limit: 200 }), db.listFeeEntries({ invoiceId: invoice.id, limit: 500 })]);
    return { invoice: { ...svc.pubInvoice({ ...invoice, plan: plan || null }, true), student: svc.person(student) }, payments: list.map((p) => svc.pubPayment(p, true)), entries: entries.map(entryShown) };
  };

  svc.officePayments = async (user, query) => {
    needOffice(user);
    const { limit, offset } = svc.pageOf(query);
    const filter = unitFilter(user, query);
    const status = svc.get(query, 'status');
    if (['pending', 'confirmed', 'rejected', 'reversed'].includes(status)) filter.status = status;
    const channel = svc.get(query, 'channel');
    if (channel) filter.channel = channel.slice(0, 30);
    for (const k of ['invoiceId', 'batchId']) {
      const v = svc.get(query, k);
      if (v) filter[k] = svc.idOf(k === 'invoiceId' ? 'invoice' : 'batch', v) || 'none';
    }
    const caseId = svc.get(query, 'case');
    if (caseId) filter.caseId = /^wf_[A-Za-z0-9_-]{8,40}$/.test(caseId) ? caseId : 'none';
    for (const k of ['from', 'to']) {
      const v = svc.get(query, k);
      if (v && !svc.validDate(v)) throw svc.invalid({ [k]: 'invalid' });
      if (v) filter[k] = v;
    }
    const [list, total] = await Promise.all([db.listFeePayments({ ...filter, limit, offset }), db.countFeePayments(filter)]);
    const names = await svc.namesOf([...list.map((p) => p.studentId), ...list.map((p) => p.recordedBy)].filter((x) => x && x !== 'system'));
    return {
      items: list.map((p) => ({ ...svc.pubPayment(p, true), student: svc.person(names.get(p.studentId)), recorder: names.get(p.recordedBy) ? names.get(p.recordedBy).name || '' : '' })),
      total, currency: svc.config().currency,
    };
  };

  svc.officeReceipts = async (user, query) => {
    needOffice(user);
    const { limit, offset } = svc.pageOf(query);
    const filter = unitFilter(user, query);
    const status = svc.get(query, 'status');
    if (['valid', 'cancelled'].includes(status)) filter.status = status;
    const q = svc.text(svc.get(query, 'q'), 40);
    if (q) filter.q = q;
    for (const k of ['from', 'to']) {
      const v = svc.get(query, k);
      if (v && !svc.validDate(v)) throw svc.invalid({ [k]: 'invalid' });
      if (v) filter[k] = v;
    }
    const [list, total] = await Promise.all([db.listFeeReceipts({ ...filter, limit, offset }), db.countFeeReceipts(filter)]);
    const names = await svc.namesOf(list.map((r) => r.studentId));
    return { items: list.map((r) => ({ ...svc.pubReceipt(r, true), student: svc.person(names.get(r.studentId)) })), total };
  };

  svc.options = async (user) => {
    needOffice(user);
    const cfg = svc.config();
    const scope = svc.scopeOf(user, svc.rights.RIGHTS);
    const manageScope = svc.scopeOf(user, ['fees.manage']);
    const tree = svc.tree();
    const unitsIn = (s) => tree.list.filter((u) => u.active !== false && (s === null || s.includes(u.id))).slice(0, 500).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
    const terms = (await db.listTerms()).map((t) => ({ id: t.id, year: t.year, code: t.code, name: t.name, startsOn: t.startsOn, status: t.status }))
      .sort((a, b) => String(b.startsOn || '').localeCompare(String(a.startsOn || '')));
    const r = svc.rights;
    return {
      currency: cfg.currency, channels: cfg.channels, langs: svc.langs(), terms: terms.slice(0, 200), units: unitsIn(scope), manageUnits: unitsIn(manageScope),
      collect: r.holds(user, 'fees.collect'), confirm: r.holds(user, 'fees.confirm'), manage: r.holds(user, 'fees.manage'), root: r.managesRoot(user),
    };
  };

  svc.report = async (user, query) => {
    needOffice(user);
    const filter = unitFilter(user, query);
    const termId = svc.termOf(query);
    return { counts: await db.feeCounts({ ...filter, ...(termId ? { termId } : {}), today: overdueDay() }), currency: svc.config().currency };
  };

  svc.chainOf = async (user, userId) => {
    const student = await svc.studentOf(userId);
    if (!student || !svc.rights.manages(user, student.orgUnitId)) throw svc.fail(404, 'not_found');
    const list = await db.feeChain({ studentId: student.id, fromSeq: 1, limit: 20000 });
    const out = L.verifyChain(list);
    return { ok: out.ok, entries: list.length, brokenAt: out.brokenAt };
  };

  svc.chainState = () => svc.settingsOf('feesChain', { cursor: '', pass: 0, found: 0, at: null }, (v) => ({
    cursor: typeof v.cursor === 'string' ? v.cursor : '', pass: Number.isInteger(v.pass) ? v.pass : 0, found: Number.isInteger(v.found) ? v.found : 0, at: typeof v.at === 'string' ? v.at : null,
  }));

  svc.checkChains = async () => {
    const saved = svc.chainState();
    const ids = typeof db.feeChainStudents === 'function' ? await db.feeChainStudents({ afterId: saved.cursor, limit: 2000 }) : [];
    let broken = 0;
    for (const id of ids) {
      const out = L.verifyChain(await db.feeChain({ studentId: id, fromSeq: 1, limit: 20000 }));
      if (!out.ok) {
        broken += 1;
        svc.log.warn(`[fees] ledger chain broken: student ${id} seq ${out.brokenAt}`);
      }
    }
    const done = ids.length < 2000;
    const pass = saved.pass + broken;
    const found = done ? pass : Math.max(saved.found, pass);
    const at = broken > 0 ? svc.nowIso() : done ? (pass ? saved.at || svc.nowIso() : null) : saved.at;
    svc.saveSettings('feesChain', { cursor: done ? '' : ids[ids.length - 1], pass: done ? 0 : pass, found, at });
    return { checked: ids.length, broken };
  };

  svc.cleanupFiles = async () => {
    if (!svc.files) return { removed: 0 };
    let removed = 0;
    const dayAgo = svc.clock() - 864e5;
    const longAgo = new Date(svc.clock() - 90 * 864e5).toISOString();
    const isOld = (payments, f) => {
      const list = payments.filter((p) => p.slipFileId === f.id);
      return list.length ? list.every((p) => p.status === 'rejected' && p.decidedAt && p.decidedAt < longAgo) : f.at < dayAgo;
    };
    for (const owner of await svc.files.owners()) {
      const slips = () => db.listFeePayments({ studentId: owner, slip: true, limit: 5000 });
      const payments = await slips();
      for (const f of await svc.files.list(owner)) {
        if (isOld(payments, f) && (await svc.files.remove(owner, f.id, async () => !isOld(await slips(), f)))) removed += 1;
      }
    }
    return { removed };
  };

  svc.CREDIT_LABEL = CREDIT_LABEL;
  svc.money = money;
};
