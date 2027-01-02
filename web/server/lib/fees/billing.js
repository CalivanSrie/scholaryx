'use strict';

const money = require('../money');

const CHUNK = 200;
const PER_STEP = 2000;
const GRAD_PAGE = 500;

module.exports = function billing(svc) {
  const { db } = svc;

  svc.lineOf = (item, quantity, unitSatang) => ({ itemId: item.id, code: item.code, name: { en: item.name.en, th: item.name.th || item.name.en }, quantity, unitSatang, amountSatang: quantity * unitSatang });

  svc.issueInvoice = async (spec, by) => {
    const cfg = svc.config();
    const out = await db.issueFeeInvoice({
      ...spec, currency: cfg.currency, totalSatang: money.sum(spec.lines.map((l) => l.amountSatang)), number: svc.numberOf('invoice'), issuedBy: by, issuedAt: svc.nowIso(),
    });
    if (!out.existing) {
      svc.audit({ action: 'fee_invoice_issued', name: `${out.invoice.id} ${out.invoice.number}` }, by === 'system' ? null : { id: by, name: '' });
      for (const id of out.applied || []) svc.audit({ action: 'fee_credit_applied', name: `${id} ${out.invoice.number}` });
      svc.forgetOwn(spec.studentId);
    }
    return out;
  };

  function linesFor(student, credit, rules, items) {
    const tree = svc.tree();
    const chain = new Set(student.orgUnitId && tree.byId.has(student.orgUnitId) ? tree.ancestors(student.orgUnitId) : []);
    const lines = [];
    let dueOn = null;
    for (const r of rules) {
      if (!r.active || !chain.has(r.unitId)) continue;
      if (r.admitYears.length && !r.admitYears.includes(student.admitYear)) continue;
      const item = items.get(r.itemId);
      if (!item || !item.active) continue;
      let line = null;
      if (r.per === 'term') line = svc.lineOf(item, 1, r.amountSatang);
      else {
        const tenths = r.studyTypes.reduce((n, s) => n + ((credit || {})[s.toLowerCase()] || 0), 0);
        if (tenths <= 0) continue;
        line = tenths % 10 === 0 && tenths / 10 <= 999 ? svc.lineOf(item, tenths / 10, r.amountSatang) : svc.lineOf(item, 1, Number((BigInt(tenths) * BigInt(r.amountSatang)) / 10n));
      }
      if (line.amountSatang <= 0) continue;
      lines.push(line);
      if (r.dueOn && (!dueOn || r.dueOn > dueOn)) dueOn = r.dueOn;
    }
    return { lines: lines.slice(0, 30), dueOn };
  }

  const dueOf = (dueOn) => (dueOn && dueOn >= svc.today() ? dueOn : svc.addDays(svc.today(), svc.config().dueDays));

  async function rulesAndItems(termId) {
    const rules = await db.listFeeRules({ termId, active: true, limit: 5000 });
    const ids = [...new Set(rules.map((r) => r.itemId))];
    const items = new Map((ids.length ? await db.listFeeItems({ ids, limit: 5000 }) : []).map((x) => [x.id, x]));
    return { rules, items };
  }

  async function termInvoices(termId, ids) {
    const out = new Map();
    for (const i of await db.listFeeInvoices({ termId, kind: 'term', studentIds: ids, limit: 5000 })) {
      if (!out.has(i.studentId)) out.set(i.studentId, { count: 0, total: 0, first: null });
      const x = out.get(i.studentId);
      x.count += 1;
      if (i.status === 'issued') {
        x.total += i.totalSatang;
        x.first = x.first && x.first.issuedAt <= i.issuedAt ? x.first : i;
      }
    }
    return out;
  }

  svc.billChunk = async (run, cursor, ctx) => {
    const chunk = await db.studentsForBilling({ unitIds: svc.subtree(run.unitId), afterId: cursor, limit: CHUNK });
    const ids = chunk.map((s) => s.id);
    const result = { count: chunk.length, cursor, issued: 0, skipped: 0, differing: 0 };
    if (!chunk.length) return result;
    const [credits, had] = await Promise.all([db.termCredits({ termId: run.termId, userIds: ids }), termInvoices(run.termId, ids)]);
    const diffs = [];
    for (const s of chunk) {
      const { lines, dueOn } = linesFor(s, credits.get(s.id), ctx.rules, ctx.items);
      const total = lines.length ? money.sum(lines.map((l) => l.amountSatang)) : 0;
      const prev = had.get(s.id);
      if (prev && prev.count) {
        if (prev.total !== total) {
          diffs.push({ runId: run.id, studentId: s.id, invoiceId: prev.first ? prev.first.id : null, ruleSatang: total, invoicedSatang: prev.total });
          result.differing += 1;
        } else result.skipped += 1;
        continue;
      }
      if (total <= 0) {
        result.skipped += 1;
        continue;
      }
      await svc.issueInvoice({ studentId: s.id, unitId: s.orgUnitId, termId: run.termId, kind: 'term', dueOn: dueOf(dueOn), lines, sourceKey: `term|${s.id}|${run.termId}|1` }, run.by);
      result.issued += 1;
    }
    if (diffs.length) await db.addFeeRunDiffs(diffs);
    result.cursor = ids[ids.length - 1];
    return result;
  };

  svc.billStep = async () => {
    const [found] = await db.listFeeRuns({ status: ['running', 'queued'], limit: 1 });
    if (!found) return { idle: true };
    let run = found.status === 'queued' ? await db.saveFeeRun({ ...found, status: 'running' }, { expectedVersion: found.version }) : found;
    const ctx = await rulesAndItems(run.termId);
    let cursor = run.cursor || '';
    let done = false;
    let processed = 0;
    const totals = { issued: run.issued, skipped: run.skipped, differing: run.differing };
    try {
      while (processed < PER_STEP) {
        const r = await svc.billChunk(run, cursor, ctx);
        processed += r.count;
        cursor = r.cursor;
        totals.issued += r.issued;
        totals.skipped += r.skipped;
        totals.differing += r.differing;
        if (r.count < CHUNK) {
          done = true;
          break;
        }
      }
    } catch (err) {
      if (!(err instanceof RangeError) && !(svc.conflict(err) && ['lines', 'amount'].includes(err.field))) throw err;
      run = await db.saveFeeRun({ ...run, ...totals, cursor, status: 'failed', finishedAt: svc.nowIso() }, { expectedVersion: run.version });
      svc.log.warn(`[fees] billing run ${run.id} stopped: a student's lines are out of range after ${cursor || 'the start'}`);
      svc.audit({ action: 'fee_run_failed', name: `${run.id} issued ${run.issued}` });
      return { run: run.id, processed, done: false, failed: true };
    }
    run = await db.saveFeeRun({ ...run, ...totals, cursor, status: done ? 'done' : 'running', finishedAt: done ? svc.nowIso() : null }, { expectedVersion: run.version });
    if (done) svc.audit({ action: 'fee_run_done', name: `${run.id} issued ${run.issued} skipped ${run.skipped} differing ${run.differing}` });
    return { run: run.id, processed, done };
  };

  svc.pubRun = (r) => ({ id: r.id, termId: r.termId, unitId: r.unitId, status: r.status, issued: r.issued, skipped: r.skipped, differing: r.differing, at: r.at, finishedAt: r.finishedAt, version: r.version });

  svc.startRun = async (user, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['termId', 'unitId']);
    if (!svc.rights.holds(user, 'fees.manage')) throw svc.fail(403, 'forbidden');
    const unitId = typeof body.unitId === 'string' ? body.unitId : '';
    if (!svc.tree().byId.has(unitId) || !svc.rights.manages(user, unitId)) throw svc.fail(404, 'not_found');
    if (typeof body.termId !== 'string' || !(await svc.termById(body.termId))) throw svc.invalid({ termId: 'invalid' });
    let run;
    try {
      run = await db.saveFeeRun({ termId: body.termId, unitId, status: 'queued', cursor: '', issued: 0, skipped: 0, differing: 0, by: user.id, at: svc.nowIso(), finishedAt: null }, { expectedVersion: 0 });
    } catch (err) {
      throw svc.mapConflict(err, { '*': 'run_active' });
    }
    svc.audit({ action: 'fee_run_started', name: `${run.id} ${run.termId}` }, user);
    return { run: svc.pubRun(run) };
  };

  svc.listRuns = async (user, query) => {
    if (!svc.rights.holds(user, 'fees.manage')) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const termId = svc.termOf(query);
    const list = await db.listFeeRuns({ ...(termId ? { termId } : {}), limit: 5000, offset: 0 });
    const mine = list.filter((r) => svc.rights.manages(user, r.unitId)).reverse();
    return { items: mine.slice(offset, offset + limit).map(svc.pubRun), total: mine.length };
  };

  const runOf = async (user, id) => {
    const run = svc.idOf('run', id) ? await db.getFeeRun(id) : null;
    if (!run || !svc.rights.manages(user, run.unitId)) throw svc.fail(404, 'not_found');
    return run;
  };

  svc.runDiffs = async (user, id, query) => {
    const run = await runOf(user, id);
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listFeeRunDiffs({ runId: run.id, limit, offset }), db.countFeeRunDiffs({ runId: run.id })]);
    const names = await svc.namesOf(list.map((d) => d.studentId));
    return { items: list.map((d) => ({ ...d, student: svc.person(names.get(d.studentId)) })), total };
  };

  svc.supplement = async (user, id, userId, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['idemKey']);
    const run = await runOf(user, id);
    const { key, hash } = svc.idem(body);
    const [diff] = await db.listFeeRunDiffs({ runId: run.id, studentId: String(userId), limit: 1 });
    const student = diff ? await svc.studentOf(diff.studentId) : null;
    if (!diff || !student || !svc.rights.manages(user, student.orgUnitId)) throw svc.fail(404, 'not_found');
    svc.notOwn(user, student);
    const [credits, had, ctx] = await Promise.all([db.termCredits({ termId: run.termId, userIds: [student.id] }), db.listFeeInvoices({ studentId: student.id, termId: run.termId, kind: 'term', limit: 200 }), rulesAndItems(run.termId)]);
    const again = had.find((i) => i.idemHash && i.idemHash.endsWith(`|${key}`));
    if (again) {
      if (again.idemHash !== `${hash}|${key}`) throw svc.fail(409, 'idempotency_mismatch');
      return { invoice: svc.pubInvoice(again, true) };
    }
    const [admit] = await db.studentsForBilling({ ids: [student.id], afterId: '', limit: 1 });
    const { lines, dueOn } = linesFor({ id: student.id, orgUnitId: student.orgUnitId, admitYear: admit ? admit.admitYear : null }, credits.get(student.id), ctx.rules, ctx.items);
    const billed = new Map();
    for (const i of had.filter((x) => x.status === 'issued')) for (const l of i.lines) billed.set(l.itemId, (billed.get(l.itemId) || 0) + l.amountSatang);
    const wanted = new Map();
    for (const l of lines) wanted.set(l.itemId, (wanted.get(l.itemId) || 0) + l.amountSatang);
    const missing = [];
    for (const [itemId, amount] of wanted) {
      const gap = amount - (billed.get(itemId) || 0);
      if (gap > 0) missing.push(svc.lineOf(ctx.items.get(itemId), 1, gap));
    }
    if (!missing.length) throw svc.fail(409, 'no_difference');
    const out = await svc.issueInvoice({ studentId: student.id, unitId: student.orgUnitId, termId: run.termId, kind: 'term', dueOn: dueOf(dueOn), lines: missing.slice(0, 30),
      sourceKey: `term|${student.id}|${run.termId}|${had.length + 1}`, idemHash: `${hash}|${key}` }, user.id);
    if (out.existing && out.invoice.idemHash !== `${hash}|${key}`) throw svc.fail(409, 'no_difference');
    return { invoice: svc.pubInvoice(out.invoice, true) };
  };

  svc.manualInvoice = async (user, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['studentId', 'termId', 'lines', 'dueOn', 'idemKey']);
    const { key, hash } = svc.idem(body);
    const student = await svc.studentOf(body.studentId);
    if (!student || !svc.rights.sees(user, student)) throw svc.fail(404, 'not_found');
    if (!svc.rights.collects(user, student)) throw svc.fail(403, 'forbidden');
    svc.notOwn(user, student);
    const sourceKey = `manual|${user.id}|${key}`;
    const had = await db.getFeeInvoiceBySource(sourceKey);
    if (had) {
      if (had.idemHash !== hash) throw svc.fail(409, 'idempotency_mismatch');
      return { invoice: svc.pubInvoice(had, true), existing: true };
    }
    const fields = {};
    if (body.termId !== undefined && body.termId !== null && body.termId !== '' && !(await svc.termById(body.termId))) fields.termId = 'invalid';
    if (body.dueOn !== undefined && body.dueOn !== null && body.dueOn !== '' && (!svc.validDate(body.dueOn) || body.dueOn < svc.today())) fields.dueOn = 'invalid';
    if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 30) fields.lines = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const items = new Map((await db.listFeeItems({ ids: body.lines.map((l) => (l && typeof l.itemId === 'string' ? l.itemId : '')).filter(Boolean), limit: 200 })).map((x) => [x.id, x]));
    const lines = [];
    body.lines.forEach((l, i) => {
      const item = l && items.get(l.itemId);
      if (!item || !svc.itemFor(item, student.orgUnitId)) {
        fields[`lines.${i}.itemId`] = 'invalid';
        return;
      }
      if (!item.active) throw svc.fail(409, 'item_inactive');
      const quantity = l.quantity === undefined ? 1 : l.quantity;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) fields[`lines.${i}.quantity`] = 'invalid';
      const unit = l.unitSatang === undefined || l.unitSatang === null ? item.defaultSatang : l.unitSatang;
      if (!money.isAmount(unit) || unit <= 0) fields[`lines.${i}.unitSatang`] = 'invalid';
      else if (unit !== item.defaultSatang && !svc.rights.manages(user, student.orgUnitId)) throw svc.fail(403, 'forbidden');
      if (!fields[`lines.${i}.quantity`] && !fields[`lines.${i}.unitSatang`]) lines.push(svc.lineOf(item, quantity, unit));
    });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    let total;
    try {
      total = money.sum(lines.map((l) => l.amountSatang));
    } catch {
      throw svc.invalid({ lines: 'invalid' });
    }
    if (!money.isAmount(total) || total <= 0) throw svc.invalid({ lines: 'invalid' });
    const out = await svc.issueInvoice({ studentId: student.id, unitId: student.orgUnitId, termId: body.termId || null, kind: 'other', dueOn: body.dueOn || svc.addDays(svc.today(), svc.config().dueDays),
      lines, sourceKey, idemHash: hash }, user.id);
    return { invoice: svc.pubInvoice(out.invoice, true), existing: out.existing };
  };

  const creditState = (c) => (c ? { creditId: c.id, status: c.status, appliedSatang: c.appliedSatang } : null);

  svc.grantCredit = async ({ idemKey, studentId, termId, amountSatang, source, sourceRef, by }) => {
    if (!(await db.findUserById(studentId))) throw Object.assign(new Error('fees: unknown student'), { code: 'unknown_student' });
    const out = await db.applyFeeCredit({ idemKey, studentId, termId, amountSatang, source, sourceRef, by, at: svc.nowIso() });
    const c = out.credit;
    if (c.studentId !== studentId || c.termId !== termId || c.amountSatang !== amountSatang || c.sourceRef !== sourceRef) throw Object.assign(new Error('fees: credit key reused'), { code: 'credit_mismatch' });
    if (!out.existing) {
      svc.audit({ action: 'fee_credit_applied', name: `${c.id} ${c.status} ${c.sourceRef}` }, { id: by, name: '' });
      svc.forgetOwn(studentId);
    }
    return creditState(c);
  };

  svc.withdrawCredit = async ({ idemKey, by, reason }) => {
    const out = await db.withdrawFeeCredit({ idemKey, by, at: svc.nowIso(), reason });
    if (!out) return null;
    if (!out.existing) svc.audit({ action: 'fee_credit_withdrawn', name: `${out.credit.id} ${reason}` }, { id: by, name: '' });
    return { creditId: out.credit.id, status: 'withdrawn' };
  };

  svc.creditStatus = async (idemKey) => creditState(await db.getFeeCreditByKey(idemKey));

  svc.graduationStep = async () => {
    const cfg = svc.config();
    if (!svc.featureOn('graduation') || !cfg.graduationItemId || typeof db.listGraduationApplications !== 'function') return { skipped: 'off' };
    const item = await db.getFeeItem(cfg.graduationItemId);
    if (!item || !item.active || item.kind !== 'graduation' || item.defaultSatang <= 0) return { skipped: 'no_item' };
    let issued = 0;
    for (let offset = 0; offset < GRAD_PAGE * 200; offset += GRAD_PAGE) {
      const page = await db.listGraduationApplications({ status: 'approved', limit: GRAD_PAGE, offset });
      const keys = page.map((a) => `grad|${a.id}`);
      const had = new Set(keys.length ? (await db.listFeeInvoices({ sourceKeys: keys, kind: 'graduation', limit: GRAD_PAGE })).map((i) => i.sourceKey) : []);
      for (const a of page) {
        const sourceKey = `grad|${a.id}`;
        if (had.has(sourceKey)) continue;
        const student = await svc.studentOf(a.userId);
        if (!student) continue;
        const out = await svc.issueInvoice({ studentId: student.id, unitId: student.orgUnitId, termId: a.termId || null, kind: 'graduation', dueOn: svc.addDays(svc.today(), cfg.dueDays),
          lines: [svc.lineOf(item, 1, item.defaultSatang)], sourceKey }, 'system');
        if (!out.existing) issued += 1;
      }
      if (page.length < GRAD_PAGE) break;
    }
    return { issued };
  };
};
