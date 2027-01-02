'use strict';

const { registerType } = require('../imports');
const AR = require('../academics/rules');
const ER = require('../evaluation/rules');
const R = require('../../db/admissions/rows');

const servers = new WeakMap();
const PAGE = 200;
const EXPORT_MAX = 20000;

function bind(ctx) {
  if (ctx && ctx.db) servers.set(ctx.db, ctx);
}

const serviceOf = (ictx) => {
  const server = ictx && ictx.db ? servers.get(ictx.db) : null;
  return server ? require('./rounds').forCtx(server) : null;
};
function on(ictx) {
  try {
    const svc = serviceOf(ictx);
    return Boolean(svc) && svc.on();
  } catch {
    return false;
  }
}
const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const zone = (ictx) => AR.settingsOf(ictx.settings).timezone;
const startOf = (day, tz) => (day ? ER.midnightIn(day, tz) : null);
const endOf = (day, tz) => (day ? ER.midnightIn(ER.addDays(day, 1), tz) : null);
const dayStart = (iso, tz) => (iso ? ER.dayOf(Date.parse(iso), tz) : '');
const dayEnd = (iso, tz) => (iso ? ER.dayOf(Date.parse(iso) - 1, tz) : '');

const col = (key, type, en, th, helpEn, helpTh, example, extra = {}) => ({ key, type, name: { en, th }, help: { en: helpEn, th: helpTh }, example, ...extra });
const ROUND_COLUMNS = [
  col('code', 'text', 'Round code', 'รหัสรอบ', 'Capital letters, digits, dot, dash or underscore; at most 20.', 'ตัวพิมพ์ใหญ่ ตัวเลข จุด ขีด หรือขีดล่าง ไม่เกิน 20 ตัว', 'Q2570-1', { required: true, max: 20 }),
  col('name_en', 'text', 'Name in English', 'ชื่อภาษาอังกฤษ', 'Name of the round.', 'ชื่อรอบรับสมัคร', 'Quota round 1', { max: 160, lang: 'en' }),
  col('name_th', 'text', 'Name in Thai', 'ชื่อภาษาไทย', 'Name of the round.', 'ชื่อรอบรับสมัคร', 'รอบโควตา 1', { max: 160, lang: 'th' }),
  col('kind', 'enum', 'Kind', 'ประเภท', 'quota, portfolio, exam or direct.', 'quota portfolio exam หรือ direct', 'quota', { required: true, enum: R.ROUND_KINDS }),
  col('unit', 'text', 'Unit code', 'รหัสหน่วยงาน', 'Code of the unit that runs the round.', 'รหัสหน่วยงานที่ดูแลรอบ', 'university', { required: true, max: 80 }),
  col('opens_on', 'date', 'Opens on', 'วันเปิดรับ', 'First day of applications.', 'วันแรกที่รับสมัคร', '2027-01-04'),
  col('closes_on', 'date', 'Closes on', 'วันปิดรับ', 'Last day of applications.', 'วันสุดท้ายที่รับสมัคร', '2027-01-31'),
  col('announce_on', 'date', 'Results on', 'วันประกาศผล', 'Day the results are shown.', 'วันที่ประกาศผล', '2027-02-15'),
  col('confirm_by', 'date', 'Confirm by', 'ยืนยันสิทธิ์ภายใน', 'Last day to confirm a seat.', 'วันสุดท้ายที่ยืนยันสิทธิ์', '2027-02-28'),
  col('curriculum', 'text', 'Curriculum code', 'รหัสหลักสูตร', 'Optional: a first programme of the round.', 'ไม่บังคับ: หลักสูตรแรกของรอบ', '', { max: 60 }),
  col('seats', 'int', 'Seats', 'จำนวนรับ', 'Seats of that programme, 0 to 10000.', 'จำนวนรับของหลักสูตรนั้น 0 ถึง 10000', ''),
  col('waitlist', 'int', 'Waiting list', 'สำรอง', 'Waiting list of that programme, 0 to 10000.', 'จำนวนสำรองของหลักสูตรนั้น 0 ถึง 10000', ''),
];
const PROGRAMME_COLUMNS = [
  col('round_code', 'text', 'Round code', 'รหัสรอบ', 'The round.', 'รอบรับสมัคร', 'Q2570-1'),
  col('curriculum', 'text', 'Curriculum code', 'รหัสหลักสูตร', 'The curriculum.', 'หลักสูตร', 'ENG-2565'),
  col('major', 'text', 'Major', 'วิชาเอก', 'Major or track.', 'วิชาเอกหรือแขนง', ''),
  col('level', 'text', 'Level', 'ระดับ', 'Level of study.', 'ระดับการศึกษา', 'bachelor'),
  col('program_type', 'text', 'Programme type', 'ประเภทโครงการ', 'Programme type.', 'ประเภทโครงการ', 'regular'),
  col('seats', 'int', 'Seats', 'จำนวนรับ', 'Seats.', 'จำนวนรับ', '40'),
  col('waitlist', 'int', 'Waiting list', 'สำรอง', 'Waiting list.', 'จำนวนสำรอง', '10'),
  col('min_qualification', 'text', 'Minimum qualification', 'วุฒิขั้นต่ำ', 'Lowest qualification accepted.', 'วุฒิการศึกษาขั้นต่ำ', 'highSchool'),
];
const MAP = { code: 'code', unitId: 'unit', name: 'name_en', kind: 'kind', opensAt: 'opens_on', closesAt: 'closes_on', announceAt: 'announce_on', confirmBy: 'confirm_by' };
const columnOf = (field) => MAP[field] || (/^programmes\.0\.(seats|waitlist)$/.test(field) ? field.split('.')[2] : /^programmes/.test(field) ? 'curriculum' : 'code');

async function roundsInScope(ictx, svc, query, each) {
  const scope = svc.scopeOf(ictx.user, ['admissions.manage']);
  if (scope && !scope.length) return;
  const code = query && typeof query.get === 'function' ? norm(query.get('code')).toUpperCase() : '';
  const adb = svc.adb();
  const filter = { ...(scope ? { unitIds: scope } : {}), ...(code ? { code } : {}) };
  for (let offset = 0; offset < EXPORT_MAX; offset += PAGE) {
    const list = await adb.listRounds({ ...filter, limit: PAGE, offset });
    for (const r of list) await each(r);
    if (list.length < PAGE) break;
  }
}

registerType('admission-rounds', {
  feature: 'admissions',
  enabled: on,
  permission: 'admissions.manage',
  name: { en: 'Admission rounds (drafts)', th: 'รอบรับสมัคร (ฉบับร่าง)' },
  maxRows: 300,
  columns: ROUND_COLUMNS,
  hiddenIds: ['curriculum'],
  scopeColumn: 'unit',
  unitsOf: (value) => [value.unitId],
  async prepare(ictx) {
    const tree = ictx.access.tree();
    ictx.state.units = new Map([...tree.byId.values()].filter((u) => u.active !== false).map((u) => [String(u.code || '').toLowerCase(), u.id]));
    ictx.state.curricula = new Map((await ictx.db.listCurricula({})).map((c) => [String(c.code).toUpperCase(), c]));
  },
  async parseRow(typed, ictx) {
    const svc = serviceOf(ictx);
    if (!svc) return { errors: [{ column: '', code: 'invalid' }] };
    const unitId = ictx.state.units.get(norm(typed.unit).toLowerCase());
    if (!unitId) return { errors: [{ column: 'unit', code: 'unknown_reference' }] };
    if (!svc.rights.managesUnit(ictx.user, unitId)) return { errors: [{ column: 'unit', code: 'out_of_scope' }] };
    const tz = zone(ictx);
    const curriculum = norm(typed.curriculum).toUpperCase();
    const c = curriculum ? ictx.state.curricula.get(curriculum) : null;
    if (curriculum && !c) return { errors: [{ column: 'curriculum', code: 'unknown_reference' }] };
    const given = {
      code: norm(typed.code), unitId, name: { en: norm(typed.name_en), th: norm(typed.name_th) }, kind: typed.kind,
      opensAt: startOf(typed.opens_on, tz), closesAt: endOf(typed.closes_on, tz), announceAt: startOf(typed.announce_on, tz), confirmBy: endOf(typed.confirm_by, tz),
      programmes: c ? [{ curriculumId: c.id, ...(typed.seats === null || typed.seats === undefined || typed.seats === '' ? {} : { seats: typed.seats }), ...(typed.waitlist === null || typed.waitlist === undefined || typed.waitlist === '' ? {} : { waitlist: typed.waitlist }) }] : [],
    };
    const { fields, value } = svc.readRound(given);
    if (!Object.keys(fields).length) await svc.checkReferences(value, unitId, fields);
    const errors = Object.entries(fields).map(([k, v]) => ({ column: columnOf(k), code: ['required', 'out_of_scope'].includes(v) ? v : 'invalid' }));
    if (errors.length) return { errors };
    if (await svc.adb().getRoundByCode(value.code)) return { errors: [{ column: 'code', code: 'code_taken' }] };
    return { value };
  },
  checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (seen.has(value.code)) out.push({ line, column: 'code', code: 'duplicate_in_file' });
      seen.add(value.code);
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ictx) {
    const svc = serviceOf(ictx);
    let made = 0;
    const errors = [];
    for (const { line, value } of items) {
      if (!svc.rights.managesUnit(ictx.user, value.unitId)) {
        errors.push({ line, column: 'unit', code: 'out_of_scope' });
        continue;
      }
      let saved;
      try {
        saved = await svc.adb().saveRound({
          code: value.code, unitId: value.unitId, name: value.name, kind: value.kind, opensAt: value.opensAt, closesAt: value.closesAt, announceAt: value.announceAt,
          confirmBy: value.confirmBy, status: 'draft', committeeIds: [], scoreItems: [], passScore: null, privacyNotice: { en: '', th: '' }, createdBy: ictx.user.id,
        }, { expectedVersion: 0 });
      } catch (err) {
        if (!err || err.code !== 'SCX_CONFLICT') throw err;
        errors.push({ line, column: 'code', code: 'code_taken' });
        continue;
      }
      await svc.writeParts(saved, { programmes: value.programmes });
      await svc.roundAudit('round.imported', saved, ictx.user);
      made += 1;
    }
    return { created: made, updated: 0, ...(errors.length ? { errors } : {}) };
  },
  async exportRows(ictx, query) {
    const svc = serviceOf(ictx);
    if (!svc || !svc.on()) return [];
    const tree = ictx.access.tree();
    const tz = zone(ictx);
    const curricula = new Map((await ictx.db.listCurricula({})).map((c) => [c.id, c]));
    const rows = [];
    await roundsInScope(ictx, svc, query, async (r) => {
      const [first] = await svc.adb().listProgrammes(r.id);
      const c = first ? curricula.get(first.curriculumId) : null;
      rows.push({
        code: r.code, name_en: r.name.en || '', name_th: r.name.th || '', kind: r.kind, unit: (tree.byId.get(r.unitId) || {}).code || '',
        opens_on: dayStart(r.opensAt, tz), closes_on: dayEnd(r.closesAt, tz), announce_on: dayStart(r.announceAt, tz), confirm_by: dayEnd(r.confirmBy, tz),
        curriculum: c ? c.code : '', seats: first ? first.seats : '', waitlist: first ? first.waitlist : '',
      });
    });
    return rows;
  },
});

registerType('admission-programmes', {
  feature: 'admissions',
  enabled: on,
  permission: 'admissions.manage',
  name: { en: 'Programmes of admission rounds (export)', th: 'หลักสูตรของรอบรับสมัคร (ส่งออก)' },
  columns: PROGRAMME_COLUMNS,
  parseRow: () => ({ errors: [{ column: '', code: 'export_only' }] }),
  commit: () => ({ created: 0, updated: 0 }),
  async exportRows(ictx, query) {
    const svc = serviceOf(ictx);
    if (!svc || !svc.on()) return [];
    const curricula = new Map((await ictx.db.listCurricula({})).map((c) => [c.id, c]));
    const rows = [];
    await roundsInScope(ictx, svc, query, async (r) => {
      for (const p of await svc.adb().listProgrammes(r.id)) {
        rows.push({
          round_code: r.code, curriculum: (curricula.get(p.curriculumId) || {}).code || '', major: p.majorId || '', level: p.level || '', program_type: p.programType || '',
          seats: p.seats, waitlist: p.waitlist, min_qualification: p.minQualification || '',
        });
      }
    });
    return rows;
  },
});

module.exports = { bind };
