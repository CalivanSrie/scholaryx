// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { latestAnswers } = require('../form-fields');
const signing = require('../signing');

const PEOPLE = 60;
const L = {
  term: { en: 'Term', th: 'ภาคเรียน' },
  course: { en: 'Course', th: 'รายวิชา' },
  reason: { en: 'Reason', th: 'เหตุผล' },
  kind: { en: 'Kind', th: 'ประเภท' },
  dates: { en: 'Dates', th: 'วันที่' },
  students: { en: 'Students', th: 'จำนวนนักศึกษา' },
  invoice: { en: 'Invoice', th: 'ใบแจ้งหนี้' },
  amount: { en: 'Amount', th: 'จำนวนเงิน' },
  files: { en: 'Files', th: 'ไฟล์แนบ' },
  title: { en: 'Title', th: 'ชื่อเรื่อง' },
};

const row = (label, ...values) => ({ label, values });
const both = (t) => ({ en: (t && (t.en || t.th)) || '', th: (t && (t.th || t.en)) || '' });
const each = (langs) => ({ text: { en: langs('en'), th: langs('th') } });
const said = (parts) => parts.filter(Boolean).join(' · ');
const span = (from, to) => (from ? { date: from, ...(to && to !== from ? { to } : {}) } : null);
const money = (satang, currency = 'THB') => ({ satang, currency });
const idIn = (c, key) => {
  const v = (c.payload || {})[key];
  return typeof v === 'string' ? v : '';
};
const missing = () => null;

function reader(db) {
  const seen = new Map();
  const once = (kind, id, get) => {
    const key = `${kind}|${id}`;
    if (!seen.has(key)) seen.set(key, id ? get() : null);
    return seen.get(key);
  };
  const course = (code) => once('course', code, () => db.getCourse(code));
  const section = (id) => once('section', id, () => db.getSection(id));
  const user = (id) => once('user', id, () => db.findUserById(id));
  const terms = () => once('terms', 'all', () => db.listTerms());
  const termName = async (id) => {
    const t = (await terms()).find((x) => x.id === id);
    return t && t.name ? { text: both(t.name) } : { text: id };
  };
  const courseText = async (code, sectionNo, lang) => {
    const name = both(((await course(code)) || {}).name)[lang];
    return said([[code, name].filter(Boolean).join(' '), sectionNo ? (lang === 'th' ? `กลุ่ม ${sectionNo}` : `section ${sectionNo}`) : '']);
  };
  const courseOf = async (code, sectionNo, more = () => []) => {
    const [en, th] = [await courseText(code, sectionNo, 'en'), await courseText(code, sectionNo, 'th')];
    return each((lang) => said([lang === 'en' ? en : th, ...more(lang)]));
  };
  const sectionText = async (id, more) => {
    const s = await section(id);
    return s ? courseOf(s.courseCode, s.section, more) : null;
  };
  const person = async (id) => {
    const u = await user(id);
    return u ? [u.studentId, u.name].filter(Boolean).join(' ') : '';
  };
  return { db, course, section, user, termName, courseOf, sectionText, person };
}

const credits = (n) => (lang) => [lang === 'th' ? `${n} หน่วยกิต` : `${n} credits`];

async function registration(c, { db }) {
  const id = idIn(c, 'requestId');
  const r = id ? await db.getRegRequest(id) : null;
  if (!r || r.caseId !== c.id) return missing();
  const get = reader(db);
  const items = [];
  for (const x of r.items.slice(0, PEOPLE)) {
    const s = await get.section(x.sectionId);
    const about = await get.courseOf(x.courseCode, s ? s.section : '', credits(x.credits));
    const who = x.userId ? await get.person(x.userId) : '';
    items.push({ word: `registration.action.${x.action}`, text: who ? each((lang) => said([about.text[lang], who])).text : about.text });
  }
  const more = r.items.length - items.length;
  if (more > 0) items.push(each((lang) => (lang === 'th' ? `และอีก ${more} รายการ` : `and ${more} more`)));
  const why = Array.isArray(r.exceptions) ? r.exceptions : [];
  return [
    row(L.term, await get.termName(r.termId)),
    row({ en: `Courses asked for (${r.items.length})`, th: `รายวิชาที่ขอ (${r.items.length})` }, ...items),
    ...(why.length ? [row({ en: 'Why the head of department is asked', th: 'เหตุที่ต้องผ่านหัวหน้าสาขา' }, ...why.map((x) => ({ word: `registration.check.${x}` })))] : []),
  ];
}

async function enrolment(c, { db }) {
  const p = c.payload || {};
  const get = reader(db);
  const s = await get.section(idIn(c, 'sectionId'));
  const why = (c.context && c.context.exceptions) || [];
  return [
    row(L.term, await get.termName(p.termId)),
    row(L.course, await get.courseOf(p.courseCode, s ? s.section : '', credits(p.credits))),
    ...(why.length ? [row({ en: 'Why the head of department is asked', th: 'เหตุที่ต้องผ่านหัวหน้าสาขา' }, ...why.map((x) => ({ word: `registration.check.${x}` })))] : []),
  ];
}

async function gradeSheet(c, { db }) {
  const get = reader(db);
  const s = await get.section(idIn(c, 'sectionId'));
  if (!s) return missing();
  const p = c.payload || {};
  const teachers = [];
  for (const id of s.teacherIds || []) teachers.push(((await get.user(id)) || {}).name || '');
  return [
    row(L.term, await get.termName(s.termId)),
    row(L.course, await get.courseOf(s.courseCode, s.section)),
    row({ en: 'Teachers', th: 'ผู้สอน' }, ...teachers),
    row(L.students, String(p.count || 0)),
    row({ en: 'Times sent', th: 'ส่งครั้งที่' }, String(p.round || 1)),
  ];
}

async function gradeChange(c, { db }) {
  const id = idIn(c, 'changeId');
  const change = id ? await db.getGradeChange(id) : null;
  if (!change || change.caseId !== c.id) return missing();
  const get = reader(db);
  const items = change.items || [];
  if (change.kind === 'appeal') {
    const grade = items[0] ? await db.getGrade(items[0].gradeId) : null;
    const s = await get.section(change.sectionId);
    return [
      ...(s ? [row(L.term, await get.termName(s.termId)), row(L.course, await get.courseOf(s.courseCode, s.section))] : []),
      row({ en: 'Grade now', th: 'เกรดปัจจุบัน' }, grade ? grade.letter : ''),
      row({ en: 'What the student asks', th: 'เหตุผลของนักศึกษา' }, change.reason),
    ];
  }
  const list = [];
  for (const x of items.slice(0, PEOPLE)) {
    const who = await get.person(x.userId);
    list.push(change.kind === 'import' ? said([who, `${x.termId} ${x.courseCode}`, x.letter]) : said([who, `${x.from} → ${x.to}`, x.reason]));
  }
  const more = items.length - list.length;
  if (more > 0) list.push(each((lang) => (lang === 'th' ? `และอีก ${more} รายการ` : `and ${more} more`)));
  if (change.kind === 'import') return [row({ en: `Results (${items.length})`, th: `ผลการเรียน (${items.length})` }, ...list)];
  const s = await get.section(change.sectionId);
  return [
    ...(s ? [row(L.term, await get.termName(s.termId)), row(L.course, await get.courseOf(s.courseCode, s.section))] : []),
    row({ en: `Grades to change (${items.length})`, th: `เกรดที่ขอแก้ (${items.length})` }, ...list),
  ];
}

const slipLink = (p) => (p.slipFileId ? { href: `/api/fees/office/payments/${encodeURIComponent(p.id)}/slip`, text: { en: 'Open the slip', th: 'เปิดดูสลิป' } } : null);

async function payment(c, { db, user }) {
  const id = idIn(c, 'paymentId');
  const p = id ? await db.getFeePayment(id) : null;
  if (!p || p.caseId !== c.id) return missing();
  const own = Boolean(user) && user.id === p.studentId;
  const by = own || p.recordedBy === 'system' || p.recordedBy === p.studentId ? '' : ((await db.findUserById(p.recordedBy)) || {}).name || '';
  return [
    row(L.amount, money(p.amountSatang, p.currency)),
    row(L.invoice, idIn(c, 'number')),
    row({ en: 'Channel', th: 'ช่องทาง' }, { word: `fees.channel.${p.channel}` }),
    row({ en: 'Paid on', th: 'วันที่ชำระ' }, { date: p.paidOn }),
    ...(p.reference && !own ? [row({ en: 'Reference', th: 'เลขอ้างอิง' }, p.reference)] : []),
    ...(p.slipFileId && !own ? [row({ en: 'Slip', th: 'หลักฐาน' }, slipLink(p))] : []),
    ...(by ? [row({ en: 'Recorded by', th: 'ผู้บันทึก' }, by)] : []),
  ];
}

async function bankFile(c, { db }) {
  const id = idIn(c, 'batchId');
  const b = id ? await db.getFeeBatch(id) : null;
  if (!b) return missing();
  const list = await db.listFeePayments({ batchId: b.id, limit: 2000 });
  const get = reader(db);
  const lines = [];
  for (const p of list.slice(0, PEOPLE)) lines.push({ text: await get.person(p.studentId), ...money(p.amountSatang, p.currency), date: p.paidOn });
  const more = list.length - lines.length;
  if (more > 0) lines.push(each((lang) => (lang === 'th' ? `และอีก ${more} รายการ` : `and ${more} more`)));
  return [
    row({ en: 'Total', th: 'ยอดรวม' }, list.length ? money(list.reduce((n, p) => n + p.amountSatang, 0), list[0].currency) : null),
    row({ en: `Payments (${list.length})`, th: `รายการชำระ (${list.length})` }, ...lines),
    row({ en: 'Imported on', th: 'นำเข้าเมื่อ' }, { date: c.createdAt }),
  ];
}

async function correction(c, { db }) {
  const p = c.payload || {};
  const target = p.kind === 'reverse_payment' ? await db.getFeePayment(p.targetId) : p.kind === 'reissue_receipt' ? await db.getFeeReceipt(p.targetId) : await db.getFeeInvoice(p.targetId);
  if (!target) return missing();
  const lines = p.replacement && Array.isArray(p.replacement.lines) ? p.replacement.lines.length : 0;
  return [
    row({ en: 'Correction', th: 'การแก้ไข' }, { word: `approvals.correction.${p.kind}` }),
    row({ en: 'Number', th: 'เลขที่' }, idIn(c, 'number')),
    row(L.amount, money(p.kind === 'cancel_invoice' ? target.totalSatang : target.amountSatang, target.currency)),
    ...(target.paidOn ? [row({ en: 'Paid on', th: 'วันที่ชำระ' }, { date: target.paidOn }), row({ en: 'Channel', th: 'ช่องทาง' }, { word: `fees.channel.${target.channel}` })] : []),
    row(L.reason, { word: `fees.correctionReason.${p.reason}` }),
    ...(lines ? [row({ en: 'New invoice', th: 'ใบแจ้งหนี้ใหม่' }, each((lang) => (lang === 'th' ? `${lines} รายการ` : `${lines} lines`)))] : []),
  ];
}

async function instalments(c, { db }) {
  const id = idIn(c, 'planId');
  const plan = id ? await db.getFeePlan(id) : null;
  if (!plan || plan.caseId !== c.id) return missing();
  const invoice = await db.getFeeInvoice(plan.invoiceId);
  const currency = invoice ? invoice.currency : 'THB';
  return [
    row(L.invoice, idIn(c, 'number')),
    row(L.amount, money(plan.parts.reduce((n, x) => n + x.amountSatang, 0), currency)),
    ...(invoice ? [row({ en: 'Invoice due on', th: 'ครบกำหนดเดิม' }, { date: invoice.dueOn })] : []),
    row({ en: `Parts (${plan.parts.length})`, th: `งวดชำระ (${plan.parts.length})` }, ...plan.parts.map((x) => ({ text: `${x.n}.`, ...money(x.amountSatang, currency), date: x.dueOn }))),
    ...(plan.reason ? [row(L.reason, { word: `fees.planReason.${plan.reason}` })] : []),
  ];
}

const absence = (service) => async (c, { db, user }) => {
  const { request: r } = await service(db).view(user, idIn(c, 'absenceId'));
  const get = reader(db);
  const mine = idIn(c, 'sectionId');
  const courses = [];
  for (const id of mine ? [mine] : r.sectionIds || []) courses.push(await get.sectionText(id));
  return [
    row(L.kind, { word: `absences.kind.${r.kind}` }),
    row(L.term, await get.termName(r.termId)),
    row(L.dates, span(r.from, r.to)),
    row(L.course, ...courses),
    row(L.reason, { word: `absences.reason.${r.reasonCode}`, ...(r.note ? { text: r.note } : {}) }),
    row(L.files, ...(r.evidenceIds || []).map((id, i) => ({ href: `/api/absences/requests/${encodeURIComponent(r.id)}/evidence/${encodeURIComponent(id)}`, text: { en: `File ${i + 1}`, th: `ไฟล์ที่ ${i + 1}` } }))),
  ];
};

async function booking(c, { db }) {
  const id = idIn(c, 'bookingId');
  const b = id ? await db.getBooking(id) : null;
  if (!b || b.caseId !== c.id) return missing();
  const r = await db.getBookingResource(b.resourceId);
  const name = r ? both(r.name) : { en: '', th: '' };
  return [
    row({ en: 'Room or equipment', th: 'ห้องหรืออุปกรณ์' }, each((lang) => [idIn(c, 'code') || (r && r.code) || '', name[lang]].filter(Boolean).join(' '))),
    row(L.dates, b.date ? { date: b.date, text: `${b.start}–${b.end}` } : span(b.fromDate, b.toDate)),
    row({ en: 'Purpose', th: 'วัตถุประสงค์' }, b.purpose),
    ...(b.attendees ? [row({ en: 'People', th: 'จำนวนผู้ใช้' }, String(b.attendees))] : []),
  ];
}

async function exams(c, { db }) {
  const id = idIn(c, 'batchId');
  const batch = id ? await db.getExamBatch(id) : null;
  if (!batch || batch.caseId !== c.id) return missing();
  const get = reader(db);
  const lines = [];
  for (const slotId of batch.slotIds.slice(0, PEOPLE)) {
    const s = await db.getExamSlot(slotId);
    if (!s) continue;
    const about = await get.sectionText(s.sectionId, () => [s.start && s.end ? `${s.start}–${s.end}` : '', (s.rooms || []).map((x) => x.room).join(', ')]);
    lines.push({ at: `${s.date || ''} ${s.start || ''}`, value: { word: s.cancel ? 'approvals.examCancel' : `exams.kind.${s.kind}`, ...(s.date ? { date: s.date } : {}), ...(about || {}) } });
  }
  lines.sort((a, b) => a.at.localeCompare(b.at));
  const more = batch.slotIds.length - PEOPLE;
  return [
    row(L.term, await get.termName(batch.termId)),
    row({ en: `Exams (${batch.slotIds.length})`, th: `รายการสอบ (${batch.slotIds.length})` }, ...lines.map((x) => x.value), ...(more > 0 ? [each((lang) => (lang === 'th' ? `และอีก ${more} รายการ` : `and ${more} more`))] : [])),
  ];
}

async function internship(c, { db }) {
  const id = idIn(c, 'internshipId');
  const i = id ? await db.getInternship(id) : null;
  if (!i || i.caseId !== c.id) return missing();
  const company = i.companyId ? await db.getInternCompany(i.companyId) : null;
  const name = company ? both(company.name) : { en: '', th: '' };
  const city = (company && company.address && company.address.city) || '';
  return [
    row({ en: 'Company', th: 'สถานประกอบการ' }, each((lang) => said([name[lang], city]))),
    row({ en: 'Position', th: 'ตำแหน่ง' }, i.role),
    row(L.kind, { word: `internships.kind.${i.kind}` }),
    row(L.term, await reader(db).termName(i.termId)),
    row(L.dates, span(i.fromDate, i.toDate)),
  ];
}

async function transfer(c, { db }) {
  const id = idIn(c, 'requestId');
  const r = id ? await db.getTransferRequest(id) : null;
  if (!r || r.caseId !== c.id) return missing();
  const get = reader(db);
  const lines = [];
  for (const x of r.items.slice(0, PEOPLE)) {
    const to = x.to ? await get.courseOf(x.to, '') : null;
    lines.push({
      word: `transfer.decision.${x.decision}`,
      text: each((lang) => said([[x.from.code, x.from.name].filter(Boolean).join(' '), credits(x.from.credits)(lang)[0], x.from.letter]) + (to ? ` → ${to.text[lang]}` : '')).text,
    });
  }
  return [
    row({ en: 'Earlier institution', th: 'สถานศึกษาเดิม' }, said([(r.institution || {}).name, (r.institution || {}).country])),
    row({ en: `Courses (${r.items.length})`, th: `รายวิชา (${r.items.length})` }, ...lines),
    ...((r.evidenceIds || []).length ? [row(L.files, String(r.evidenceIds.length))] : []),
  ];
}

async function thesis(c, { db }) {
  const id = idIn(c, 'thesisId');
  const t = id ? await db.getThesis(id) : null;
  if (!t) return missing();
  const get = reader(db);
  const advisors = [];
  for (const a of t.advisors || []) advisors.push(((await get.user(a.userId)) || {}).name || '');
  const event = idIn(c, 'eventId') ? await db.getThesisEvent(idIn(c, 'eventId')) : null;
  return [
    row(L.title, { text: both(t.title) }),
    row(L.kind, { word: `thesis.kind.${t.kind}` }),
    row({ en: 'Advisors', th: 'อาจารย์ที่ปรึกษา' }, ...advisors),
    ...(event ? [
      row({ en: 'Examination', th: 'การสอบ' }, { word: `thesis.event.${event.kind}`, ...(event.date ? { date: event.date } : {}) }),
      ...(event.result ? [row({ en: 'Result', th: 'ผลสอบ' }, { word: `thesis.result.${event.result}` })] : []),
    ] : []),
    ...(idIn(c, 'submissionId') ? [row({ en: 'Times sent', th: 'ส่งครั้งที่' }, String((c.payload || {}).round || 1))] : []),
  ];
}

const activity = (service) => async (c, { db }) => {
  const p = c.payload || {};
  const id = idIn(c, 'claimId');
  const claim = id ? await db.getActivityClaim(id) : null;
  const cat = service(db).categoryOf(p.category);
  const hours = Math.round((Number(p.minutes) || 0) / 6) / 10;
  return [
    ...(claim && claim.title ? [row(L.title, typeof claim.title === 'object' ? { text: both(claim.title) } : claim.title)] : []),
    row(L.kind, cat ? { text: both(cat.name) } : p.category),
    row(L.dates, { date: p.on }),
    row({ en: 'Hours', th: 'จำนวนชั่วโมง' }, String(hours)),
  ];
};

const inTerm = (counted = L.students) => async (c, { db }) => {
  const p = c.payload || {};
  return [row(L.term, await reader(db).termName(p.termId)), row(counted, String(p.count || 0))];
};

async function graduation(c, { db }) {
  const id = idIn(c, 'curriculumId');
  const k = id && typeof db.getCurriculum === 'function' ? await db.getCurriculum(id) : null;
  return k ? [row({ en: 'Curriculum', th: 'หลักสูตร' }, each((lang) => [k.code, both(k.name)[lang]].filter(Boolean).join(' ')))] : missing();
}

async function scholarship(c, { db }) {
  const id = idIn(c, 'callId');
  const call = id ? await db.getScholarshipCall(id) : null;
  if (!call) return missing();
  const sent = idIn(c, 'submittedOn');
  return [
    row({ en: 'Scholarship', th: 'ทุน' }, { text: call.name ? both(call.name) : call.code }),
    ...(sent ? [row({ en: 'Submitted on', th: 'วันที่ส่ง' }, { date: sent })] : []),
  ];
}

async function competency(c, { db }) {
  const p = c.payload || {};
  const type = await db.getCompetencyType(idIn(c, 'typeKey'));
  return [
    row({ en: 'Test', th: 'การสอบ' }, type ? { text: both(type.name) } : p.typeKey),
    row({ en: 'Results', th: 'จำนวนผลสอบ' }, String(p.count || 0)),
  ];
}

async function leaveSample(c) {
  const p = c.payload || {};
  return [row(L.reason, p.reason), row(L.dates, span(p.from, p.to)), row({ en: 'Days', th: 'จำนวนวัน' }, p.days)];
}

function answerOf(f, answers) {
  const a = answers[f.id];
  if (f.type === 'checkbox') return { word: a ? 'form.yes' : 'form.no' };
  if (f.type === 'select') return Number.isInteger(a) && f.options && f.options[a] ? { text: both(f.options[a]) } : null;
  if (f.type === 'date') return a ? { date: a } : null;
  return a === undefined ? null : a;
}

function issuedRow(r, item, issued, link, user) {
  const label = { en: 'Issued document', th: 'เอกสารที่ออกให้' };
  const owner = Boolean(user) && user.id === r.userId;
  const signer = !owner && Boolean(user) && (r.signers || []).some((s) => s.userId === user.id);
  if (signer) return [];
  if (issued.length) return [row(label, ...issued.map(link))];
  return owner || item.kind !== 'issued' ? [] : [{ ...row(label, { word: 'approvals.notIssued' }), warn: true }];
}

async function documentRequest(c, { db, user = null }) {
  const r = await db.getRequestById(idIn(c, 'requestId'));
  if (!r) return missing();
  const item = (await db.getItem(r.itemId)) || r.item || {};
  const files = await db.listFiles([r.id]);
  const form = latestAnswers(r.history);
  const link = (f) => ({ href: `/api/files/${encodeURIComponent(f.id)}`, text: f.name });
  const issued = files.filter((f) => f.kind === 'issued');
  return [
    ...((form && form.fields) || []).slice(0, 20).map((f) => row(both(f.label), answerOf(f, form.answers || {}))),
    row({ en: 'Files from the student', th: 'ไฟล์จากนักศึกษา' }, ...files.filter((f) => f.kind === 'student').map(link)),
    row({ en: 'Teachers asked to sign', th: 'อาจารย์ที่ขอให้ลงนาม' }, ...signing.latestPerTeacher(r.signers || []).map((s) => ({ word: `sign.state.${s.status}`, text: s.name }))),
    ...issuedRow(r, item, issued, link, user),
  ];
}

const documentFiled = async (c, { db }) => {
  const r = await db.getRequestById(idIn(c, 'requestId'));
  return r ? { at: r.createdAt, reference: r.reference } : null;
};

module.exports = {
  registration, enrolment, gradeSheet, gradeChange, payment, bankFile, correction, instalments, absence, booking, exams, internship, transfer, thesis, activity, inTerm, graduation, scholarship, competency,
  leaveSample, documentRequest, documentFiled,
};
