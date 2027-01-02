'use strict';

const { registerType } = require('../imports');
const { HttpError } = require('../http');
const AR = require('../academics/rules');
const T = require('./types');

const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).competency;
function on(ctx) {
  try {
    return serviceOf(ctx).on();
  } catch {
    return false;
  }
}

const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const STUDENT = { key: 'student_id', required: true, type: 'text', max: 32, name: { en: 'Student ID', th: 'รหัสนักศึกษา' }, help: { en: 'The student\'s account number.', th: 'รหัสบัญชีของนักศึกษา' }, example: '64000001' };
const TYPE = { key: 'type_key', required: true, type: 'text', max: 30, name: { en: 'Test', th: 'การสอบ' }, help: { en: 'The key of the test type, for example english_exit.', th: 'รหัสประเภทการสอบ เช่น english_exit' }, example: 'english_exit' };
const TAKEN = { key: 'taken_on', required: true, type: 'date', name: { en: 'Date taken', th: 'วันที่สอบ' }, help: { en: 'The day of the test.', th: 'วันที่สอบ' }, example: '2026-03-14' };
const PARTS = [1, 2, 3, 4, 5, 6].map((n) => ({ key: `part${n}`, type: 'number', name: { en: `Part ${n}`, th: `ส่วนที่ ${n}` }, help: { en: `Score of part ${n} in the order of the test type; empty when not used.`, th: `คะแนนส่วนที่ ${n} ตามลำดับของประเภทการสอบ เว้นว่างเมื่อไม่ใช้` }, example: n <= 3 ? '60' : '' }));

registerType('competency-results', {
  feature: 'competency',
  enabled: on,
  permission: 'competency.manage',
  name: { en: 'Competency test results', th: 'ผลสอบวัดสมรรถนะ' },
  maxRows: 5000,
  columns: [STUDENT, TYPE, TAKEN, ...PARTS],
  hiddenIds: ['student_id'],
  async prepare(ctx) {
    ctx.state.types = new Map((await ctx.db.listCompetencyTypes()).map((t) => [t.key, t]));
    ctx.state.students = new Map();
    ctx.state.today = AR.today(AR.settingsOf(ctx.settings).timezone);
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const type = ctx.state.types.get(norm(typed.type_key));
    if (!type || type.active === false) return { errors: [{ column: 'type_key', code: 'unknown_reference' }] };
    const student = await svc.studentByNumber(typed.student_id, ctx.state.students);
    if (!student) return { errors: [{ column: 'student_id', code: 'unknown_reference' }] };
    if (student.id === ctx.user.id) return { errors: [{ column: 'student_id', code: 'own_request' }] };
    if (!svc.can(ctx.user, 'competency.manage', student) || !svc.importScopeOf(ctx.user, student)) return { errors: [{ column: 'student_id', code: 'out_of_scope' }] };
    if (typed.taken_on > ctx.state.today) return { errors: [{ column: 'taken_on', code: 'invalid' }] };
    const parts = {};
    const errors = [];
    type.parts.forEach((p, i) => {
      const raw = typed[`part${i + 1}`];
      if (raw === undefined || raw === null || raw === '') {
        parts[p.key] = null;
        return;
      }
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0 || v > p.max || Math.abs(Math.round(v * 100) - v * 100) > 1e-7) errors.push({ column: `part${i + 1}`, code: 'invalid' });
      else parts[p.key] = v;
    });
    for (let i = type.parts.length; i < 6; i += 1) if (typed[`part${i + 1}`] !== undefined && typed[`part${i + 1}`] !== null && typed[`part${i + 1}`] !== '') errors.push({ column: `part${i + 1}`, code: 'invalid' });
    if (errors.length) return { errors };
    if (T.totalOf(parts) === null) return { errors: [{ column: 'part1', code: 'required' }] };
    return { value: { userId: student.id, studentId: student.studentId, orgUnitId: student.orgUnitId || null, typeKey: type.key, takenOn: typed.taken_on, parts } };
  },
  checkAll(items, ctx) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      const key = `${value.userId}|${value.typeKey}|${value.takenOn}`;
      if (seen.has(key)) out.push({ line, column: 'taken_on', code: 'duplicate_in_file' });
      else if (value.takenOn > ctx.state.today) out.push({ line, column: 'taken_on', code: 'invalid' });
      seen.add(key);
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    const byType = new Map();
    for (const { value } of items) {
      if (!byType.has(value.typeKey)) byType.set(value.typeKey, []);
      byType.get(value.typeKey).push(value);
    }
    let made = 0;
    for (const [typeKey, list] of byType) {
      const students = await ctx.db.listUsers({ ids: [...new Set(list.map((v) => v.userId))], limit: list.length });
      const byId = new Map(students.map((u) => [u.id, u]));
      const byUnit = new Map();
      for (const v of list) {
        const unitId = byId.has(v.userId) ? svc.importScopeOf(ctx.user, byId.get(v.userId)) : null;
        if (!unitId) throw new HttpError(403, 'forbidden');
        if (!byUnit.has(unitId)) byUnit.set(unitId, []);
        byUnit.get(unitId).push(v);
      }
      for (const group of byUnit.values()) {
        const members = group.map((v) => byId.get(v.userId));
        const batch = await svc.importBatchFor(ctx.user, typeKey, members);
        if (!batch) throw new HttpError(403, 'forbidden');
        const cache = new Map(members.map((u) => [String(u.studentId || '').normalize('NFC').trim(), u]));
        const all = group.map((v) => ({ studentId: v.studentId, takenOn: v.takenOn, parts: v.parts }));
        await svc.fill(ctx.user, await ctx.db.getCompetencyBatch(batch.id), all, { source: 'import', cache, withRows: false });
        made += all.length;
      }
    }
    return { created: made, updated: 0 };
  },
  exportRows: (ctx) => serviceOf(ctx).exportRows(ctx.user),
});

module.exports = {};
