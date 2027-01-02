'use strict';

const { HttpError, str } = require('../http');
const { ROLES } = require('../access');
const { nameKey } = require('../teaching');
const { unitName } = require('../org');
const { createAccountRules } = require('../account-rules');
const { allAccounts } = require('../account-facts');
const { registerType } = require('./index');
const grants = require('../grants');

const FIELD_COLUMNS = { studentId: 'student_id', email: 'email', name: 'name', role: 'role', staffFaculties: 'staff_faculties', teachingFaculties: 'faculty' };
const BATCH = 8;

const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const lower = (s) => norm(s).toLowerCase();
const listOf = (s) => [...new Set(String(s || '').split(/[;|]/).map(norm).filter(Boolean))];
const sameList = (a, b) => JSON.stringify(listOf(a).map((x) => x.toLowerCase()).sort()) === JSON.stringify(listOf(b).map((x) => x.toLowerCase()).sort());

function firstFaculty(ctx, lang) {
  if (!ctx.access) return '';
  const unit = ctx.access.tree().list.find((u) => u.kind === 'faculty' && u.active !== false);
  return unit ? unitName(unit, lang) : '';
}

const columns = [
  {
    key: 'student_id', required: true, type: 'text', max: 32,
    name: { en: 'Account number', th: 'รหัสบัญชี' },
    help: { en: 'Student number or staff code: letters, digits and - (3 to 32 characters).', th: 'รหัสนักศึกษาหรือรหัสบุคลากร ใช้ตัวอักษร ตัวเลข และ - (3 ถึง 32 ตัว)' },
    example: 'S6900001',
  },
  {
    key: 'email', required: true, type: 'email', max: 254,
    name: { en: 'Email', th: 'อีเมล' },
    help: { en: 'The person\'s own email address; it signs in too and receives the invitation.', th: 'อีเมลของบุคคลนั้น ใช้เข้าสู่ระบบและรับอีเมลเชิญ' },
    example: 'somchai.j@example.edu',
  },
  {
    key: 'name', required: true, type: 'text', max: 120,
    name: { en: 'Full name', th: 'ชื่อ-นามสกุล' },
    help: { en: 'First name and last name, with a title if wanted.', th: 'ชื่อและนามสกุล ใส่คำนำหน้าได้' },
    example: (ctx, lang) => (lang === 'th' ? 'สมชาย ใจดี' : 'Somchai Jaidee'),
  },
  {
    key: 'faculty', type: 'text', max: 120,
    name: { en: 'Faculty', th: 'คณะ' },
    help: { en: 'The faculty name as in the organisation, in any of its languages. Teachers need one. A name not found is added as a new faculty only by people who manage the organisation.', th: 'ชื่อคณะตามโครงสร้างองค์กร ภาษาใดก็ได้ อาจารย์ต้องมีคณะ ชื่อที่ไม่พบจะเพิ่มเป็นคณะใหม่เฉพาะเมื่อผู้นำเข้ามีสิทธิ์จัดการโครงสร้างองค์กร' },
    example: (ctx, lang) => firstFaculty(ctx, lang),
  },
  {
    key: 'role', required: true, type: 'enum', enum: ROLES,
    name: { en: 'Role', th: 'บทบาท' },
    help: { en: 'student, teacher, staff or admin. Staff and admin need the right to grant them, and the importer\'s password again.', th: 'student (นักศึกษา), teacher (อาจารย์), staff (เจ้าหน้าที่) หรือ admin (ผู้ดูแลระบบ) บทบาทเจ้าหน้าที่และผู้ดูแลต้องมีสิทธิ์มอบและยืนยันรหัสผ่านอีกครั้ง' },
    example: 'student',
  },
  {
    key: 'staff_faculties', type: 'text', max: 2000,
    name: { en: 'Faculties handled', th: 'คณะที่ดูแล' },
    help: { en: 'Staff only: the faculties whose requests they handle, separated by ; or * for all faculties.', th: 'เฉพาะเจ้าหน้าที่: คณะที่ดูแลคำร้อง คั่นด้วย ; หรือใส่ * เพื่อดูแลทุกคณะ' },
    example: '',
  },
  {
    key: 'invite', type: 'bool',
    name: { en: 'Send invitation', th: 'ส่งอีเมลเชิญ' },
    help: { en: 'true sends an invitation email to set a password (when email is set up); false or empty makes a temporary password shown once.', th: 'true = ส่งอีเมลเชิญให้ตั้งรหัสผ่าน (เมื่อตั้งค่าอีเมลแล้ว) · false หรือว่าง = สร้างรหัสผ่านชั่วคราวแสดงครั้งเดียว' },
    example: 'false',
  },
];

function exportRow(u, rules) {
  return {
    student_id: u.studentId,
    email: u.email,
    name: u.name,
    faculty: u.faculty || '',
    role: u.role,
    staff_faculties: rules.handlesRequests(u.role) ? (Array.isArray(u.staffFaculties) ? u.staffFaculties.join('; ') : '*') : '',
    invite: '',
  };
}

function rulesOf(ctx) {
  if (!ctx.state.rules) ctx.state.rules = createAccountRules(ctx);
  return ctx.state.rules;
}

async function prepare(ctx) {
  const rules = rulesOf(ctx);
  const users = await allAccounts(ctx.db);
  const byLogin = new Map();
  const byId = new Map();
  for (const u of users) {
    byId.set(lower(u.studentId), u);
    byLogin.set(lower(u.studentId), u);
    if (u.email) byLogin.set(lower(u.email), u);
  }
  Object.assign(ctx.state, { byLogin, byId, teachers: users.filter((u) => u.role === 'teacher'), canInvite: rules.invites.ready() });
}

function isUnchanged(raw, ctx) {
  const u = ctx.state.byId.get(lower(raw.student_id));
  if (!u) return false;
  const ex = exportRow(u, rulesOf(ctx));
  return lower(raw.email) === lower(ex.email) && norm(raw.name) === norm(ex.name) && norm(raw.faculty) === norm(ex.faculty)
    && lower(raw.role) === lower(ex.role) && (norm(raw.staff_faculties) === '*' || norm(ex.staff_faculties) === '*' ? norm(raw.staff_faculties) === norm(ex.staff_faculties) : sameList(raw.staff_faculties, ex.staff_faculties));
}

function parseRow(typed, ctx) {
  const staff = norm(typed.staff_faculties);
  const body = {
    studentId: typed.student_id, email: typed.email, name: typed.name, faculty: typed.faculty, role: typed.role,
    ...(staff === '*' ? { allFaculties: true } : { staffFaculties: listOf(staff) }),
  };
  try {
    return { value: { account: rulesOf(ctx).readNew(body), invite: typed.invite === true } };
  } catch (err) {
    if (!err.fields) throw err;
    return { errors: Object.entries(err.fields).map(([field, code]) => ({ column: FIELD_COLUMNS[field] || '', code: String(code).split(':')[0] })) };
  }
}

async function checkAll(items, ctx) {
  const rules = rulesOf(ctx);
  const { byLogin, teachers, canInvite } = ctx.state;
  const ids = new Set();
  const emails = new Set();
  const names = new Set();
  const errors = [];
  const makesAdmin = ({ value }) => ctx.access.grantsAdmin(value.account.role);
  const oneAtATime = Boolean(ctx.secondAdmin) && items.some(makesAdmin) && await ctx.secondAdmin.needed(ctx.user);
  for (const item of items) {
    const { line, value: { account, invite } } = item;
    const id = lower(account.studentId);
    const email = lower(account.email);
    if (ids.has(id)) errors.push({ line, column: 'student_id', code: 'duplicate_in_file' });
    if (emails.has(email)) errors.push({ line, column: 'email', code: 'duplicate_in_file' });
    ids.add(id);
    emails.add(email);
    if (byLogin.has(id)) errors.push({ line, column: 'student_id', code: 'student_id_taken' });
    if (byLogin.has(email)) errors.push({ line, column: 'email', code: 'email_taken' });
    if (account.role === 'teacher') {
      const key = nameKey(account.name);
      if (names.has(key) || await rules.sameNameTeacher(account.name, null, teachers)) errors.push({ line, column: 'name', code: 'similar_name' });
      if (key) names.add(key);
    }
    try {
      rules.assertMayGrant(ctx.user, account);
      if (oneAtATime && makesAdmin(item)) errors.push({ line, column: 'role', code: 'second_admin_needed' });
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      errors.push({ line, column: 'role', code: err.code });
    }
    if (invite && !canInvite) errors.push({ line, column: 'invite', code: 'invite_not_available' });
  }
  return errors;
}

async function commit(items, ctx) {
  const rules = rulesOf(ctx);
  const out = { created: 0, updated: 0, invited: 0, errors: [], passwords: [], notInvited: [] };
  const session = grants.attach(ctx).session(await ctx.db.findUserById(ctx.user.id) || ctx.user);
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const secrets = await Promise.all(batch.map((x) => (x.value.invite ? null : rules.newSecret())));
    const importer = await ctx.db.findUserById(ctx.user.id);
    for (const [k, { line, value: { account, invite } }] of batch.entries()) {
      let made;
      try {
        if (invite) rules.invites.assertCanSend(ctx.user);
        await rules.assertFree(account);
        made = await rules.create(account, importer, { invite, secret: secrets[k], session });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        out.errors.push({ line, column: '', code: err.code });
        continue;
      }
      out.created += 1;
      if (!invite) {
        out.passwords.push({ studentId: account.studentId, name: account.name, temporaryPassword: made.password });
        continue;
      }
      try {
        await rules.invites.send(made.created, ctx.user);
        out.invited += 1;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        out.notInvited.push({ line, studentId: account.studentId, code: err.code });
      }
    }
  }
  out.grant = await session.finish().catch(() => ({ first: [], waiting: null, failed: true }));
  return out;
}

async function exportRows(ctx, query) {
  const role = str(query.get('role'), 10);
  const state = str(query.get('state'), 10);
  const q = str(query.get('q'), 100);
  const filter = { role: ROLES.includes(role) ? role : '', active: state === 'active' ? true : state === 'off' ? false : undefined };
  const users = q ? await ctx.db.listUsers({ ...filter, q, limit: 1000000 }) : await allAccounts(ctx.db, filter);
  const rules = rulesOf(ctx);
  return users.map((u) => exportRow(u, rules)).sort((a, b) => a.student_id.localeCompare(b.student_id));
}

registerType('accounts', {
  feature: 'accounts',
  permission: 'admin.users',
  name: { en: 'Accounts', th: 'บัญชีผู้ใช้' },
  maxRows: 5000,
  columns,
  prepare,
  isUnchanged,
  parseRow,
  checkAll,
  summarize: (values) => ({ create: values.length, invite: values.filter((v) => v.invite).length }),
  commit,
  exportRows,
});
