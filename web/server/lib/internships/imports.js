'use strict';

const { registerType } = require('../imports');

const FEATURE = 'internships';
const norm = (v) => (v === null || v === undefined ? '' : String(v)).normalize('NFC').trim();
const serviceOf = (ctx) => require('../approvals').flowFor(ctx.db).internships;
const low = (v) => norm(v).toLowerCase();

function on(ctx) {
  try {
    const svc = serviceOf(ctx);
    return svc.on() && (!ctx.user || svc.rights.managesAny(ctx.user));
  } catch {
    return false;
  }
}

function managerOf(ctx) {
  const svc = serviceOf(ctx);
  if (!svc.on()) throw svc.fail(404, 'not_found');
  if (!svc.rights.managesAny(ctx.user)) throw svc.fail(403, 'forbidden');
  return svc;
}

const text = (key, max, en, th, help, example = '', required = false) => ({ key, required, type: 'text', max, name: { en, th }, help, example });

registerType('intern-companies', {
  feature: FEATURE,
  enabled: on,
  permission: 'internships.manage',
  name: { en: 'Internship companies', th: 'สถานประกอบการฝึกงาน' },
  maxRows: 5000,
  columns: [
    text('name_en', 160, 'Name (English)', 'ชื่อ (อังกฤษ)', { en: 'The company name in English.', th: 'ชื่อสถานประกอบการภาษาอังกฤษ' }, 'Example Co., Ltd.', true),
    text('name_th', 160, 'Name (Thai)', 'ชื่อ (ไทย)', { en: 'The company name in Thai.', th: 'ชื่อสถานประกอบการภาษาไทย' }),
    text('registration_no', 40, 'Registration number', 'เลขทะเบียนนิติบุคคล', { en: 'The country\'s business registration number, if known.', th: 'เลขทะเบียนนิติบุคคลของประเทศนั้น ถ้ามี' }),
    text('country', 2, 'Country', 'ประเทศ', { en: 'The two-letter country code (ISO 3166), for example TH.', th: 'รหัสประเทศสองตัวอักษร (ISO 3166) เช่น TH' }, 'TH', true),
    text('region', 120, 'Region or province', 'ภูมิภาคหรือจังหวัด', { en: 'State, region or province.', th: 'รัฐ ภูมิภาค หรือจังหวัด' }),
    text('city', 120, 'City', 'เมืองหรืออำเภอ', { en: 'City or district.', th: 'เมืองหรืออำเภอ' }, 'Bangkok', true),
    text('postal_code', 20, 'Postal code', 'รหัสไปรษณีย์', { en: 'Postal code.', th: 'รหัสไปรษณีย์' }),
    text('line1', 120, 'Address line 1', 'ที่อยู่บรรทัด 1', { en: 'Street and number.', th: 'เลขที่และถนน' }),
    text('line2', 120, 'Address line 2', 'ที่อยู่บรรทัด 2', { en: 'Building, floor or more.', th: 'อาคาร ชั้น หรือรายละเอียดเพิ่ม' }),
    text('website', 300, 'Website', 'เว็บไซต์', { en: 'An https:// address.', th: 'ที่อยู่ที่ขึ้นต้นด้วย https://' }),
    text('contact_name', 120, 'Contact name', 'ชื่อผู้ติดต่อ', { en: 'The work contact at the company.', th: 'ผู้ติดต่อของสถานประกอบการ' }),
    { key: 'contact_email', required: false, type: 'email', max: 120, name: { en: 'Contact email', th: 'อีเมลผู้ติดต่อ' }, help: { en: 'A work email address.', th: 'อีเมลที่ใช้ทำงาน' }, example: '' },
    text('contact_phone', 20, 'Contact phone', 'โทรศัพท์ผู้ติดต่อ', { en: 'International format with the country code, for example +6621234567.', th: 'รูปแบบสากลพร้อมรหัสประเทศ เช่น +6621234567' }),
  ],
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const fields = {};
    const value = svc.readCompany({
      name: { en: typed.name_en, th: typed.name_th }, registrationNo: typed.registration_no, country: typed.country,
      address: { region: typed.region, city: typed.city, postalCode: typed.postal_code, line1: typed.line1, line2: typed.line2 }, website: typed.website || null,
      contact: { name: typed.contact_name, email: typed.contact_email, phone: typed.contact_phone },
    }, fields, 'company');
    const MAP = { 'company.name.en': 'name_en', 'company.country': 'country', 'company.address.city': 'city', 'company.website': 'website', 'company.contact.email': 'contact_email', 'company.contact.phone': 'contact_phone' };
    const errors = Object.entries(fields).map(([k, code]) => ({ column: MAP[k] || 'name_en', code: code === 'required' ? 'required' : 'invalid' }));
    return errors.length ? { errors } : { value };
  },
  async checkAll(items) {
    const seen = new Set();
    const out = [];
    for (const { line, value } of items) {
      if (!value.registrationNo) continue;
      const key = `${value.country}|${low(value.registrationNo)}`;
      if (seen.has(key)) out.push({ line, column: 'registration_no', code: 'duplicate_in_file' });
      seen.add(key);
    }
    return out;
  },
  summarize: (values) => ({ create: values.length, update: 0 }),
  async commit(items, ctx) {
    const svc = managerOf(ctx);
    let created = 0;
    let updated = 0;
    const errors = [];
    for (const { line, value } of items) {
      try {
        const same = value.registrationNo ? (await ctx.db.listInternCompanies({ country: value.country, registrationNo: value.registrationNo, status: ['active', 'inactive'], limit: 1 }))[0] || null : null;
        if (same) {
          await ctx.db.saveInternCompany({ ...same, ...value, updatedBy: ctx.user.id }, { expectedVersion: same.version });
          updated += 1;
        } else {
          await ctx.db.saveInternCompany({ ...value, status: 'active', proposedBy: null, createdBy: ctx.user.id, updatedBy: ctx.user.id }, { expectedVersion: 0 });
          created += 1;
        }
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        errors.push({ line, column: 'registration_no', code: 'registration_taken' });
      }
    }
    if (created || updated) svc.audit({ action: 'intern_company_saved', name: `import ${created}+${updated}` }, ctx.user);
    return { created, updated, errors };
  },
  async exportRows(ctx) {
    managerOf(ctx);
    const out = [];
    for (let offset = 0; offset < 20000; offset += 500) {
      const list = await ctx.db.listInternCompanies({ status: ['active', 'inactive'], limit: 500, offset });
      for (const c of list) {
        const a = c.address || {};
        const k = c.contact || {};
        out.push({
          name_en: (c.name || {}).en || '', name_th: (c.name || {}).th || '', registration_no: c.registrationNo || '', country: c.country, region: a.region || '', city: a.city || '',
          postal_code: a.postalCode || '', line1: a.line1 || '', line2: a.line2 || '', website: c.website || '', contact_name: k.name || '', contact_email: k.email || '', contact_phone: k.phone || '',
        });
      }
      if (list.length < 500) break;
    }
    return out;
  },
});

registerType('internships', {
  feature: FEATURE,
  enabled: on,
  permission: 'internships.manage',
  name: { en: 'Internships (export only)', th: 'การฝึกงาน (ส่งออกเท่านั้น)' },
  maxRows: 1,
  columns: [
    text('student_number', 32, 'Student number', 'รหัสนักศึกษา', { en: 'The student\'s number.', th: 'รหัสนักศึกษา' }),
    text('term', 40, 'Term', 'ภาคการศึกษา', { en: 'The term id.', th: 'รหัสภาคการศึกษา' }),
    text('company', 160, 'Company', 'สถานประกอบการ', { en: 'The company name.', th: 'ชื่อสถานประกอบการ' }),
    text('kind', 20, 'Kind', 'ประเภท', { en: 'internship or coop.', th: 'internship หรือ coop' }),
    { key: 'from_date', required: false, type: 'date', name: { en: 'From', th: 'ตั้งแต่' }, help: { en: 'First day.', th: 'วันแรก' }, example: '' },
    { key: 'to_date', required: false, type: 'date', name: { en: 'To', th: 'ถึง' }, help: { en: 'Last day.', th: 'วันสุดท้าย' }, example: '' },
    text('status', 20, 'Status', 'สถานะ', { en: 'The internship status.', th: 'สถานะการฝึกงาน' }),
    text('supervisor', 120, 'Supervisor', 'อาจารย์นิเทศ', { en: 'The supervisor\'s name.', th: 'ชื่ออาจารย์นิเทศ' }),
    text('result', 10, 'Result', 'ผล', { en: 'pass or fail.', th: 'pass หรือ fail' }),
  ],
  async parseRow() {
    return { errors: [{ column: 'student_number', code: 'export_only' }] };
  },
  async commit() {
    return { created: 0, updated: 0 };
  },
  async exportRows(ctx) {
    const svc = managerOf(ctx);
    const scope = svc.scopeOf(ctx.user, ['internships.manage']);
    const out = [];
    for (let offset = 0; offset < 20000; offset += 500) {
      const list = await ctx.db.listInternships({ ...(scope ? { unitIds: scope } : {}), exceptStudentId: ctx.user.id, status: ['pending', 'returned', 'approved', 'rejected', 'withdrawn', 'cancelled', 'done'], limit: 500, offset });
      const [people, cs] = await Promise.all([svc.namesOf(list.flatMap((i) => [i.studentId, i.supervisorId])), svc.companiesOf(list.map((i) => i.companyId))]);
      for (const i of list) {
        const s = people.get(i.studentId);
        const v = i.supervisorId ? people.get(i.supervisorId) : null;
        const c = cs.get(i.companyId);
        out.push({
          student_number: s ? s.studentId || '' : '', term: i.termId, company: c ? (c.name || {}).en || '' : '', kind: i.kind, from_date: i.fromDate, to_date: i.toDate, status: i.status,
          supervisor: v ? v.name || '' : '', result: i.result || '',
        });
      }
      if (list.length < 500) break;
    }
    return out;
  },
});

module.exports = { FEATURE };
