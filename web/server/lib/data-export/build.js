'use strict';

const { zipFiles } = require('../imports/xlsx');
const { toCsv } = require('../csv');
const money = require('../money');
const S = require('./sections');

const MAX_BYTES = 50 * 1024 * 1024;
const SECTION_MS = 60e3;
const MAX_DEPTH = 40;
const MAX_COLUMNS = 200;
const HIDDEN = /^(password|passwordHash|passcode|secret|secrets|token|tokens|tokenHash|tokenHint|salt|otp|totp|sealed|credentialId|publicKey|privateKey|apiKey|sha1|sha256|hash|idemKey|idemHash|followHash|cookie|backup|backupCodes)$|(Hash|Secret|Token|Sealed|Password)$/;
const SATANG = /^(.+)Satang$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function scrub(value, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.replace(CONTROL, '');
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (typeof value !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (HIDDEN.test(k)) continue;
    const m = SATANG.exec(k);
    if (m && Number.isSafeInteger(v)) {
      try {
        out[m[1]] = money.plain(v);
        continue;
      } catch {
        out[m[1]] = null;
        continue;
      }
    }
    out[k] = scrub(v, depth + 1);
  }
  return out;
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function flatten(obj, prefix = '', out = {}, depth = 0) {
  for (const [k, v] of Object.entries(obj)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (isPlain(v) && depth < 4) flatten(v, name, out, depth + 1);
    else if (Array.isArray(v) || isPlain(v)) out[name] = JSON.stringify(v);
    else out[name] = v === null || v === undefined ? '' : String(v);
  }
  return out;
}

const LIST_KEYS = ['items', 'rows', 'terms'];

function mainTable(json) {
  if (Array.isArray(json)) return json.filter(isPlain);
  if (!isPlain(json)) return null;
  const others = Object.entries(json).filter(([k, v]) => !LIST_KEYS.includes(k) && v !== null && typeof v === 'object');
  const key = LIST_KEYS.find((k) => Array.isArray(json[k]) && json[k].length && json[k].every(isPlain));
  return key && !others.some(([, v]) => Array.isArray(v) && v.length) ? json[key] : null;
}

function paths(value, prefix = '', out = [], depth = 0) {
  if (depth > MAX_DEPTH) return out;
  if (Array.isArray(value)) value.forEach((v, i) => paths(v, prefix ? `${prefix}.${i}` : String(i), out, depth + 1));
  else if (isPlain(value)) for (const [k, v] of Object.entries(value)) paths(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  else out.push([prefix, value === null || value === undefined ? '' : String(value)]);
  return out;
}

function csvOf(result) {
  if (Array.isArray(result.rows) && Array.isArray(result.columns)) {
    const columns = result.columns.map(String).slice(0, MAX_COLUMNS);
    return toCsv(columns, result.rows.map((r) => columns.map((c) => {
      const v = r ? r[c] : '';
      return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    })));
  }
  const table = mainTable(result.json);
  if (table && table.length) {
    const rows = table.map((r) => flatten(r));
    const columns = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!columns.includes(k) && columns.length < MAX_COLUMNS) columns.push(k);
    return toCsv(columns, rows.map((r) => columns.map((c) => (r[c] === undefined ? '' : r[c]))));
  }
  return toCsv(['field', 'value'], paths(result.json));
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('section_timeout'), { code: 'section_timeout' })), ms);
    }),
  ]);
}

const codeOf = (err) => {
  const c = err && (err.code || (err.status && `http_${err.status}`));
  return typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c) ? c : 'error';
};

const notApplicable = (err) => Boolean(err) && (err.status === 403 || err.status === 404 || err.status === 409);

function readme({ generatedAt, included, missing, skipped }) {
  const line = (s) => `- ${s.key}: ${s.name.en}`;
  const lineTh = (s) => `- ${s.key}: ${s.name.th}`;
  return [
    'Scholaryx - a copy of your data / สำเนาข้อมูลของท่าน',
    '',
    `Generated at (UTC) / สร้างเมื่อ (UTC): ${generatedAt}`,
    '',
    '== English ==',
    '',
    'This file holds a copy of the data the system keeps about you, as you see it on your own pages.',
    'Each part has two files: <part>.json (complete, UTF-8) and <part>.csv (a table for Excel or Google Sheets, UTF-8).',
    'Dates and times are ISO 8601; times are in UTC. Amounts of money are written as decimal numbers in the currency shown.',
    'manifest.json lists the parts, when the copy was made and the version of the system.',
    '',
    'Included:',
    ...(included.length ? included.map(line) : ['- (nothing)']),
    '',
    'Not included (the part could not be read; the code says why):',
    ...(missing.length ? missing.map((s) => `${line(s)} (${s.code})`) : ['- (none)']),
    '',
    'Parts with nothing about you:',
    ...(skipped.length ? skipped.map(line) : ['- (none)']),
    '',
    'Never included: passwords, two-step sign-in secrets, keys, tokens and other secrets; other people\'s data beyond what your own pages show;',
    'reviewers\' names and scores; internal staff notes; grades that are not open to you yet; the contents of uploaded files',
    '(files are listed with their name, size and date only; issued documents are listed with their verify codes and can be downloaded on their own pages).',
    'Feedback you sent without your name and teaching evaluations are linked to nobody, so they cannot be part of this copy.',
    '',
    '== ภาษาไทย ==',
    '',
    'ไฟล์นี้คือสำเนาข้อมูลที่ระบบเก็บไว้เกี่ยวกับท่าน ตามที่ท่านเห็นในหน้าของท่านเอง',
    'แต่ละส่วนมี 2 ไฟล์: <ส่วน>.json (ข้อมูลครบ, UTF-8) และ <ส่วน>.csv (ตารางสำหรับ Excel หรือ Google Sheets, UTF-8)',
    'วันที่และเวลาเป็นรูปแบบ ISO 8601 เวลาเป็น UTC จำนวนเงินเขียนเป็นตัวเลขทศนิยมในสกุลเงินที่ระบุ',
    'manifest.json บอกรายการส่วน เวลาที่สร้าง และรุ่นของระบบ',
    '',
    'มีในสำเนานี้:',
    ...(included.length ? included.map(lineTh) : ['- (ไม่มี)']),
    '',
    'ไม่ได้รวมไว้ (อ่านส่วนนี้ไม่สำเร็จ รหัสบอกสาเหตุ):',
    ...(missing.length ? missing.map((s) => `${lineTh(s)} (${s.code})`) : ['- (ไม่มี)']),
    '',
    'ส่วนที่ไม่มีข้อมูลของท่าน:',
    ...(skipped.length ? skipped.map(lineTh) : ['- (ไม่มี)']),
    '',
    'ไม่รวมไว้เสมอ: รหัสผ่าน รหัสลับการยืนยันตัวตนสองขั้นตอน กุญแจ โทเค็น และความลับอื่น ข้อมูลของผู้อื่นเกินกว่าที่หน้าของท่านแสดง',
    'ชื่อและคะแนนของผู้พิจารณา บันทึกภายในของเจ้าหน้าที่ ผลการเรียนที่ยังไม่เปิดให้ท่านดู และเนื้อหาของไฟล์ที่อัปโหลด',
    '(ไฟล์แสดงเพียงชื่อ ขนาด และวันที่ เอกสารที่ออกให้แสดงพร้อมรหัสตรวจสอบ และดาวน์โหลดได้ที่หน้าของเอกสารนั้น)',
    'ข้อเสนอแนะที่ส่งโดยไม่ระบุชื่อ และการประเมินการสอน ไม่ผูกกับผู้ใดจึงไม่อยู่ในสำเนานี้',
    '',
  ].join('\r\n');
}

async function buildZip(ctx, user, keys, { exportId, now = () => new Date(), sectionMs = SECTION_MS, maxBytes = MAX_BYTES, live = () => true } = {}) {
  const generatedAt = now().toISOString();
  const files = [];
  const included = [];
  const missing = [];
  const skipped = [];
  for (const key of keys) {
    const section = S.get(key);
    if (!section) continue;
    if (!live(section)) {
      skipped.push(section);
      continue;
    }
    let result;
    try {
      result = await withTimeout(section.collect(ctx, user), sectionMs);
    } catch (err) {
      if (notApplicable(err)) skipped.push(section);
      else missing.push({ ...section, code: codeOf(err) });
      continue;
    }
    if (!result || (result.json === undefined && !Array.isArray(result.rows))) {
      skipped.push(section);
      continue;
    }
    const clean = Array.isArray(result.rows)
      ? { rows: scrub(result.rows), columns: (result.columns || []).filter((c) => !HIDDEN.test(String(c))) }
      : { json: scrub(result.json) };
    const json = clean.rows ? clean.rows.map((r) => Object.fromEntries(clean.columns.map((c) => [c, r && r[c] !== undefined ? r[c] : null]))) : clean.json;
    files.push({ name: `${key}.json`, data: `${JSON.stringify(json, null, 2)}\n` });
    files.push({ name: `${key}.csv`, data: csvOf(clean.rows ? clean : { json }) });
    included.push(section);
  }
  const manifest = {
    format: 'scholaryx-data-export', formatVersion: 1, exportId: exportId || null, generatedAt, appVersion: require('../../../package.json').version,
    sections: [
      ...included.map((s) => ({ key: s.key, name: s.name, included: true, files: [`${s.key}.json`, `${s.key}.csv`] })),
      ...missing.map((s) => ({ key: s.key, name: s.name, included: false, code: s.code })),
      ...skipped.map((s) => ({ key: s.key, name: s.name, included: false, code: 'nothing' })),
    ],
  };
  const zip = zipFiles([
    { name: 'README.txt', data: readme({ generatedAt, included, missing, skipped }) },
    { name: 'manifest.json', data: `${JSON.stringify(manifest, null, 2)}\n` },
    ...files,
  ]);
  if (zip.length > maxBytes) throw Object.assign(new Error('too_large'), { code: 'too_large' });
  return { zip, included: included.map((s) => s.key), missing: missing.map((s) => ({ key: s.key, code: s.code })), skipped: skipped.map((s) => s.key) };
}

module.exports = { buildZip, scrub, csvOf, MAX_BYTES, SECTION_MS, HIDDEN };
