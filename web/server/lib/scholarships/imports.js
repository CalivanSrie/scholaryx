'use strict';

const crypto = require('node:crypto');
const { registerType } = require('../imports');
const money = require('../money');
const R = require('./rules');
const ER = require('../evaluation/rules');

const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).scholarships;
function on(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const PAGE = 500;
const EXPORT_MAX = 50000;

const col = (key, type, en, th, helpEn, helpTh, example, extra = {}) => ({ key, type, name: { en, th }, help: { en: helpEn, th: helpTh }, example, ...extra });
const CALL_COLUMNS = [
  col('code', 'text', 'Code', 'รหัสทุน', 'Capital letters, digits, dot, dash or underscore.', 'ตัวพิมพ์ใหญ่ ตัวเลข จุด ขีด หรือขีดล่าง', 'SCH-2569-01', { required: true, max: 20 }),
  col('name_en', 'text', 'Name in English', 'ชื่อภาษาอังกฤษ', 'Name of the scholarship.', 'ชื่อทุน', 'Merit scholarship', { max: 160, lang: 'en' }),
  col('name_th', 'text', 'Name in Thai', 'ชื่อภาษาไทย', 'Name of the scholarship.', 'ชื่อทุน', 'ทุนเรียนดี', { max: 160, lang: 'th' }),
  col('sponsor', 'text', 'Sponsor', 'ผู้ให้ทุน', 'Who gives the scholarship.', 'ผู้ให้ทุน', 'Alumni association', { max: 160 }),
  col('kind', 'enum', 'Kind', 'ประเภท', 'tuition (credited to the term fees), grant or other.', 'tuition (หักค่าธรรมเนียมภาค) grant หรือ other', 'grant', { required: true, enum: R.KINDS }),
  col('amount', 'text', 'Amount per award', 'จำนวนเงินต่อทุน', 'Plain number with at most two decimals, for example 5000.00.', 'ตัวเลข ทศนิยมไม่เกินสองตำแหน่ง เช่น 5000.00', '5000.00', { required: true, max: 40 }),
  col('awards', 'int', 'Number of awards', 'จำนวนทุน', 'How many awards, 1 to 10000.', 'จำนวนทุน 1 ถึง 10000', '5', { required: true }),
  col('opens_on', 'date', 'Opens on', 'วันเปิดรับ', 'First day of applications.', 'วันแรกที่รับสมัคร', '2027-01-04', { required: true }),
  col('closes_on', 'date', 'Closes on', 'วันปิดรับ', 'Last day of applications.', 'วันสุดท้ายที่รับสมัคร', '2027-01-31', { required: true }),
  col('term', 'text', 'Term', 'ภาคการศึกษา', 'Term id such as 2569-1; required for tuition.', 'รหัสภาค เช่น 2569-1 ต้องมีสำหรับ tuition', '', { max: 20 }),
  col('unit', 'text', 'Unit code', 'รหัสหน่วยงาน', 'Code of the unit that runs the call.', 'รหัสหน่วยงานที่ดูแลทุน', 'university', { required: true, max: 80 }),
];

registerType('scholarship-calls', {
  feature: 'scholarships',
  enabled: on,
  permission: 'scholarships.manage',
  name: { en: 'Scholarship calls (drafts)', th: 'ประกาศทุน (ฉบับร่าง)' },
  maxRows: 2000,
  columns: CALL_COLUMNS,
  scopeColumn: 'unit',
  unitsOf: (value) => [value.unitId],
  async prepare(ctx) {
    const tree = ctx.access.tree();
    ctx.state.units = new Map([...tree.byId.values()].filter((u) => u.active !== false).map((u) => [String(u.code || '').toLowerCase(), u.id]));
    ctx.state.terms = new Set(typeof ctx.db.listTerms === 'function' ? (await ctx.db.listTerms()).map((t) => t.id) : []);
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const unitId = ctx.state.units.get(norm(typed.unit).toLowerCase());
    if (!unitId) return { errors: [{ column: 'unit', code: 'unknown_reference' }] };
    if (!svc.rights.managesUnit(ctx.user, unitId)) return { errors: [{ column: 'unit', code: 'out_of_scope' }] };
    const amountSatang = money.parse(String(typed.amount == null ? '' : typed.amount).normalize('NFC').trim());
    if (amountSatang === null || amountSatang <= 0) return { errors: [{ column: 'amount', code: 'invalid' }] };
    const termId = norm(typed.term) || null;
    if (termId && !ctx.state.terms.has(termId)) return { errors: [{ column: 'term', code: 'unknown_reference' }] };
    const { fields, call } = R.readCall({
      code: norm(typed.code), name: { en: norm(typed.name_en), th: norm(typed.name_th) }, sponsor: norm(typed.sponsor), kind: typed.kind, amountSatang, awards: typed.awards,
      opensOn: typed.opens_on, closesOn: typed.closes_on, termId, unitId, minReviews: svc.config().minReviews,
    }, { tree: ctx.access.tree(), currency: svc.currency() });
    const map = { code: 'code', name: 'name_en', kind: 'kind', amountSatang: 'amount', awards: 'awards', opensOn: 'opens_on', closesOn: 'closes_on', termId: 'term' };
    const errors = Object.keys(fields).map((k) => ({ column: map[k] || 'code', code: fields[k] === 'required' ? 'required' : 'invalid' }));
    if (errors.length) return { errors };
    if ((await ctx.db.countScholarshipCalls({ code: call.code }))) return { errors: [{ column: 'code', code: 'code_taken' }] };
    return { value: call };
  },
  checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (seen.has(value.code.toLowerCase())) out.push({ line, column: 'code', code: 'duplicate_in_file' });
      seen.add(value.code.toLowerCase());
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    let made = 0;
    const errors = [];
    for (const { line, value } of items) {
      if (!svc.rights.managesUnit(ctx.user, value.unitId)) {
        errors.push({ line, column: 'unit', code: 'out_of_scope' });
        continue;
      }
      try {
        const saved = await ctx.db.saveScholarshipCall({
          ...value, id: `sc_${crypto.randomUUID()}`, status: 'draft', createdBy: ctx.user.id, createdAt: new Date().toISOString(), updatedBy: ctx.user.id,
        }, { expectedVersion: 0 });
        svc.audit({ action: 'scholarship_call_saved', name: `${saved.id} ${saved.code}` }, ctx.user);
        made += 1;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        errors.push({ line, column: 'code', code: 'code_taken' });
      }
    }
    return { created: made, updated: 0, ...(errors.length ? { errors } : {}) };
  },
  async exportRows(ctx) {
    const svc = serviceOf(ctx);
    const scope = svc.scopeOf(ctx.user, ['scholarships.manage']);
    if (scope && !scope.length) return [];
    const tree = ctx.access.tree();
    const rows = [];
    for (let offset = 0; offset < EXPORT_MAX; offset += PAGE) {
      const list = await ctx.db.listScholarshipCalls({ ...(scope ? { unitIds: scope } : {}), limit: PAGE, offset });
      for (const c of list) {
        rows.push({
          code: c.code, name_en: c.name.en || '', name_th: c.name.th || '', sponsor: c.sponsor, kind: c.kind, amount: money.plain(c.amountSatang), awards: c.awards,
          opens_on: c.opensOn, closes_on: c.closesOn, term: c.termId || '', unit: (tree.byId.get(c.unitId) || {}).code || '',
        });
      }
      if (list.length < PAGE) break;
    }
    return rows;
  },
});

registerType('scholarship-applications', {
  feature: 'scholarships',
  enabled: on,
  permission: 'scholarships.manage',
  name: { en: 'Scholarship applications (export)', th: 'ใบสมัครทุน (ส่งออก)' },
  columns: [
    col('call_code', 'text', 'Scholarship code', 'รหัสทุน', 'The call.', 'ประกาศทุน', 'SCH-2569-01'),
    col('student_number', 'text', 'Student ID', 'รหัสนักศึกษา', 'The applicant.', 'ผู้สมัคร', '64000001'),
    col('status', 'text', 'Status', 'สถานะ', 'Status of the application.', 'สถานะใบสมัคร', 'submitted'),
    col('submitted_on', 'date', 'Submitted on', 'วันที่ส่ง', 'Day sent.', 'วันที่ส่ง', '2027-01-10'),
    col('reviews', 'int', 'Scores', 'จำนวนคะแนน', 'How many committee scores.', 'จำนวนกรรมการที่ให้คะแนน', '2'),
    col('mean_score', 'number', 'Mean score', 'คะแนนเฉลี่ย', 'Mean of the scores.', 'คะแนนเฉลี่ย', '78.5'),
    col('result', 'text', 'Result', 'ผล', 'awarded, not_awarded or empty.', 'awarded not_awarded หรือว่าง', ''),
  ],
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ctx) {
    const svc = serviceOf(ctx);
    const scope = svc.scopeOf(ctx.user, ['scholarships.manage']);
    if (scope && !scope.length) return [];
    const rows = [];
    for (let from = 0; from < EXPORT_MAX && rows.length < EXPORT_MAX; from += 2000) {
      const calls = await ctx.db.listScholarshipCalls({ ...(scope ? { unitIds: scope } : {}), limit: 2000, offset: from });
      if (calls.length) await exportCalls(ctx, svc, new Map(calls.map((c) => [c.id, c])), rows);
      if (calls.length < 2000) break;
    }
    return rows.slice(0, EXPORT_MAX);
  },
});

async function exportCalls(ctx, svc, byId, rows) {
  for (let offset = 0; offset < EXPORT_MAX && rows.length < EXPORT_MAX; offset += PAGE) {
    const list = await ctx.db.listScholarshipApplications({ callIds: [...byId.keys()], status: ['submitted', 'returned', 'awarded', 'not_awarded', 'withdrawn'], limit: PAGE, offset });
    const users = await svc.namesOf(list.map((a) => a.studentId));
    for (const a of list) {
      if (a.studentId === ctx.user.id) continue;
      const mean = a.reviews.length ? Math.round((a.reviews.reduce((s, r) => s + r.score, 0) * 100) / a.reviews.length) / 100 : '';
      rows.push({
        call_code: byId.get(a.callId).code, student_number: (users.get(a.studentId) || {}).studentId || '', status: a.status, submitted_on: a.submittedAt ? ER.dayOf(Date.parse(a.submittedAt), svc.timezone()) : '',
        reviews: a.reviews.length, mean_score: mean, result: ['awarded', 'not_awarded'].includes(a.status) ? a.status : '',
      });
    }
    if (list.length < PAGE) break;
  }
}

module.exports = {};
