'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { downloadHeaders } = require('../uploads');
const { checkUpload, readSheet } = require('../file-checks/pool');
const { parseCsv, toCsv } = require('../csv');
const { writeXlsx, Broken } = require('./xlsx');
const vault = require('../vault');
const { makePrivateDir } = require('../owner-only');
const { readWithTime } = require('../open-once');
const languages = require('../languages');
const permissions = require('../permissions');
const AR = require('../academics/rules');

const MAX_ROWS = 20000;
const MAX_ERRORS = 500;
const SAMPLE_ROWS = 20;
const MAX_CHANGES = 200;
const TOKEN_MS = 60 * 60 * 1000;
const OPEN_PER_USER = 5;
const TYPE_KEY = /^[a-z][a-z0-9-]{1,39}$/;
const COLUMN_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const COLUMN_TYPES = new Set(['text', 'email', 'int', 'number', 'date', 'enum', 'bool']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const YES = new Set(['true', 'yes', 'y', '1', 'ใช่', 'จริง']);
const NO = new Set(['false', 'no', 'n', '0', 'ไม่', 'ไม่ใช่', 'เท็จ']);
const GUARDED = /^'(?:\s*[=+\-@]|[\t\r])/;
const FILE_REASONS = { too_complex: 'file_unsafe', active_content: 'file_unsafe', bad_path: 'file_unsafe', locked: 'file_locked', too_many_rows: 'too_many_rows', too_many_columns: 'too_many_columns' };
const GUIDE = {
  title: { en: 'Guide', th: 'คำอธิบาย' },
  head: {
    en: ['Column', 'Name', 'Required', 'Kind of value', 'Allowed values', 'What to write', 'Example'],
    th: ['คอลัมน์', 'ชื่อ', 'ต้องกรอก', 'ชนิดข้อมูล', 'ค่าที่ใช้ได้', 'วิธีกรอก', 'ตัวอย่าง'],
  },
  yes: { en: 'yes', th: 'ใช่' },
  no: { en: 'no', th: 'ไม่' },
  kinds: {
    text: { en: 'text', th: 'ข้อความ' },
    email: { en: 'email address', th: 'อีเมล' },
    int: { en: 'whole number', th: 'จำนวนเต็ม' },
    number: { en: 'number', th: 'ตัวเลข' },
    date: { en: 'date YYYY-MM-DD', th: 'วันที่ YYYY-MM-DD (ค.ศ.)' },
    enum: { en: 'one of the allowed values', th: 'ค่าใดค่าหนึ่งที่กำหนด' },
    bool: { en: 'true or false', th: 'true หรือ false' },
  },
  intro: {
    en: 'Fill in the first sheet. Keep the first row as it is. Save as .xlsx or .csv (UTF-8) and import it.',
    th: 'กรอกข้อมูลในแผ่นงานแรก คงแถวแรกไว้ตามเดิม บันทึกเป็น .xlsx หรือ .csv (UTF-8) แล้วนำเข้า',
  },
};

const types = new Map();

function registerType(key, def) {
  if (!TYPE_KEY.test(key)) throw new Error(`import type ${key}: bad key`);
  if (types.has(key)) throw new Error(`import type ${key}: registered twice`);
  if (!def || typeof def.permission !== 'string' || !def.name || !def.name.en) throw new Error(`import type ${key}: permission and name needed`);
  for (const fn of ['parseRow', 'commit', 'exportRows']) if (typeof def[fn] !== 'function') throw new Error(`import type ${key}: ${fn} missing`);
  if (def.exportPermissions !== undefined && (!Array.isArray(def.exportPermissions) || def.exportPermissions.some((p) => typeof p !== 'string'))) throw new Error(`import type ${key}: exportPermissions must be a list of rights`);
  if (def.unitsOf !== undefined && typeof def.unitsOf !== 'function') throw new Error(`import type ${key}: unitsOf must be a function`);
  if (def.isHidden !== undefined && typeof def.isHidden !== 'function') throw new Error(`import type ${key}: isHidden must be a function`);
  if ((def.isUnchanged || def.currentRow) && !def.isHidden && !(permissions.byKey.get(def.permission) || {}).rootOnly) throw new Error(`import type ${key}: isHidden missing`);
  if (!Array.isArray(def.columns) || !def.columns.length) throw new Error(`import type ${key}: columns missing`);
  if (def.hiddenIds !== undefined && (!Array.isArray(def.hiddenIds) || def.hiddenIds.some((k) => !def.columns.some((c) => c && c.key === k)))) throw new Error(`import type ${key}: hiddenIds must be a list of columns`);
  const seen = new Set();
  for (const c of def.columns) {
    if (!COLUMN_KEY.test(c.key) || seen.has(c.key) || !COLUMN_TYPES.has(c.type) || !c.name || !c.name.en) throw new Error(`import type ${key}: bad column ${c.key}`);
    if (c.type === 'enum' && (!Array.isArray(c.enum) || !c.enum.length)) throw new Error(`import type ${key}: column ${c.key} needs enum`);
    if (c.lang !== undefined && !languages.known(c.lang)) throw new Error(`import type ${key}: column ${c.key} has an unknown language`);
    seen.add(c.key);
  }
  types.set(key, Object.freeze({ maxRows: MAX_ROWS, ...def, key, columns: def.columns.map((c) => Object.freeze({ ...c })) }));
}

const getType = (key) => types.get(key) || null;
const listTypes = () => [...types.values()];

function columnsOf(type, settings, { all = false } = {}) {
  const on = languages.enabled(settings);
  const main = languages.requiredLang(settings);
  return type.columns
    .filter((c) => all || !c.lang || on.includes(c.lang))
    .map((c) => (c.lang ? { ...c, required: c.required === true && c.lang === main } : c));
}

function keptColumns(type, settings, keys) {
  const on = languages.enabled(settings);
  return type.columns.filter((c) => c.lang && (!on.includes(c.lang) || !keys.includes(c.key))).map((c) => c.key);
}

async function keepCurrent(type, raw, kept, ctx) {
  if (!kept.length) return;
  const now = type.currentRow ? await type.currentRow(raw, ctx) : null;
  for (const k of kept) raw[k] = now && now[k] != null ? String(now[k]) : '';
}

const headerKey = (s) => String(s).normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const unguard = (s) => (GUARDED.test(s) ? s.slice(1).trimStart() : s);
const pick = (text, lang) => (text ? (lang === 'th' ? text.th || text.en : text.en || text.th) || '' : '');

function readCell(col, text) {
  if (text === '') {
    if (col.required) return { code: 'required' };
    return { value: col.type === 'text' || col.type === 'email' || col.type === 'enum' ? '' : null };
  }
  if (col.max && text.length > col.max) return { code: 'too_long' };
  if (col.type === 'email') return EMAIL.test(text) ? { value: text.toLowerCase() } : { code: 'bad_email' };
  if (col.type === 'int') {
    const n = Number(text);
    return /^[+-]?\d{1,15}$/.test(text) && Number.isSafeInteger(n) ? { value: n } : { code: 'bad_number' };
  }
  if (col.type === 'number') {
    const n = Number(text.replace(/,/g, ''));
    return text.length <= 30 && /\d/.test(text) && Number.isFinite(n) ? { value: n } : { code: 'bad_number' };
  }
  if (col.type === 'date') {
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m && /^\d{5}$/.test(text)) {
      const d = new Date(Date.UTC(1899, 11, 30) + Number(text) * 86400000);
      m = [null, String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')];
    }
    if (!m) return { code: 'bad_date' };
    if (Number(m[1]) > 2200) return { code: 'buddhist_year' };
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    const d = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? { value: iso } : { code: 'bad_date' };
  }
  if (col.type === 'enum') {
    const found = col.enum.find((e) => String(e).toLowerCase() === text.toLowerCase());
    return found === undefined ? { code: 'not_allowed' } : { value: found };
  }
  if (col.type === 'bool') {
    const v = text.toLowerCase();
    if (YES.has(v)) return { value: true };
    if (NO.has(v)) return { value: false };
    return { code: 'bad_yes_no' };
  }
  return { value: text };
}

function fileError(code, line) {
  const err = new HttpError(422, code);
  if (line) err.detail = String(line);
  return err;
}

async function readTable(type, buf) {
  const { ext } = await checkUpload(buf, 'import');
  const maxRows = type.maxRows + 1;
  let rows;
  if (ext === 'xlsx') {
    try {
      rows = await readSheet(buf, { maxRows });
    } catch (err) {
      if (err instanceof Broken) throw fileError(FILE_REASONS[err.reason] || 'file_broken');
      throw err;
    }
  } else {
    const parsed = parseCsv(buf.toString('utf8'), { maxRows: maxRows * 4 });
    if (parsed.error) throw fileError(parsed.error === 'unclosed_quote' ? 'unclosed_quote' : 'too_many_rows', parsed.line);
    rows = parsed.rows;
  }
  if (!rows.length) throw fileError('import_empty');
  if (rows.length > maxRows) throw fileError('too_many_rows');
  if (rows.some((r) => r.cells.length > 76)) throw fileError('too_many_columns');
  return { ext, rows };
}

function headerOf(type, cells, line, settings) {
  const names = new Map();
  for (const c of type.columns) for (const n of [c.key, c.name.en, c.name.th]) if (n) names.set(headerKey(n), c.key);
  const keys = [];
  const errors = [];
  cells.forEach((cell) => {
    if (!cell) {
      keys.push(null);
      return;
    }
    const key = names.get(headerKey(cell)) || null;
    if (!key) errors.push({ line, column: cell.slice(0, 60), code: 'unknown_column' });
    else if (keys.includes(key)) errors.push({ line, column: key, code: 'duplicate_column' });
    keys.push(key && !keys.includes(key) ? key : null);
  });
  for (const c of columnsOf(type, settings)) if (c.required && !keys.includes(c.key)) errors.push({ line, column: c.key, code: 'missing_column' });
  return { keys, errors };
}

function rawOf(type, keys, cells) {
  const raw = Object.fromEntries(type.columns.map((c) => [c.key, '']));
  keys.forEach((k, i) => {
    if (k) raw[k] = unguard(cells[i] || '');
  });
  return raw;
}

const NOT_THERE = /^(?:unknown_[a-z]+|not_found)$/;

function seesEverything(type, ctx) {
  const { access, user } = ctx;
  if (type.ownOnly || !access || typeof access.can !== 'function' || typeof access.tree !== 'function') return false;
  return access.can(user, type.permission, { unitId: access.tree().rootId });
}

function sameAnswer(type, errors, ctx) {
  if (!type.hiddenIds || seesEverything(type, ctx)) return errors;
  return errors.map((e) => (type.hiddenIds.includes(e.column) && NOT_THERE.test(e.code) && !e.own ? { column: type.isHidden ? type.scopeColumn || '' : e.column, code: 'out_of_scope' } : e));
}

async function analyse(type, buf, ctx) {
  const { ext, rows } = await readTable(type, buf);
  const [head, ...body] = rows;
  const header = headerOf(type, head.cells, head.line, ctx.settings);
  if (header.errors.length) return { ext, header, entries: [] };
  ctx.state = {};
  if (type.prepare) await type.prepare(ctx);
  const cols = columnsOf(type, ctx.settings, { all: true });
  const kept = keptColumns(type, ctx.settings, header.keys);
  ctx.state.keptColumns = new Set(kept);
  const entries = [];
  for (const r of body) {
    const raw = rawOf(type, header.keys, r.cells);
    const cells = { ...raw };
    const entry = { line: r.line, raw, cells, errors: [], value: null, unchanged: false, group: type.groupOf ? type.groupOf(raw) : null };
    entries.push(entry);
    if (type.isHidden && await type.isHidden(raw, ctx)) {
      entry.errors.push({ column: type.scopeColumn || '', code: 'out_of_scope' });
      continue;
    }
    await keepCurrent(type, raw, kept, ctx);
    if (type.isUnchanged && await type.isUnchanged(raw, ctx)) entry.unchanged = true;
    else {
      const typed = {};
      for (const c of cols) {
        const got = kept.includes(c.key) ? { value: raw[c.key] } : readCell(c, raw[c.key]);
        if (got.code) entry.errors.push({ column: c.key, code: got.code });
        else typed[c.key] = got.value;
      }
      if (!entry.errors.length) {
        const out = await type.parseRow(typed, ctx);
        if (out && Array.isArray(out.errors) && out.errors.length) entry.errors.push(...sameAnswer(type, out.errors, ctx));
        else entry.value = out ? out.value : null;
      }
    }
  }
  await crossCheck(type, entries, ctx);
  refuseWholeGroups(entries);
  return { ext, header, entries };
}

async function crossCheck(type, entries, ctx) {
  if (!type.checkAll) return;
  const ready = entries.filter((e) => !e.unchanged && !e.errors.length);
  const byLine = new Map(ready.map((e) => [e.line, e]));
  for (const e of (await type.checkAll(ready.map((x) => ({ line: x.line, value: x.value })), ctx)) || []) {
    const entry = byLine.get(e.line);
    if (entry) entry.errors.push({ column: e.column || '', code: e.code });
  }
}

async function checkScope(type, entries, ctx) {
  const access = ctx.access;
  if (!type.unitsOf || !access || typeof access.can !== 'function') return;
  for (const e of entries) {
    if (e.errors.length) continue;
    for (const unitId of await type.unitsOf(e.value, ctx)) {
      if (access.can(ctx.user, type.permission, { unitId: unitId || undefined })) continue;
      e.errors.push({ column: type.scopeColumn || '', code: 'out_of_scope' });
      break;
    }
  }
}

function refuseWholeGroups(entries) {
  const broken = new Set(entries.filter((e) => e.group && e.errors.length).map((e) => e.group));
  for (const e of entries) if (e.group && broken.has(e.group) && !e.unchanged && !e.errors.length) e.errors.push({ column: '', code: 'group_has_errors' });
}

function errorList(entries, limit = MAX_ERRORS) {
  const out = [];
  for (const e of entries) {
    for (const x of e.errors) {
      if (out.length >= limit) return out;
      out.push({ line: e.line, column: x.column || '', code: x.code });
    }
  }
  return out;
}

function createTokenStore(dir, { now = Date.now } = {}) {
  const tag = (userId) => crypto.createHash('sha256').update(`import:${userId}`).digest('hex').slice(0, 16);
  const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
  const fileOf = (userId, token) => path.join(dir, `${tag(userId)}-${hash(token)}.bin`);
  const list = () => {
    try {
      return fs.readdirSync(dir).filter((n) => /^[0-9a-f]{16}-[0-9a-f]{64}\.bin$/.test(n)).map((n) => {
        const full = path.join(dir, n);
        try {
          return { name: n, full, at: fs.statSync(full).mtimeMs };
        } catch {
          return null;
        }
      }).filter(Boolean);
    } catch {
      return [];
    }
  };
  const drop = (full) => {
    try {
      fs.unlinkSync(full);
      return true;
    } catch {
      return false;
    }
  };
  function prune(userId) {
    const files = list();
    for (const f of files) if (f.at + TOKEN_MS < now()) drop(f.full);
    const mine = files.filter((f) => f.at + TOKEN_MS >= now() && f.name.startsWith(`${tag(userId)}-`)).sort((a, b) => a.at - b.at);
    while (mine.length >= OPEN_PER_USER) drop(mine.shift().full);
  }
  function save(userId, record) {
    makePrivateDir(dir);
    prune(userId);
    const token = crypto.randomBytes(32).toString('base64url');
    const full = fileOf(userId, token);
    fs.writeFileSync(full, vault.seal('files', Buffer.from(JSON.stringify({ ...record, userId }), 'utf8')), { mode: 0o600, flag: 'wx' });
    return token;
  }
  function load(userId, token, typeKey) {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw new HttpError(404, 'import_not_found');
    const full = fileOf(userId, token);
    let kept;
    try {
      kept = readWithTime(full);
    } catch {
      throw new HttpError(404, 'import_not_found');
    }
    if (kept.at + TOKEN_MS < now()) {
      drop(full);
      throw new HttpError(410, 'import_expired');
    }
    let record;
    try {
      record = JSON.parse(vault.open('files', kept.bytes).toString('utf8'));
    } catch {
      drop(full);
      throw new HttpError(404, 'import_not_found');
    }
    if (!record || record.userId !== userId || record.type !== typeKey) throw new HttpError(404, 'import_not_found');
    return record;
  }
  function consume(userId, token) {
    if (!drop(fileOf(userId, token))) throw new HttpError(404, 'import_not_found');
  }
  return { save, load, consume, prune };
}

async function changesOf(type, entries, keys, ctx) {
  if (!type.change) return null;
  const changes = [];
  const columns = [...new Set(keys)].filter((k) => k && !ctx.state.keptColumns.has(k));
  const plainText = (v) => String(v == null ? '' : v).normalize('NFC').replace(/\s+/g, ' ').trim();
  for (const e of entries) {
    const { before, after, label } = await type.change(e.value, ctx);
    e.mode = before ? 'update' : 'create';
    if (!before) continue;
    const items = columns.filter((k) => plainText(before[k]) !== plainText(after[k])).map((k) => ({ column: k, from: plainText(before[k]), to: plainText(after[k]) }));
    changes.push({ line: e.line, label: label || '', items });
  }
  return { create: entries.length - changes.length, update: changes.length, changes: changes.slice(0, MAX_CHANGES) };
}

const splitOf = (summary, ready) => (summary && Number.isInteger(summary.create) && Number.isInteger(summary.update) && summary.create + summary.update === ready
  ? { create: summary.create, update: summary.update } : null);

async function preview(type, buf, ctx, store) {
  const { header, entries } = await analyse(type, buf, ctx);
  const columns = columnsOf(type, ctx.settings).map((c) => c.key);
  if (header.errors.length) {
    return { token: null, total: 0, valid: 0, ready: 0, invalid: 0, unchanged: 0, headerErrors: true, errors: header.errors.slice(0, MAX_ERRORS), sample: [], columns };
  }
  const bad = entries.filter((e) => e.errors.length);
  const same = entries.filter((e) => e.unchanged);
  const ready = entries.filter((e) => !e.unchanged && !e.errors.length);
  const summary = type.summarize ? await type.summarize(ready.map((e) => e.value), ctx) : null;
  const split = await changesOf(type, ready, header.keys, ctx) || splitOf(summary, ready.length);
  const warnings = type.warnings && ready.length ? await type.warnings(ready.map((e) => ({ line: e.line, value: e.value })), ctx) : [];
  const token = ready.length ? store.save(ctx.user.id, {
    type: type.key, total: entries.length, invalid: bad.length, unchanged: same.length, items: ready.map((e) => ({ line: e.line, value: e.value, group: e.group })),
  }) : null;
  return {
    token,
    total: entries.length,
    valid: entries.length - bad.length,
    ready: ready.length,
    invalid: bad.length,
    unchanged: same.length,
    headerErrors: false,
    errors: errorList(entries),
    sample: entries.slice(0, SAMPLE_ROWS).map((e) => ({ line: e.line, cells: e.cells, status: e.errors.length ? 'error' : e.unchanged ? 'same' : 'ok', ...(e.mode ? { mode: e.mode } : {}) })),
    columns,
    ...(split || {}),
    ...(warnings.length ? { warnings: warnings.slice(0, MAX_CHANGES), warningCount: warnings.length } : {}),
    ...(summary ? { summary } : {}),
  };
}

async function commit(type, { token, skipInvalid }, ctx, store, { prove }) {
  const record = store.load(ctx.user.id, token, type.key);
  const conflict = (errors) => {
    const err = new HttpError(409, 'import_has_errors');
    err.detail = JSON.stringify(errors.slice(0, MAX_ERRORS));
    return err;
  };
  if (record.invalid > 0 && !skipInvalid) throw conflict([]);
  ctx.state = {};
  if (type.prepare) await type.prepare(ctx);
  if (ctx.access && typeof ctx.access.require === 'function') ctx.access.require(ctx.user, type.permission);
  const entries = record.items.map((x) => ({ line: x.line, value: x.value, group: x.group || null, errors: [], unchanged: false }));
  await checkScope(type, entries, ctx);
  await crossCheck(type, entries, ctx);
  refuseWholeGroups(entries);
  const changed = entries.filter((e) => e.errors.length);
  if (changed.length && !skipInvalid) throw conflict(errorList(changed));
  const items = entries.filter((e) => !e.errors.length).map((e) => ({ line: e.line, value: e.value }));
  if (items.length) await prove();
  store.consume(ctx.user.id, token);
  const result = items.length ? await type.commit(items, ctx) : { created: 0, updated: 0 };
  const failed = Array.isArray(result.errors) ? result.errors : [];
  const skipped = record.invalid + changed.length + failed.length;
  const out = {
    ...result,
    created: result.created || 0,
    updated: result.updated || 0,
    unchanged: record.unchanged || 0,
    skipped,
    errors: [...errorList(changed), ...failed].slice(0, MAX_ERRORS),
  };
  ctx.settings.audit({
    action: 'import_committed',
    name: `${type.key}: created ${out.created}, updated ${out.updated}, unchanged ${out.unchanged}, skipped ${skipped}`,
    by: ctx.user.id,
    byName: ctx.user.name,
  });
  return out;
}

function exampleOf(col, ctx, lang) {
  const v = typeof col.example === 'function' ? col.example(ctx, lang) : col.example;
  return v == null ? '' : String(v);
}

function sheetName(type, settings) {
  return pick(type.name, languages.isEnabled('en', settings) ? 'en' : languages.defaultLang(settings)).slice(0, 31);
}

function templateSheets(type, ctx, lang, real = {}) {
  const list = columnsOf(type, ctx.settings).map((c) => (real[c.key] === undefined ? c : { ...c, example: real[c.key] }));
  const head = list.map((c) => c.key);
  const example = list.map((c) => exampleOf(c, ctx, lang));
  const guide = [
    GUIDE.head[lang],
    ...list.map((c) => [
      c.key, pick(c.name, lang), c.required ? GUIDE.yes[lang] : GUIDE.no[lang], GUIDE.kinds[c.type][lang],
      c.type === 'enum' ? c.enum.join(', ') : c.type === 'bool' ? 'true, false' : '', pick(c.help, lang), exampleOf(c, ctx, lang),
    ]),
    [],
    [GUIDE.intro[lang]],
  ];
  return [{ name: sheetName(type, ctx.settings), rows: [head, example] }, { name: GUIDE.title[lang], rows: guide }];
}

function send(res, { format, base, rows, sheets, settings }) {
  const day = AR.today(AR.settingsOf(settings).timezone);
  const name = `${base}-${day}.${format}`.replace(/[^\w.-]/g, '_');
  const body = format === 'xlsx' ? writeXlsx(sheets) : Buffer.from(toCsv(rows[0], rows.slice(1)), 'utf8');
  const mime = format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8';
  res.writeHead(200, downloadHeaders({ mime, size: body.length, name }));
  res.end(body);
}

async function sendTemplate(res, type, ctx, { format, lang }) {
  const sheets = templateSheets(type, ctx, lang, type.examples ? await type.examples(ctx) : {});
  send(res, { format, base: `${type.key}-template`, rows: sheets[0].rows, sheets, settings: ctx.settings });
}

async function sendExport(res, type, ctx, { format, query }) {
  const head = columnsOf(type, ctx.settings).map((c) => c.key);
  const list = await type.exportRows(ctx, query);
  const rows = [head, ...list.map((r) => head.map((k) => (r[k] == null ? '' : String(r[k]))))];
  send(res, { format, base: type.key, rows, sheets: [{ name: sheetName(type, ctx.settings), rows }], settings: ctx.settings });
}

function typeView(type, ctx, lang) {
  return {
    key: type.key,
    name: type.name,
    maxRows: type.maxRows,
    columns: columnsOf(type, ctx.settings).map((c) => ({
      key: c.key, name: c.name, help: c.help || null, required: c.required === true, type: c.type, enum: c.enum || null, max: c.max || null, example: exampleOf(c, ctx, lang),
    })),
  };
}

module.exports = {
  registerType, getType, listTypes, columnsOf, readCell, headerOf, analyse, preview, commit, createTokenStore, sendTemplate, sendExport, templateSheets, typeView,
  MAX_ROWS, MAX_ERRORS, TOKEN_MS,
};
