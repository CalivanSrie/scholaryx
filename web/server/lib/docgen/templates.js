'use strict';

const KEY = /^[a-z][a-z0-9_.-]{1,39}$/;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,29}$/;
const APPROVALS = ['none', 'registrar'];
const KINDS = ['letter', 'certificate', 'transcript', 'receipt', 'other'];
const BLOCK_TYPES = ['heading', 'paragraph', 'fields', 'table', 'signature', 'qr', 'spacer', 'image'];
const FIELD_TYPES = ['text', 'date', 'number'];
const ALIGNS = ['left', 'center', 'right'];
const LANGS = require('../languages').codes();
const BUILT_IN_PLACEHOLDERS = [
  'subject.name', 'subject.studentId', 'subject.faculty', 'issue.date', 'issue.code', 'issue.verifyUrl', 'institution.name',
];
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]{1,80})\s*\}\}/g;
const MAX_BLOCKS = 60;
const MAX_TEXT = 4000;
const MAX_FIELDS = 20;
const MAX_STATIC_ROWS = 200;
const MAX_COLUMNS = 12;

class TemplateError extends Error {
  constructor(code, field, detail) {
    super(code);
    this.code = code;
    this.field = field;
    this.detail = detail;
  }
}

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function cleanText(value, max = MAX_TEXT) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new TemplateError('invalid_fields', 'text');
  return String(value).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, '').slice(0, max);
}

const cleanLine = (value, max) => cleanText(value, max).replace(/\n+/g, ' ').trim();

function pickAlign(v, fallback) {
  return ALIGNS.includes(v) ? v : fallback;
}

function cleanNumber(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 10) / 10)) : fallback;
}

function cleanBlock(b, path) {
  if (!isObj(b) || !BLOCK_TYPES.includes(b.type)) throw new TemplateError('invalid_fields', `${path}.type`);
  switch (b.type) {
    case 'heading':
      return { type: 'heading', text: cleanLine(b.text, 300), level: b.level === 2 ? 2 : 1, align: pickAlign(b.align, 'center') };
    case 'paragraph':
      return { type: 'paragraph', text: cleanText(b.text), align: pickAlign(b.align, 'left') };
    case 'fields': {
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (rows.length > 40) throw new TemplateError('invalid_fields', `${path}.rows`);
      return { type: 'fields', rows: rows.map((r) => ({ label: cleanLine(isObj(r) ? r.label : '', 200), value: cleanText(isObj(r) ? r.value : '', 1000) })) };
    }
    case 'table': {
      const columns = Array.isArray(b.columns) ? b.columns : [];
      if (!columns.length || columns.length > MAX_COLUMNS) throw new TemplateError('invalid_fields', `${path}.columns`);
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (rows.length > MAX_STATIC_ROWS) throw new TemplateError('invalid_fields', `${path}.rows`);
      const source = typeof b.source === 'string' && b.source ? cleanLine(b.source, 80) : '';
      return {
        type: 'table',
        columns: columns.map((c) => ({ label: cleanLine(isObj(c) ? c.label : c, 200), width: cleanNumber(isObj(c) ? c.width : 1, 0.2, 10, 1), align: pickAlign(isObj(c) ? c.align : '', 'left') })),
        rows: rows.map((r) => (Array.isArray(r) ? r : []).slice(0, columns.length).map((v) => cleanText(v, 500))),
        ...(source ? { source } : {}),
      };
    }
    case 'signature':
      return { type: 'signature', name: cleanLine(b.name, 200), title: cleanLine(b.title, 300), align: pickAlign(b.align, 'right') };
    case 'qr':
      return { type: 'qr', text: cleanText(b.text, 500), size: cleanNumber(b.size, 14, 50, 24), align: pickAlign(b.align, 'left') };
    case 'spacer':
      return { type: 'spacer', size: cleanNumber(b.size, 0, 80, 6) };
    case 'image':
      return { type: 'image', source: 'logo', width: cleanNumber(b.width, 5, 120, 25), align: pickAlign(b.align, 'center') };
    default:
      throw new TemplateError('invalid_fields', `${path}.type`);
  }
}

function textsOf(block) {
  if (block.type === 'heading' || block.type === 'paragraph' || block.type === 'qr') return [block.text];
  if (block.type === 'fields') return block.rows.flatMap((r) => [r.label, r.value]);
  if (block.type === 'table') return [...block.columns.map((c) => c.label), ...block.rows.flat()];
  if (block.type === 'signature') return [block.name, block.title];
  return [];
}

function placeholdersIn(text) {
  const out = [];
  for (const m of String(text || '').matchAll(PLACEHOLDER)) out.push(m[1]);
  return out;
}

function knownNames(template, sources) {
  return new Set([...BUILT_IN_PLACEHOLDERS, ...template.fields.map((f) => `field.${f.key}`), ...sources]);
}

function cleanTemplate(input, { key, sources = [], tableSources = [], required = 'en' } = {}) {
  if (!isObj(input)) throw new TemplateError('invalid_fields', 'template');
  const k = key || input.key;
  if (typeof k !== 'string' || !KEY.test(k)) throw new TemplateError('invalid_fields', 'key');
  const name = { en: cleanLine(isObj(input.name) ? input.name.en : '', 120), th: cleanLine(isObj(input.name) ? input.name.th : '', 120) };
  if (required ? !name[required] : !name.en && !name.th) throw new TemplateError('invalid_fields', `name.${required || 'en'}`);
  const kind = KINDS.includes(input.kind) ? input.kind : 'other';
  const pg = isObj(input.page) ? input.page : {};
  const mg = isObj(pg.margins) ? pg.margins : {};
  const page = {
    size: 'A4',
    orientation: pg.orientation === 'landscape' ? 'landscape' : 'portrait',
    margins: Object.fromEntries(['top', 'right', 'bottom', 'left'].map((s) => [s, cleanNumber(mg[s], 5, 60, 20)])),
  };
  const rawFields = Array.isArray(input.fields) ? input.fields : [];
  if (rawFields.length > MAX_FIELDS) throw new TemplateError('invalid_fields', 'fields');
  const fields = [];
  rawFields.forEach((f, i) => {
    if (!isObj(f) || typeof f.key !== 'string' || !FIELD_KEY.test(f.key) || fields.some((x) => x.key === f.key)) throw new TemplateError('invalid_fields', `fields.${i}.key`);
    const fname = { en: cleanLine(isObj(f.name) ? f.name.en : '', 120), th: cleanLine(isObj(f.name) ? f.name.th : '', 120) };
    if (required ? !fname[required] : !fname.en && !fname.th) throw new TemplateError('invalid_fields', `fields.${i}.name`);
    fields.push({ key: f.key, name: fname, type: FIELD_TYPES.includes(f.type) ? f.type : 'text', required: f.required === true });
  });
  const body = {};
  const rawBody = isObj(input.body) ? input.body : {};
  for (const lang of LANGS) {
    const list = Array.isArray(rawBody[lang]) ? rawBody[lang] : [];
    if (list.length > MAX_BLOCKS) throw new TemplateError('invalid_fields', `body.${lang}`);
    body[lang] = list.map((b, i) => cleanBlock(b, `body.${lang}.${i}`));
  }
  if (!body.en.length && !body.th.length) throw new TemplateError('invalid_fields', 'body');
  if (required && !body[required].length) throw new TemplateError('invalid_fields', `body.${required}`);
  const template = { key: k, name, kind, page, body, fields, approval: input.approval === 'none' ? 'none' : 'registrar' };
  const known = knownNames(template, sources);
  const unknown = new Set();
  for (const lang of LANGS) {
    body[lang].forEach((block) => {
      for (const text of textsOf(block)) for (const p of placeholdersIn(text)) if (!known.has(p)) unknown.add(p);
      if (block.type === 'table' && block.source && !tableSources.includes(block.source)) unknown.add(block.source);
    });
  }
  if (unknown.size) throw new TemplateError('unknown_placeholder', 'body', [...unknown].slice(0, 20));
  return template;
}

function fill(text, values) {
  return String(text || '').replace(PLACEHOLDER, (_, name) => {
    const v = values[name];
    return v === undefined || v === null ? '' : String(v);
  });
}

function resolveBlocks(blocks, values, tables = {}) {
  return blocks.map((b) => {
    switch (b.type) {
      case 'heading':
      case 'paragraph':
        return { ...b, text: fill(b.text, values) };
      case 'qr':
        return { ...b, text: fill(b.text, values) };
      case 'fields':
        return { ...b, rows: b.rows.map((r) => ({ label: fill(r.label, values), value: fill(r.value, values) })).filter((r) => r.value.trim()) };
      case 'signature':
        return { ...b, name: fill(b.name, values), title: fill(b.title, values) };
      case 'table': {
        const from = b.source ? tables[b.source] : null;
        const rows = from && Array.isArray(from.rows) ? from.rows : b.rows.map((r) => r.map((c) => fill(c, values)));
        return { type: 'table', columns: b.columns.map((c) => ({ ...c, label: fill(c.label, values) })), rows: rows.map((r) => (Array.isArray(r) ? r : []).map((c) => cleanText(c === undefined || c === null ? '' : String(c), 500))) };
      }
      default:
        return { ...b };
    }
  });
}

const STUDENT_STATUS = {
  key: 'student_status',
  name: { en: 'Student status certificate', th: 'หนังสือรับรองการเป็นนักศึกษา' },
  kind: 'certificate',
  approval: 'none',
  page: { size: 'A4', orientation: 'portrait', margins: { top: 22, right: 22, bottom: 20, left: 25 } },
  fields: [{ key: 'purpose', name: { en: 'Purpose', th: 'เพื่อใช้ประกอบ' }, type: 'text', required: false }],
  body: {
    en: [
      { type: 'image', source: 'logo', width: 22, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'Student Status Certificate', level: 1, align: 'center' },
      { type: 'paragraph', text: 'No. {{issue.code}}', align: 'right' },
      { type: 'spacer', size: 4 },
      { type: 'paragraph', text: 'This is to certify that {{subject.name}}, student ID {{subject.studentId}}, is a student of {{subject.faculty}}, {{institution.name}}, as of the date of this certificate.', align: 'left' },
      { type: 'fields', rows: [{ label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Faculty', value: '{{subject.faculty}}' }, { label: 'Purpose', value: '{{field.purpose}}' }] },
      { type: 'paragraph', text: 'Issued on {{issue.date}}.', align: 'left' },
      { type: 'signature', name: '', title: 'Registrar', align: 'right' },
      { type: 'spacer', size: 6 },
      { type: 'qr', text: 'Check this certificate at {{issue.verifyUrl}} with code {{issue.code}}', size: 24, align: 'left' },
    ],
    th: [
      { type: 'image', source: 'logo', width: 22, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'หนังสือรับรองการเป็นนักศึกษา', level: 1, align: 'center' },
      { type: 'paragraph', text: 'เลขที่ {{issue.code}}', align: 'right' },
      { type: 'spacer', size: 4 },
      { type: 'paragraph', text: 'หนังสือฉบับนี้ให้ไว้เพื่อรับรองว่า {{subject.name}} รหัสนักศึกษา {{subject.studentId}} เป็นนักศึกษาของ{{subject.faculty}} {{institution.name}} ณ วันที่ออกหนังสือนี้', align: 'left' },
      { type: 'fields', rows: [{ label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'คณะ', value: '{{subject.faculty}}' }, { label: 'เพื่อใช้ประกอบ', value: '{{field.purpose}}' }] },
      { type: 'paragraph', text: 'ให้ไว้ ณ วันที่ {{issue.date}}', align: 'left' },
      { type: 'signature', name: '', title: 'นายทะเบียน', align: 'right' },
      { type: 'spacer', size: 6 },
      { type: 'qr', text: 'ตรวจสอบหนังสือฉบับนี้ได้ที่ {{issue.verifyUrl}} รหัส {{issue.code}}', size: 24, align: 'left' },
    ],
  },
};

const TRANSCRIPT_PAGE = { size: 'A4', orientation: 'portrait', margins: { top: 16, right: 15, bottom: 16, left: 18 } };
const TRANSCRIPT_COLUMNS = {
  en: [{ label: 'Code', width: 1.5, align: 'left' }, { label: 'Course', width: 5.2, align: 'left' }, { label: 'Credits', width: 1.4, align: 'center' }, { label: 'Grade', width: 1.1, align: 'center' }],
  th: [{ label: 'รหัสวิชา', width: 1.5, align: 'left' }, { label: 'ชื่อรายวิชา', width: 5.2, align: 'left' }, { label: 'หน่วยกิต', width: 1.4, align: 'center' }, { label: 'เกรด', width: 1.1, align: 'center' }],
};
const TRANSCRIPT_FIELDS = {
  en: [{ label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Faculty', value: '{{subject.faculty}}' }, { label: 'Cumulative GPA (GPAX)', value: '{{grades.gpax}}' }, { label: 'Credits earned', value: '{{grades.credits_earned}}' }, { label: 'Results as of', value: '{{grades.as_of}}' }],
  th: [{ label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'คณะ', value: '{{subject.faculty}}' }, { label: 'คะแนนเฉลี่ยสะสม (GPAX)', value: '{{grades.gpax}}' }, { label: 'หน่วยกิตที่ได้', value: '{{grades.credits_earned}}' }, { label: 'ผลการเรียน ณ วันที่', value: '{{grades.as_of}}' }],
};
const transcriptTable = (lang) => ({ type: 'table', columns: TRANSCRIPT_COLUMNS[lang], rows: [], source: 'grades.table' });

const TRANSCRIPT_OFFICIAL = {
  key: 'transcript_official',
  name: { en: 'Transcript of records', th: 'ใบแสดงผลการเรียน' },
  kind: 'transcript',
  approval: 'registrar',
  feature: 'grades',
  page: TRANSCRIPT_PAGE,
  fields: [],
  body: {
    en: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'Transcript of Records', level: 1, align: 'center' },
      { type: 'paragraph', text: 'No. {{issue.code}}', align: 'right' },
      { type: 'fields', rows: TRANSCRIPT_FIELDS.en },
      transcriptTable('en'),
      { type: 'paragraph', text: 'Grade point averages are truncated, never rounded. A grade in brackets was replaced by a later attempt.', align: 'left' },
      { type: 'paragraph', text: 'Issued on {{issue.date}}.', align: 'left' },
      { type: 'signature', name: '', title: 'Registrar', align: 'right' },
      { type: 'qr', text: 'Check this transcript at {{issue.verifyUrl}} with code {{issue.code}}', size: 22, align: 'left' },
    ],
    th: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'ใบแสดงผลการเรียน', level: 1, align: 'center' },
      { type: 'paragraph', text: 'เลขที่ {{issue.code}}', align: 'right' },
      { type: 'fields', rows: TRANSCRIPT_FIELDS.th },
      transcriptTable('th'),
      { type: 'paragraph', text: 'คะแนนเฉลี่ยตัดทศนิยม ไม่ปัดเศษ · เกรดในวงเล็บคือครั้งที่ถูกแทนด้วยการเรียนครั้งหลัง', align: 'left' },
      { type: 'paragraph', text: 'ให้ไว้ ณ วันที่ {{issue.date}}', align: 'left' },
      { type: 'signature', name: '', title: 'นายทะเบียน', align: 'right' },
      { type: 'qr', text: 'ตรวจสอบใบแสดงผลการเรียนฉบับนี้ได้ที่ {{issue.verifyUrl}} รหัส {{issue.code}}', size: 22, align: 'left' },
    ],
  },
};

const TRANSCRIPT_UNOFFICIAL = {
  key: 'transcript_unofficial',
  name: { en: 'Unofficial transcript', th: 'ใบแสดงผลการเรียน (ฉบับไม่เป็นทางการ)' },
  kind: 'transcript',
  approval: 'none',
  feature: 'grades',
  page: TRANSCRIPT_PAGE,
  fields: [],
  body: {
    en: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'UNOFFICIAL TRANSCRIPT', level: 1, align: 'center' },
      { type: 'paragraph', text: 'For information only. This copy has no check code and is not an official record.', align: 'center' },
      { type: 'fields', rows: TRANSCRIPT_FIELDS.en },
      transcriptTable('en'),
      { type: 'paragraph', text: 'Grade point averages are truncated, never rounded. A grade in brackets was replaced by a later attempt. -LOCK- means the result is held until the course evaluation is done; it is not counted above.', align: 'left' },
      { type: 'paragraph', text: 'Printed on {{issue.date}}.', align: 'left' },
    ],
    th: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'ใบแสดงผลการเรียน (ฉบับไม่เป็นทางการ)', level: 1, align: 'center' },
      { type: 'paragraph', text: 'ใช้เพื่อดูข้อมูลเท่านั้น ฉบับนี้ไม่มีรหัสตรวจสอบและไม่ใช่เอกสารทางการ', align: 'center' },
      { type: 'fields', rows: TRANSCRIPT_FIELDS.th },
      transcriptTable('th'),
      { type: 'paragraph', text: 'คะแนนเฉลี่ยตัดทศนิยม ไม่ปัดเศษ · เกรดในวงเล็บคือครั้งที่ถูกแทนด้วยการเรียนครั้งหลัง · -LOCK- คือผลที่ยังปิดไว้จนกว่าจะประเมินการสอน และไม่นับรวมในตัวเลขข้างต้น', align: 'left' },
      { type: 'paragraph', text: 'พิมพ์เมื่อ {{issue.date}}', align: 'left' },
    ],
  },
};

const COMPETENCY_COLUMNS = {
  en: [{ label: 'Part', width: 5, align: 'left' }, { label: 'Score', width: 1.5, align: 'center' }, { label: 'Full score', width: 1.5, align: 'center' }],
  th: [{ label: 'ส่วน', width: 5, align: 'left' }, { label: 'คะแนน', width: 1.5, align: 'center' }, { label: 'คะแนนเต็ม', width: 1.5, align: 'center' }],
};
const COMPETENCY_FIELDS = {
  en: [{ label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Faculty', value: '{{subject.faculty}}' }, { label: 'Test', value: '{{competency.test}}' }, { label: 'Date of the test', value: '{{competency.taken_on}}' }, { label: 'Total score', value: '{{competency.total}}' }, { label: 'Result', value: '{{competency.result}}' }],
  th: [{ label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'คณะ', value: '{{subject.faculty}}' }, { label: 'การสอบ', value: '{{competency.test}}' }, { label: 'วันที่สอบ', value: '{{competency.taken_on}}' }, { label: 'คะแนนรวม', value: '{{competency.total}}' }, { label: 'ผลการสอบ', value: '{{competency.result}}' }],
};

const COMPETENCY_REPORT = {
  key: 'competency_report',
  name: { en: 'Competency test report', th: 'ใบรายงานผลสอบวัดสมรรถนะ' },
  kind: 'certificate',
  approval: 'none',
  feature: 'competency',
  page: { size: 'A4', orientation: 'portrait', margins: { top: 22, right: 22, bottom: 20, left: 25 } },
  fields: [{ key: 'result_id', name: { en: 'Result ID', th: 'รหัสผลสอบ' }, type: 'text', required: true }],
  body: {
    en: [
      { type: 'image', source: 'logo', width: 20, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'Competency Test Report', level: 1, align: 'center' },
      { type: 'paragraph', text: 'No. {{issue.code}}', align: 'right' },
      { type: 'fields', rows: COMPETENCY_FIELDS.en },
      { type: 'table', columns: COMPETENCY_COLUMNS.en, rows: [], source: 'competency.parts' },
      { type: 'paragraph', text: 'Issued on {{issue.date}}.', align: 'left' },
      { type: 'signature', name: '', title: 'Registrar', align: 'right' },
      { type: 'qr', text: 'Check this report at {{issue.verifyUrl}} with code {{issue.code}}', size: 22, align: 'left' },
    ],
    th: [
      { type: 'image', source: 'logo', width: 20, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'ใบรายงานผลสอบวัดสมรรถนะ', level: 1, align: 'center' },
      { type: 'paragraph', text: 'เลขที่ {{issue.code}}', align: 'right' },
      { type: 'fields', rows: COMPETENCY_FIELDS.th },
      { type: 'table', columns: COMPETENCY_COLUMNS.th, rows: [], source: 'competency.parts' },
      { type: 'paragraph', text: 'ให้ไว้ ณ วันที่ {{issue.date}}', align: 'left' },
      { type: 'signature', name: '', title: 'นายทะเบียน', align: 'right' },
      { type: 'qr', text: 'ตรวจสอบใบรายงานฉบับนี้ได้ที่ {{issue.verifyUrl}} รหัส {{issue.code}}', size: 22, align: 'left' },
    ],
  },
};

const FEE_PAGE = { size: 'A4', orientation: 'portrait', margins: { top: 18, right: 18, bottom: 18, left: 20 } };
const FEE_RECEIPT_COLUMNS = {
  en: [{ label: 'Code', width: 1.6, align: 'left' }, { label: 'Item', width: 5.4, align: 'left' }, { label: 'Amount', width: 2.2, align: 'right' }],
  th: [{ label: 'รหัส', width: 1.6, align: 'left' }, { label: 'รายการ', width: 5.4, align: 'left' }, { label: 'จำนวนเงิน', width: 2.2, align: 'right' }],
};
const FEE_INVOICE_COLUMNS = {
  en: [{ label: 'Code', width: 1.6, align: 'left' }, { label: 'Item', width: 4.6, align: 'left' }, { label: 'Quantity', width: 1.2, align: 'center' }, { label: 'Amount', width: 2.2, align: 'right' }],
  th: [{ label: 'รหัส', width: 1.6, align: 'left' }, { label: 'รายการ', width: 4.6, align: 'left' }, { label: 'จำนวน', width: 1.2, align: 'center' }, { label: 'จำนวนเงิน', width: 2.2, align: 'right' }],
};

const FEE_RECEIPT = {
  key: 'fee_receipt',
  name: { en: 'Receipt', th: 'ใบเสร็จรับเงิน' },
  kind: 'receipt',
  approval: 'none',
  feature: 'fees',
  page: FEE_PAGE,
  fields: [{ key: 'receipt_id', name: { en: 'Receipt ID', th: 'รหัสใบเสร็จ' }, type: 'text', required: true }],
  body: {
    en: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'paragraph', text: '{{fees.payee}}', align: 'center' },
      { type: 'heading', text: 'Receipt', level: 1, align: 'center' },
      { type: 'fields', rows: [{ label: 'Receipt number', value: '{{fees.receipt_number}}' }, { label: 'Date', value: '{{fees.receipt_date}}' }, { label: 'Received from', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }] },
      { type: 'table', columns: FEE_RECEIPT_COLUMNS.en, rows: [], source: 'fees.receipt_table' },
      { type: 'fields', rows: [{ label: 'Total', value: '{{fees.receipt_total}}' }, { label: 'In words', value: '{{fees.receipt_total_words}}' }, { label: 'Paid by', value: '{{fees.receipt_channel}}' }, { label: 'Payment date', value: '{{fees.receipt_paid_on}}' }] },
      { type: 'signature', name: '{{fees.receipt_by}}', title: 'Received by', align: 'right' },
      { type: 'qr', text: 'Check this receipt at {{issue.verifyUrl}} with code {{issue.code}}', size: 22, align: 'left' },
    ],
    th: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'paragraph', text: '{{fees.payee}}', align: 'center' },
      { type: 'heading', text: 'ใบเสร็จรับเงิน', level: 1, align: 'center' },
      { type: 'fields', rows: [{ label: 'เลขที่ใบเสร็จ', value: '{{fees.receipt_number}}' }, { label: 'วันที่', value: '{{fees.receipt_date}}' }, { label: 'ได้รับเงินจาก', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }] },
      { type: 'table', columns: FEE_RECEIPT_COLUMNS.th, rows: [], source: 'fees.receipt_table' },
      { type: 'fields', rows: [{ label: 'รวมเงิน', value: '{{fees.receipt_total}}' }, { label: 'ตัวอักษร', value: '{{fees.receipt_total_words}}' }, { label: 'ชำระโดย', value: '{{fees.receipt_channel}}' }, { label: 'วันที่ชำระ', value: '{{fees.receipt_paid_on}}' }] },
      { type: 'signature', name: '{{fees.receipt_by}}', title: 'ผู้รับเงิน', align: 'right' },
      { type: 'qr', text: 'ตรวจสอบใบเสร็จฉบับนี้ได้ที่ {{issue.verifyUrl}} รหัส {{issue.code}}', size: 22, align: 'left' },
    ],
  },
};

const FEE_INVOICE = {
  key: 'fee_invoice',
  name: { en: 'Payment slip (invoice)', th: 'ใบแจ้งชำระเงิน' },
  kind: 'other',
  approval: 'none',
  feature: 'fees',
  page: FEE_PAGE,
  fields: [{ key: 'invoice_id', name: { en: 'Invoice ID', th: 'รหัสใบแจ้งหนี้' }, type: 'text', required: true }],
  body: {
    en: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'paragraph', text: '{{fees.payee}}', align: 'center' },
      { type: 'heading', text: 'Payment slip', level: 1, align: 'center' },
      { type: 'fields', rows: [{ label: 'Invoice number', value: '{{fees.invoice_number}}' }, { label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Pay by', value: '{{fees.invoice_due}}' }] },
      { type: 'table', columns: FEE_INVOICE_COLUMNS.en, rows: [], source: 'fees.invoice_table' },
      { type: 'fields', rows: [{ label: 'Total', value: '{{fees.invoice_total}}' }, { label: 'Paid', value: '{{fees.invoice_paid}}' }, { label: 'Scholarship', value: '{{fees.invoice_credit}}' }, { label: 'Outstanding', value: '{{fees.invoice_outstanding}}' }] },
      { type: 'paragraph', text: 'How to pay: pay at the finance office, transfer to the institution account, or scan the PromptPay code below. Then upload the slip on the fees page or wait for finance to confirm.', align: 'left' },
      { type: 'qr', text: 'PromptPay to {{fees.qr_payee}}, amount {{fees.qr_amount}}. Scanning does not confirm the payment; upload the slip or wait for finance.', size: 30, align: 'left' },
      { type: 'paragraph', text: 'Printed on {{issue.date}}. This slip is not a receipt.', align: 'left' },
    ],
    th: [
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'paragraph', text: '{{fees.payee}}', align: 'center' },
      { type: 'heading', text: 'ใบแจ้งชำระเงิน', level: 1, align: 'center' },
      { type: 'fields', rows: [{ label: 'เลขที่ใบแจ้งหนี้', value: '{{fees.invoice_number}}' }, { label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'ชำระภายใน', value: '{{fees.invoice_due}}' }] },
      { type: 'table', columns: FEE_INVOICE_COLUMNS.th, rows: [], source: 'fees.invoice_table' },
      { type: 'fields', rows: [{ label: 'ยอดรวม', value: '{{fees.invoice_total}}' }, { label: 'ชำระแล้ว', value: '{{fees.invoice_paid}}' }, { label: 'หักทุนการศึกษา', value: '{{fees.invoice_credit}}' }, { label: 'ยอดค้างชำระ', value: '{{fees.invoice_outstanding}}' }] },
      { type: 'paragraph', text: 'วิธีชำระ: ชำระที่งานการเงิน โอนเข้าบัญชีของสถาบัน หรือสแกนพร้อมเพย์ด้านล่าง แล้วอัปโหลดหลักฐานการโอนในหน้าค่าใช้จ่าย หรือรอการเงินยืนยัน', align: 'left' },
      { type: 'qr', text: 'พร้อมเพย์ ผู้รับเงิน {{fees.qr_payee}} จำนวน {{fees.qr_amount}} การสแกนยังไม่ใช่การยืนยันการชำระ กรุณาอัปโหลดหลักฐานการโอนหรือรอการเงินยืนยัน', size: 30, align: 'left' },
      { type: 'paragraph', text: 'พิมพ์เมื่อ {{issue.date}} เอกสารนี้ไม่ใช่ใบเสร็จรับเงิน', align: 'left' },
    ],
  },
};

const ACTIVITY_COLUMNS = {
  en: [{ label: 'Date', width: 1.6, align: 'left' }, { label: 'Activity', width: 4.6, align: 'left' }, { label: 'Category', width: 2.4, align: 'left' }, { label: 'Time', width: 1.1, align: 'center' }],
  th: [{ label: 'วันที่', width: 1.6, align: 'left' }, { label: 'กิจกรรม', width: 4.6, align: 'left' }, { label: 'ประเภท', width: 2.4, align: 'left' }, { label: 'เวลา', width: 1.1, align: 'center' }],
};
const ACTIVITY_BY_COLUMNS = {
  en: [{ label: 'Category', width: 6, align: 'left' }, { label: 'Time', width: 1.6, align: 'center' }],
  th: [{ label: 'ประเภท', width: 6, align: 'left' }, { label: 'เวลา', width: 1.6, align: 'center' }],
};
const ACTIVITY_FIELDS = {
  en: [{ label: 'Name', value: '{{subject.name}}' }, { label: 'Student ID', value: '{{subject.studentId}}' }, { label: 'Faculty', value: '{{subject.faculty}}' }, { label: 'Total activity time (hours:minutes)', value: '{{activities.total}}' }, { label: 'Records as of', value: '{{activities.as_of}}' }],
  th: [{ label: 'ชื่อ-นามสกุล', value: '{{subject.name}}' }, { label: 'รหัสนักศึกษา', value: '{{subject.studentId}}' }, { label: 'คณะ', value: '{{subject.faculty}}' }, { label: 'เวลากิจกรรมรวม (ชั่วโมง:นาที)', value: '{{activities.total}}' }, { label: 'ข้อมูล ณ วันที่', value: '{{activities.as_of}}' }],
};

const ACTIVITY_TRANSCRIPT = {
  key: 'activity_transcript',
  name: { en: 'Activity transcript', th: 'ทรานสคริปต์กิจกรรม' },
  kind: 'transcript',
  approval: 'none',
  feature: 'activities',
  page: TRANSCRIPT_PAGE,
  fields: [],
  body: {
    en: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'Activity Transcript', level: 1, align: 'center' },
      { type: 'paragraph', text: 'No. {{issue.code}}', align: 'right' },
      { type: 'fields', rows: ACTIVITY_FIELDS.en },
      { type: 'table', columns: ACTIVITY_COLUMNS.en, rows: [], source: 'activities.table' },
      { type: 'heading', text: 'Summary by category', level: 2, align: 'left' },
      { type: 'table', columns: ACTIVITY_BY_COLUMNS.en, rows: [], source: 'activities.by_category' },
      { type: 'paragraph', text: 'Issued on {{issue.date}}.', align: 'left' },
      { type: 'signature', name: '', title: 'Student Affairs', align: 'right' },
      { type: 'qr', text: 'Check this transcript at {{issue.verifyUrl}} with code {{issue.code}}', size: 22, align: 'left' },
    ],
    th: [
      { type: 'image', source: 'logo', width: 18, align: 'center' },
      { type: 'heading', text: '{{institution.name}}', level: 2, align: 'center' },
      { type: 'heading', text: 'ทรานสคริปต์กิจกรรม', level: 1, align: 'center' },
      { type: 'paragraph', text: 'เลขที่ {{issue.code}}', align: 'right' },
      { type: 'fields', rows: ACTIVITY_FIELDS.th },
      { type: 'table', columns: ACTIVITY_COLUMNS.th, rows: [], source: 'activities.table' },
      { type: 'heading', text: 'สรุปตามประเภทกิจกรรม', level: 2, align: 'left' },
      { type: 'table', columns: ACTIVITY_BY_COLUMNS.th, rows: [], source: 'activities.by_category' },
      { type: 'paragraph', text: 'ให้ไว้ ณ วันที่ {{issue.date}}', align: 'left' },
      { type: 'signature', name: '', title: 'งานกิจการนักศึกษา', align: 'right' },
      { type: 'qr', text: 'ตรวจสอบทรานสคริปต์กิจกรรมฉบับนี้ได้ที่ {{issue.verifyUrl}} รหัส {{issue.code}}', size: 22, align: 'left' },
    ],
  },
};

const DEFAULT_TEMPLATES = [STUDENT_STATUS, TRANSCRIPT_OFFICIAL, TRANSCRIPT_UNOFFICIAL, COMPETENCY_REPORT, FEE_RECEIPT, FEE_INVOICE, ACTIVITY_TRANSCRIPT];
const UNISSUED_ONLY = new Set([TRANSCRIPT_UNOFFICIAL.key, FEE_INVOICE.key]);
const SYSTEM_ONLY = new Set([FEE_RECEIPT.key]);

module.exports = {
  KEY, FIELD_KEY, KINDS, APPROVALS, BLOCK_TYPES, FIELD_TYPES, ALIGNS, LANGS, BUILT_IN_PLACEHOLDERS, MAX_BLOCKS, MAX_FIELDS,
  TemplateError, cleanTemplate, cleanText, resolveBlocks, placeholdersIn, fill, DEFAULT_TEMPLATES, UNISSUED_ONLY, SYSTEM_ONLY,
};
