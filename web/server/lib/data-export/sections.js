'use strict';

const KEY = /^[a-z][A-Za-z0-9]{1,39}$/;
const PAGE = 200;
const MAX_PAGES = 50;
const MAX_TERMS = 40;
const sections = new Map();

function defineSection({ key, feature = null, name, ready = null, collect }) {
  if (!KEY.test(String(key))) throw new Error(`data export: bad section key "${key}"`);
  if (sections.has(key)) throw new Error(`data export: section "${key}" is already defined`);
  if (!name || typeof name.en !== 'string' || !name.en || typeof name.th !== 'string' || !name.th) throw new Error(`data export: section "${key}" needs a name in English and Thai`);
  if (typeof collect !== 'function') throw new Error(`data export: section "${key}" needs collect`);
  if (ready !== null && typeof ready !== 'function') throw new Error(`data export: section "${key}" ready must be a function`);
  sections.set(key, Object.freeze({ key, feature, name: Object.freeze({ en: name.en, th: name.th }), ready, collect }));
}

const dropSection = (key) => sections.delete(key);
const list = () => [...sections.values()];
const get = (key) => sections.get(key) || null;

const q = (o = {}) => ({ get: (k) => (o[k] === undefined || o[k] === null ? '' : String(o[k])) });
const attached = (ctx, name) => require('../approvals').attach(ctx)[name];
const own = (lib) => (ctx) => require(`../${lib}`).forCtx(ctx);
const on = (x) => Boolean(x) && typeof x.on === 'function' && x.on();

async function pages(read, base = {}) {
  const items = [];
  let total = 0;
  let first = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const out = await read(q({ ...base, limit: PAGE, offset: items.length }));
    if (!first) first = out;
    const got = Array.isArray(out && out.items) ? out.items : [];
    items.push(...got);
    total = Number(out && out.total) || items.length;
    if (!got.length || items.length >= total) break;
  }
  return { ...(first || {}), items, total };
}

async function termIdsOf(ctx, user) {
  if (typeof ctx.db.listSectionEnrollments !== 'function') return [];
  const ids = [...new Set((await ctx.db.listSectionEnrollments({ userId: user.id })).map((e) => e.termId).filter(Boolean))];
  return ids.sort().reverse().slice(0, MAX_TERMS);
}

async function perTerm(ctx, user, read) {
  const terms = [];
  for (const termId of await termIdsOf(ctx, user)) terms.push({ termId, ...(await read(termId)) });
  return { terms };
}

function service(feature, make, read) {
  return {
    feature,
    ready: (ctx) => on(make(ctx)),
    collect: async (ctx, user) => ({ json: await read(make(ctx), user, ctx) }),
  };
}

defineSection({
  key: 'account', name: { en: 'Account', th: 'บัญชีผู้ใช้' },
  collect: async (ctx, user) => {
    const u = (await ctx.db.findUserById(user.id)) || user;
    const tree = ctx.access && typeof ctx.access.tree === 'function' ? ctx.access.tree() : null;
    const unitOf = (id) => {
      const x = id && tree ? tree.byId.get(id) : null;
      return x ? { id: x.id, code: x.code || '', name: x.name || null } : (id ? { id, code: '', name: null } : null);
    };
    const passkeys = typeof ctx.db.listPasskeys === 'function' ? (await ctx.db.listPasskeys(u.id)).length : 0;
    return {
      json: {
        id: u.id, studentId: u.studentId || '', email: u.email || '', name: u.name || '', faculty: u.faculty || '', facultyEn: u.facultyEn || '', role: u.role || '', active: u.active !== false,
        lang: typeof u.lang === 'string' ? u.lang : null, createdAt: u.createdAt || null, unit: unitOf(u.orgUnitId || null),
        roles: (Array.isArray(u.roles) ? u.roles : []).map((r) => ({ roleId: r.roleId, scope: unitOf(r.scopeUnitId || null) })),
        twoFactor: Boolean(u.twoFactor && u.twoFactor.enabled), passkeys,
      },
    };
  },
});

defineSection({
  key: 'signIns', feature: 'signInStats', name: { en: 'Sign-in history', th: 'ประวัติการเข้าสู่ระบบ' },
  ready: (ctx) => typeof ctx.db.listSignIns === 'function',
  collect: async (ctx, user) => {
    const demo = ctx.siteMode === 'demo';
    const now = new Date(Date.now() + 60e3).toISOString();
    const good = await ctx.db.listSignIns(user.id, { from: '', to: now, ok: true, limit: 500 });
    const bad = await ctx.db.listSignIns(user.id, { from: '', to: now, ok: false, limit: 500 });
    const rows = [...good, ...bad].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      .map((r) => ({ at: r.at, ok: r.ok, reason: r.reason || '', method: r.method || '', ip: demo ? '' : r.ip || '', device: demo ? '' : r.device || '' }));
    return { rows, columns: ['at', 'ok', 'reason', 'method', 'ip', 'device'] };
  },
});

defineSection({
  key: 'requests', feature: ['requests', 'workflow'], name: { en: 'Requests', th: 'คำร้อง' },
  collect: async (ctx, user) => {
    const out = {};
    if (ctx.features.on('requests') && typeof ctx.db.listRequests === 'function') {
      const { withFiles } = require('../../api/requests');
      out.documentRequests = await withFiles(ctx.db, await ctx.db.listRequests(user.id, { q: '', status: '' }));
    }
    const engine = ctx.workflow;
    if (ctx.features.on('workflow') && engine && typeof engine.ready === 'function' && engine.ready() && typeof engine.mine === 'function') {
      const cases = [];
      for (let i = 0; i < MAX_PAGES; i += 1) {
        const page = await engine.mine(user, { limit: String(PAGE), offset: String(cases.length) });
        const got = Array.isArray(page && page.items) ? page.items : [];
        cases.push(...got);
        if (!got.length || cases.length >= (Number(page.total) || 0) || i === MAX_PAGES - 1) break;
      }
      out.cases = cases;
    }
    return { json: out };
  },
});

defineSection({ key: 'record', name: { en: 'Student record', th: 'ระเบียนประวัติ' }, ...service('studentRecords', (ctx) => attached(ctx, 'records'), (x, user) => x.view(user, user)) });
defineSection({
  key: 'grades', name: { en: 'Grades', th: 'ผลการเรียน' },
  ...service('grades', (ctx) => attached(ctx, 'grades'), async (x, user, ctx) => ({
    results: await require('../grades/summary').resultsFor(ctx, user, user), transcript: await x.me(user), scores: await x.myScores(user, q({})).catch(() => null),
  })),
});
defineSection({ key: 'registration', name: { en: 'Registration', th: 'การลงทะเบียนเรียน' }, ...service('registration', (ctx) => attached(ctx, 'registration'), (x, user, ctx) => perTerm(ctx, user, (termId) => x.me(user, q({ termId })))) });
defineSection({ key: 'exams', name: { en: 'Exam timetable', th: 'ตารางสอบ' }, ...service('examTimetable', (ctx) => attached(ctx, 'exams'), (x, user, ctx) => perTerm(ctx, user, (termId) => x.me(user, q({ termId })))) });
defineSection({ key: 'attendance', name: { en: 'Attendance', th: 'การเข้าเรียน' }, ...service('attendance', own('attendance'), (x, user, ctx) => perTerm(ctx, user, (termId) => x.me(user, q({ termId })))) });
defineSection({ key: 'assignments', name: { en: 'Assignments', th: 'งานที่มอบหมาย' }, ...service('assignments', own('assignments'), (x, user, ctx) => perTerm(ctx, user, (termId) => pages((p) => x.me(user, p), { termId, status: 'all' }))) });
defineSection({ key: 'advisors', name: { en: 'Advisor appointments', th: 'การนัดพบอาจารย์ที่ปรึกษา' }, ...service('advisors', own('advisors'), (x, user) => x.me(user)) });
defineSection({ key: 'feedback', name: { en: 'Feedback with your name', th: 'ข้อเสนอแนะที่ส่งในนามของท่าน' }, ...service('feedback', own('feedback'), (x, user) => pages((p) => x.me(user, p))) });
defineSection({ key: 'issues', name: { en: 'Problem reports', th: 'การแจ้งปัญหา' }, ...service('issues', own('issues'), (x, user) => pages((p) => x.me(user, p), { status: 'all' })) });
defineSection({ key: 'bookings', name: { en: 'Room and equipment bookings', th: 'การจองห้องและอุปกรณ์' }, ...service('bookings', own('bookings'), (x, user) => pages((p) => x.me(user, p), { status: 'all' })) });
defineSection({ key: 'fees', name: { en: 'Fees, payments and receipts', th: 'ค่าธรรมเนียม การชำระเงิน และใบเสร็จ' }, ...service('fees', own('fees'), (x, user) => x.me(user, q({}))) });
defineSection({ key: 'scholarships', name: { en: 'Scholarships', th: 'ทุนการศึกษา' }, ...service('scholarships', own('scholarships'), (x, user) => pages((p) => x.mine(user, p))) });
defineSection({
  key: 'activities', name: { en: 'Activities', th: 'กิจกรรม' },
  ...service('activities', own('activities'), async (x, user) => ({ upcoming: await pages((p) => x.me(user, p)), past: await pages((p) => x.me(user, p), { when: 'past' }) })),
});
defineSection({ key: 'internships', name: { en: 'Internships', th: 'การฝึกงาน' }, ...service('internships', own('internships'), (x, user) => pages((p) => x.me(user, p))) });
defineSection({ key: 'assistance', name: { en: 'Study assistance', th: 'ความช่วยเหลือด้านการเรียน' }, ...service('assistance', (ctx) => attached(ctx, 'assistance'), (x, user) => x.me(user)) });
defineSection({ key: 'absences', name: { en: 'Absence requests', th: 'การลา' }, ...service('absences', (ctx) => attached(ctx, 'absences'), (x, user) => x.me(user)) });
defineSection({ key: 'graduation', name: { en: 'Graduation', th: 'การสำเร็จการศึกษา' }, ...service('graduation', (ctx) => attached(ctx, 'graduation'), (x, user) => x.me(user, q({}))) });
defineSection({ key: 'standing', name: { en: 'Academic standing', th: 'สถานภาพทางวิชาการ' }, ...service('academicStanding', (ctx) => attached(ctx, 'standing'), (x, user) => x.me(user)) });
defineSection({ key: 'competency', name: { en: 'Competency tests', th: 'การทดสอบสมรรถนะ' }, ...service('competency', (ctx) => attached(ctx, 'competency'), (x, user) => x.me(user)) });
defineSection({ key: 'transfer', name: { en: 'Credit transfer', th: 'การเทียบโอนหน่วยกิต' }, ...service('creditTransfer', (ctx) => attached(ctx, 'transfer'), (x, user) => x.me(user)) });
defineSection({
  key: 'thesis', name: { en: 'Thesis', th: 'วิทยานิพนธ์' },
  ...service('thesis', (ctx) => attached(ctx, 'thesis'), async (x, user) => ({ thesis: await x.me(user), events: typeof x.myEvents === 'function' ? await x.myEvents(user) : null })),
});
defineSection({ key: 'integrity', name: { en: 'Academic integrity cases', th: 'กรณีความซื่อสัตย์ทางวิชาการ' }, ...service('integrity', (ctx) => attached(ctx, 'integrity'), (x, user) => x.me(user)) });
defineSection({ key: 'announcements', name: { en: 'Announcements read and acknowledged', th: 'ประกาศที่อ่านและรับทราบ' }, ...service('announcements', own('announcements'), (x, user) => pages((p) => x.mine(user, p))) });
defineSection({
  key: 'privacy', name: { en: 'Privacy notices, consents and requests', th: 'ประกาศความเป็นส่วนตัว ความยินยอม และคำขอ' },
  feature: 'privacy',
  ready: (ctx) => {
    try {
      const P = require('../privacy');
      return typeof P.forCtx === 'function' && typeof P.supported === 'function' && P.supported(ctx.db) && on(P.forCtx(ctx));
    } catch {
      return false;
    }
  },
  collect: async (ctx, user) => {
    const x = require('../privacy').forCtx(ctx);
    const call = (name) => (typeof x[name] === 'function' ? x[name](user) : null);
    return { json: { notices: await call('currentNotices'), purposes: await call('myPurposes'), history: await call('myHistory'), requests: await call('myRequests') } };
  },
});
defineSection({ key: 'views', name: { en: 'Who viewed my data', th: 'ใครดูข้อมูลของฉัน' }, ...service('accessLog', own('access-log'), (x, user) => pages((p) => x.myViews(user, p))) });
defineSection({
  key: 'calendar', name: { en: 'Calendar links', th: 'ลิงก์ปฏิทิน' },
  ...service('calendarFeeds', own('calendar'), async (x, user) => ({
    items: ((await x.list(user)).items || []).map((f) => ({ id: f.id, name: f.name, sources: f.sources, lang: f.lang, status: f.status, createdAt: f.createdAt, lastUsedAt: f.lastUsedAt || null })),
  })),
});
defineSection({
  key: 'documents', feature: 'docgen', name: { en: 'Issued documents', th: 'เอกสารที่ออกให้' },
  ready: (ctx) => Boolean(ctx.docgen) && typeof ctx.docgen.hiddenFrom === 'function' && typeof ctx.db.listIssuedDocuments === 'function',
  collect: async (ctx, user) => {
    const rows = [];
    let seen = 0;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const page = await ctx.db.listIssuedDocuments({ subjectUserId: user.id, limit: 100, offset: seen }) || [];
      seen += page.length;
      for (const d of page) {
        if (d.revokedAt || d.subjectUserId !== user.id || await ctx.docgen.hiddenFrom(d, user)) continue;
        rows.push({ id: d.id, code: d.code, templateKey: d.templateKey, title: d.title || null, lang: d.lang || '', issuedAt: d.issuedAt || d.createdAt || null });
      }
      if (!page.length) break;
    }
    return { json: { items: rows } };
  },
});

module.exports = { defineSection, dropSection, list, get, q, pages };
