'use strict';

/**
 * A simple, read-only look at the Scholaryx PostgreSQL database in the browser (like a small phpMyAdmin, in Thai).
 *   npm run db:view            → prints a one-time link to http://127.0.0.1:5051
 * - Only this computer can open it (listens on 127.0.0.1, and checks the Host header against DNS rebinding), and only
 *   the browser that opened the link it printed at start: the link works once, a new start makes a new one.
 * - Connects with a read-only account: SCX_DB_VIEWER_URL (private secrets.env). Without it, it refuses to start,
 *   rather than look with the full-rights account.
 * - Password hashes and two-step secrets are never sent to the page.
 * Port: SCX_DB_VIEWER_PORT (default 5051).
 */

const http = require('node:http');
const crypto = require('node:crypto');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { parseCookies } = require('../server/lib/http');

const PAGE_SIZE = 50;
const HIDDEN = new Set(['password_hash', 'two_factor', 'bytes']); // never leave the database through this page

const TABLE_LABELS = {
  scx_users: 'บัญชีผู้ใช้',
  scx_requests: 'คำร้อง',
  scx_items: 'เอกสารและแบบฟอร์ม',
  scx_files: 'ไฟล์ที่แนบ',
  scx_announcements: 'ประกาศ',
  scx_categories: 'หมวดหมู่เอกสาร',
  scx_passkeys: 'ลายนิ้วมือ/ใบหน้า (passkey)',
  scx_timetable_terms: 'ภาคเรียน',
  scx_courses: 'รายวิชา',
  scx_sections: 'กลุ่มเรียน',
  scx_enrollments: 'การลงทะเบียนเรียน',
  scx_site_files: 'หน้าเว็บ /edu (โพสต์ เว็บคณะ รูป)',
  scx_messages: 'ข้อความจากหน้าติดต่อเรา (ติดต่อ ถาม-ตอบ ร้องเรียน)',
};
const ORDER = Object.keys(TABLE_LABELS);

const COLUMN_LABELS = {
  id: 'รหัสในระบบ', student_id: 'รหัสผู้ใช้', email: 'อีเมล', name: 'ชื่อ', faculty: 'คณะ', role: 'ตำแหน่ง',
  created_at: 'สร้างเมื่อ', updated_at: 'อัปเดตล่าสุด', active: 'ใช้งานอยู่', staff_faculties: 'ดูแลคณะ',
  must_change_password: 'ต้องเปลี่ยนรหัส', teaching: 'การสอน', advisor_id: 'อาจารย์ที่ปรึกษา', avatar: 'รูปโปรไฟล์',
  reference: 'เลขที่เรื่อง', user_id: 'ผู้ยื่น/ผู้ใช้', item_id: 'เอกสาร', status: 'สถานะ', note: 'หมายเหตุ',
  history: 'ประวัติ', signers: 'อาจารย์ที่ขอให้เซ็น', kind: 'ประเภท', category_id: 'หมวด', title: 'ชื่อเรื่อง',
  description: 'คำอธิบาย', icon: 'ไอคอน', file: 'ไฟล์แบบฟอร์ม', file_name: 'ชื่อไฟล์', uses: 'ใช้ไปแล้ว (ครั้ง)',
  signing: 'ต้องให้อาจารย์เซ็น', fields: 'คำถามแบบฟอร์มออนไลน์', body: 'เนื้อหา', important: 'สำคัญ',
  published_at: 'ประกาศเมื่อ', request_id: 'คำร้อง', owner_id: 'เจ้าของไฟล์', mime: 'ชนิดไฟล์', size: 'ขนาด (ไบต์)',
  store_id: 'ที่เก็บไฟล์', sha256: 'ลายนิ้วมือไฟล์', sort: 'ลำดับ', public_key: 'กุญแจสาธารณะ', alg: 'อัลกอริทึม',
  sign_count: 'ใช้ไป (ครั้ง)', transports: 'ช่องทาง', label: 'ชื่ออุปกรณ์', backed_up: 'สำรองบนคลาวด์',
  last_used_at: 'ใช้ล่าสุด', term: 'ภาคเรียน', imported_at: 'นำเข้าเมื่อ', code: 'รหัสวิชา', course_code: 'รหัสวิชา',
  section: 'กลุ่ม', teacher_ids: 'อาจารย์ผู้สอน', schedule: 'เวลาเรียน', section_id: 'กลุ่มเรียน',
  path: 'ที่อยู่ไฟล์', data: 'ข้อมูล (JSON)', bytes: 'เนื้อไฟล์',
  category: 'หมวด/ประเภท', phone: 'เบอร์โทรศัพท์', subject: 'เรื่อง', answer: 'คำตอบ', answered_by: 'ผู้ตอบ',
  answered_at: 'ตอบเมื่อ', published: 'แสดงบนหน้าถาม-ตอบ', ip_hash: 'ที่อยู่ IP (แฮช ไม่ใช่ที่อยู่จริง)',
};

function viewerPool() {
  const url = process.env.SCX_DB_VIEWER_URL;
  if (!url) {
    console.error('Set SCX_DB_VIEWER_URL (a read-only database account) in the private secrets.env first.');
    process.exit(1);
  }
  // Same encryption as the server (SCX_DB_SSL / config/database.json): on and checked unless set otherwise.
  const opts = require('../server/lib/config').loadConfig().database.postgres || {};
  return require('../server/db/pool').openPool({ url, max: 3, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized, label: 'db:view' });
}

let pool = null;
const q = (text, params) => pool.query(text, params);
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

async function tables() {
  const { rows } = await q(`SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'scx\\_%'`);
  const names = rows.map((r) => r.table_name).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const out = [];
  for (const name of names) {
    const { rows: [{ n }] } = await q(`SELECT count(*)::int AS n FROM ${ident(name)}`);
    out.push({ name, label: TABLE_LABELS[name] || name, count: n });
  }
  return out;
}

async function columnsOf(table) {
  const { rows } = await q(`SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table]);
  return rows.map((r) => ({ name: r.column_name, type: r.data_type, label: COLUMN_LABELS[r.column_name] || r.column_name, hidden: HIDDEN.has(r.column_name) }));
}

async function rowsOf(table, { search, sort, dir, page }) {
  const known = new Set((await tables()).map((t) => t.name));
  if (!known.has(table)) throw Object.assign(new Error('no such table'), { status: 404 });
  const cols = await columnsOf(table);
  const shown = cols.filter((c) => !c.hidden);
  const select = shown.map((c) => ident(c.name)).join(', ');
  const params = [];
  let where = '';
  if (search) {
    params.push(`%${search}%`);
    where = `WHERE concat_ws(' ', ${shown.map((c) => `${ident(c.name)}::text`).join(', ')}) ILIKE $1`;
  }
  const sortCol = shown.find((c) => c.name === sort) ? sort : (shown.find((c) => /updated_at|created_at|published_at/.test(c.name)) || shown[0]).name;
  const order = dir === 'asc' ? 'ASC' : 'DESC';
  const { rows: [{ n }] } = await q(`SELECT count(*)::int AS n FROM ${ident(table)} ${where}`, params);
  const offset = Math.max(0, (Math.max(1, page) - 1) * PAGE_SIZE);
  const { rows } = await q(`SELECT ${select} FROM ${ident(table)} ${where} ORDER BY ${ident(sortCol)} ${order} NULLS LAST LIMIT ${PAGE_SIZE} OFFSET ${offset}`, params);
  return { table, label: TABLE_LABELS[table] || table, columns: cols, rows, refs: await refsFor(shown), total: n, page: Math.max(1, page), pageSize: PAGE_SIZE, sort: sortCol, dir: order.toLowerCase() };
}

/** Names for the ids in these columns (a person's name, a document's title, a request's number). */
const REF_COLUMNS = {
  user_id: 'users', owner_id: 'users', advisor_id: 'users', by: 'users',
  item_id: 'items', request_id: 'requests', category_id: 'categories',
};
async function refsFor(columns) {
  const want = new Set(columns.map((c) => REF_COLUMNS[c.name]).filter(Boolean));
  const out = {};
  if (want.has('users')) out.users = Object.fromEntries((await q('SELECT id, name, student_id FROM scx_users LIMIT 20000')).rows.map((r) => [r.id, `${r.name} (${r.student_id})`]));
  if (want.has('items')) out.items = Object.fromEntries((await q('SELECT id, title FROM scx_items')).rows.map((r) => [r.id, (r.title && (r.title.th || r.title.en)) || r.id]));
  if (want.has('requests')) out.requests = Object.fromEntries((await q('SELECT id, reference FROM scx_requests LIMIT 50000')).rows.map((r) => [r.id, r.reference]));
  if (want.has('categories')) out.categories = Object.fromEntries((await q('SELECT id, name FROM scx_categories')).rows.map((r) => [r.id, (r.name && (r.name.th || r.name.en)) || r.id]));
  return out;
}

// ---------- the page ----------

const CSS = `
:root { --bg:#EEF2F8; --surface:#fff; --line:#DDE4EF; --text:#0E1A3A; --text2:#4A5878; --text3:#6E7C99;
  --navy:#0B1640; --navy2:#17306B; --primary:#1470C0; --soft:#E6F2FD; --ok:#138A5C; --bad:#D23A44; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-text-size-adjust: 100%; }
body { font-family: "IBM Plex Sans Thai","Noto Sans Thai","Leelawadee UI",system-ui,sans-serif; font-size: 1rem;
  color: var(--text); background: var(--bg); overflow-x: clip; min-height: 100dvh; }
button, input, select { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.app { display: grid; grid-template-columns: minmax(0, 1fr); min-height: 100dvh; }
.side { background: linear-gradient(165deg, var(--navy2), var(--navy)); color: #F3F7FF; padding: 1rem; display: grid; gap: .75rem; align-content: start; }
.side h1 { font-size: 1.125rem; font-weight: 700; }
.side p { font-size: .75rem; color: rgb(214 226 255 / .8); }
.tables { display: flex; gap: .375rem; overflow-x: auto; scrollbar-width: thin; padding-bottom: .25rem; }
.tables button { flex: none; display: flex; justify-content: space-between; gap: .75rem; align-items: center; min-height: 2.75rem;
  padding: .5rem .75rem; border: 0; border-radius: .75rem; background: rgb(255 255 255 / .08); color: inherit; cursor: pointer; text-align: left; }
.tables button:hover { background: rgb(255 255 255 / .14); }
.tables button[aria-current="true"] { background: #fff; color: var(--navy); font-weight: 600; }
.tables small { font-size: .75rem; opacity: .75; font-variant-numeric: tabular-nums; }
.main { min-width: 0; padding: 1rem; display: grid; gap: .75rem; align-content: start; }
.head { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; }
.head h2 { font-size: 1.375rem; font-weight: 700; margin-right: auto; overflow-wrap: anywhere; }
.search { flex: 1 1 16rem; display: flex; align-items: center; gap: .5rem; min-height: 2.75rem; padding: 0 .875rem;
  border: 1px solid var(--line); border-radius: 999px; background: var(--surface); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; min-height: 2.5rem; }
.meta { font-size: .875rem; color: var(--text2); }
.grid-wrap { overflow: auto; max-height: calc(100dvh - 12rem); border: 1px solid var(--line); border-radius: 1rem; background: var(--surface); }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-size: .875rem; }
th, td { padding: .5rem .75rem; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
th { position: sticky; top: 0; z-index: 1; background: #F5F7FB; font-weight: 600; white-space: nowrap; }
th button { border: 0; background: none; cursor: pointer; font-weight: 600; padding: 0; display: inline-flex; gap: .25rem; align-items: center; }
th small { display: block; font-weight: 400; font-size: .6875rem; color: var(--text3); }
td { max-width: 22rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
tbody tr { cursor: pointer; }
tbody tr:hover td { background: var(--soft); }
.muted { color: var(--text3); }
.yes { color: var(--ok); font-weight: 600; }
.no { color: var(--text3); }
.tag { display: inline-block; padding: .0625rem .5rem; border-radius: 999px; background: var(--soft); color: var(--primary); font-size: .75rem; font-weight: 600; }
.pager { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.pager button { min-height: 2.75rem; padding: 0 1rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); cursor: pointer; }
.pager button:disabled { opacity: .5; cursor: default; }
.empty { padding: 2rem; text-align: center; color: var(--text3); }
dialog { width: min(48rem, 100% - 2rem); max-height: 90dvh; margin: auto; border: 0; border-radius: 1.25rem; padding: 0; box-shadow: 0 14px 32px rgb(14 26 58 / .2); }
dialog::backdrop { background: rgb(11 22 64 / .45); }
.detail { padding: 1.25rem; display: grid; gap: 1rem; }
.detail-head { display: flex; justify-content: space-between; gap: 1rem; align-items: center; }
.detail-head h3 { font-size: 1.125rem; overflow-wrap: anywhere; }
.detail-head button { min-height: 2.75rem; padding: 0 1rem; border: 1px solid var(--line); border-radius: 999px; background: #fff; cursor: pointer; }
.detail dl { display: grid; grid-template-columns: minmax(0, 12rem) minmax(0, 1fr); border: 1px solid var(--line); border-radius: .75rem; overflow: hidden; }
.detail dt, .detail dd { padding: .5rem .75rem; border-top: 1px solid var(--line); min-width: 0; overflow-wrap: anywhere; }
.detail dt { background: #F5F7FB; color: var(--text2); font-size: .875rem; }
.detail dt small { display: block; color: var(--text3); font-size: .6875rem; }
.detail dl > :nth-child(1), .detail dl > :nth-child(2) { border-top: 0; }
.detail pre { white-space: pre-wrap; word-break: break-word; font-size: .8125rem; background: #F5F7FB; padding: .5rem; border-radius: .5rem; max-height: 18rem; overflow: auto; }
.hist { display: grid; gap: .375rem; list-style: none; }
.hist li { display: grid; grid-template-columns: minmax(0, 9.5rem) minmax(0, 1fr); gap: .75rem; font-size: .875rem; }
.hist time { color: var(--text3); }
.hist small { color: var(--text3); }
.hist em { color: var(--text2); font-style: normal; }
@media (max-width: 30em) { .hist li { grid-template-columns: minmax(0, 1fr); gap: 0; } }
.lock { display: inline-flex; gap: .375rem; align-items: center; font-size: .75rem; color: rgb(214 226 255 / .85); }
@media (min-width: 60em) {
  .app { grid-template-columns: max(16rem, 18vw) minmax(0, 1fr); }
  .side { position: sticky; top: 0; height: 100dvh; overflow-y: auto; padding: 1.25rem; }
  .tables { flex-direction: column; overflow: visible; }
  .main { padding: 1.5rem max(1.5rem, 2vw); }
}
@media (max-width: 30em) { .detail dl { grid-template-columns: minmax(0, 1fr); } .detail dd { border-top: 0; padding-top: 0; } }
`;

const JS = `
const $ = (s) => document.querySelector(s);
const h = (tag, props, ...kids) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); } for (const c of kids.flat(Infinity)) { if (c == null || c === false) continue; el.append(c instanceof Node ? c : document.createTextNode(String(c))); } return el; };
const state = { table: '', search: '', sort: '', dir: 'desc', page: 1, data: null };
const STATUS = { submitted: 'ส่งเรื่องแล้ว', processing: 'กำลังดำเนินการ', approved: 'อนุมัติแล้ว', attention: 'ต้องแก้ไข', cancelled: 'ยกเลิกแล้ว', rejected: 'ไม่อนุมัติ' };
const ROLE = { student: 'นักศึกษา', teacher: 'อาจารย์', staff: 'เจ้าหน้าที่', admin: 'ผู้ดูแลระบบ' };
const KIND = { issued: 'มหาวิทยาลัยออกให้', form: 'แบบฟอร์ม', student: 'นักศึกษาแนบ' };
const REF = { user_id: 'users', owner_id: 'users', advisor_id: 'users', item_id: 'items', request_id: 'requests', category_id: 'categories' };
const refName = (col, v) => { const map = REF[col.name] && state.data && state.data.refs[REF[col.name]]; return map && map[v] ? map[v] : null; };
/** One line per history entry: when, what, who, note. */
function historyList(list) {
  const what = (e) => e.type === 'message' ? 'ข้อความจาก' + (e.from === 'staff' ? 'เจ้าหน้าที่' : 'นักศึกษา') + ': ' + (e.text || '')
    : e.type === 'form' ? 'กรอกแบบฟอร์มออนไลน์ (' + Object.keys(e.answers || {}).length + ' คำตอบ)'
    : e.type === 'assign' ? (e.to ? 'รับเรื่อง: ' + (e.toName || '') : 'ปล่อยเรื่อง')
    : (e.resubmitted ? 'แก้แล้วส่งอีกครั้ง' : (STATUS[e.status] || e.status));
  return h('ol', { class: 'hist' }, list.map((e) => h('li', {}, h('time', {}, e.at ? fmtDate(e.at) : ''),
    h('span', {}, what(e), e.byName && e.type !== 'assign' ? h('small', {}, ' · ' + e.byName) : null, e.note ? h('em', {}, ' — ' + e.note) : null))));
}
const api = async (path) => { const r = await fetch(path, { headers: { 'X-Viewer': '1' } }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status); return r.json(); };
const isDate = (v) => typeof v === 'string' && /^\\d{4}-\\d{2}-\\d{2}T/.test(v);
const fmtDate = (v) => new Date(v).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
/** A short, readable cell. */
function cell(col, v) {
  if (col.hidden) return h('span', { class: 'muted' }, '(ซ่อนไว้)');
  if (v === null || v === undefined || v === '') return h('span', { class: 'muted' }, '—');
  if (typeof v === 'boolean') return h('span', { class: v ? 'yes' : 'no' }, v ? 'ใช่' : 'ไม่');
  if (col.name === 'status' && STATUS[v]) return h('span', { class: 'tag' }, STATUS[v]);
  if (col.name === 'role' && ROLE[v]) return ROLE[v];
  if (col.name === 'kind' && KIND[v]) return KIND[v];
  if (refName(col, v)) return refName(col, v);
  if (isDate(v)) return fmtDate(v);
  if (Array.isArray(v)) return h('span', { class: 'muted' }, v.length ? v.length + ' รายการ' : '—');
  if (typeof v === 'object') { if (v.th || v.en) return v.th || v.en; return h('span', { class: 'muted' }, Object.keys(v).length + ' ช่อง'); }
  return String(v);
}
function full(col, v) {
  if (col.hidden) return h('span', { class: 'muted' }, 'ซ่อนไว้ ไม่ส่งออกจากฐานข้อมูล (รหัสผ่าน/ความลับ/เนื้อไฟล์)');
  if (v === null || v === undefined || v === '') return h('span', { class: 'muted' }, '—');
  if (isDate(v)) return fmtDate(v) + '  (' + v + ')';
  if (refName(col, v)) return refName(col, v) + '  (' + v + ')';
  if (Array.isArray(v) && !v.length) return h('span', { class: 'muted' }, '—');
  if (col.name === 'history' && Array.isArray(v)) return historyList(v);
  if (typeof v === 'object') return h('pre', {}, JSON.stringify(v, null, 2));
  const c = cell(col, v);
  return typeof c === 'string' ? c : c.textContent;
}
async function loadTables() {
  const list = await api('/api/tables');
  const nav = $('#tables');
  nav.replaceChildren(...list.map((t) => h('button', { type: 'button', 'data-name': t.name, 'aria-current': String(t.name === state.table), onclick: () => open(t.name) },
    h('span', {}, t.label), h('small', {}, t.count.toLocaleString('th-TH')))));
  if (!state.table && list.length) open(list[0].name);
}
async function open(name) {
  if (name !== state.table) { state.table = name; state.search = ''; state.sort = ''; state.dir = 'desc'; state.page = 1; $('#q').value = ''; }
  document.querySelectorAll('#tables button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.name === name)));
  await load();
}
async function load() {
  const p = new URLSearchParams({ table: state.table, q: state.search, sort: state.sort, dir: state.dir, page: String(state.page) });
  const d = await api('/api/rows?' + p);
  state.data = d; state.sort = d.sort; state.dir = d.dir;
  $('#title').textContent = d.label;
  const from = d.total ? (d.page - 1) * d.pageSize + 1 : 0;
  $('#meta').textContent = 'ทั้งหมด ' + d.total.toLocaleString('th-TH') + ' แถว' + (d.total ? ' · แสดง ' + from + '–' + Math.min(d.total, d.page * d.pageSize) : '') + ' · ชื่อตารางจริง: ' + d.table;
  // The internal id is least useful to read: it goes last.
  const shown = d.columns.filter((c) => !c.hidden).sort((a, b) => (a.name === 'id') - (b.name === 'id'));
  const head = h('tr', {}, shown.map((c) => h('th', { scope: 'col', 'aria-sort': c.name === d.sort ? (d.dir === 'asc' ? 'ascending' : 'descending') : null },
    h('button', { type: 'button', onclick: () => { state.dir = state.sort === c.name && state.dir === 'desc' ? 'asc' : 'desc'; state.sort = c.name; state.page = 1; load(); } },
      c.label, c.name === d.sort ? (d.dir === 'asc' ? ' ▲' : ' ▼') : ''), c.label !== c.name ? h('small', {}, c.name) : null)));
  const body = d.rows.length
    ? d.rows.map((row) => h('tr', { tabindex: '0', onclick: () => detail(row), onkeydown: (e) => { if (e.key === 'Enter') detail(row); } }, shown.map((c) => h('td', { title: typeof row[c.name] === 'string' ? row[c.name] : null }, cell(c, row[c.name])))))
    : [h('tr', {}, h('td', { class: 'empty', colspan: String(shown.length) }, state.search ? 'ไม่พบ "' + state.search + '"' : 'ตารางนี้ยังไม่มีข้อมูล'))];
  $('#grid').replaceChildren(h('thead', {}, head), h('tbody', {}, body));
  const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
  $('#prev').disabled = d.page <= 1; $('#next').disabled = d.page >= pages;
  $('#pageinfo').textContent = 'หน้า ' + d.page + ' / ' + pages;
}
function detail(row) {
  const d = state.data;
  const title = row.reference || row.name || (row.title && (row.title.th || row.title.en)) || row.student_id || row.id || '';
  const dlg = h('dialog', { 'aria-labelledby': 'dt' }, h('div', { class: 'detail' },
    h('div', { class: 'detail-head' }, h('h3', { id: 'dt' }, d.label + (title ? ': ' + title : '')), h('button', { type: 'button', onclick: () => dlg.close() }, 'ปิด')),
    h('dl', {}, d.columns.map((c) => [h('dt', {}, c.label, c.label !== c.name ? h('small', {}, c.name) : null), h('dd', {}, full(c, row[c.name]))]))));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg); dlg.showModal();
}
let timer;
$('#q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { state.search = e.target.value.trim(); state.page = 1; load(); }, 250); });
$('#prev').addEventListener('click', () => { state.page -= 1; load(); });
$('#next').addEventListener('click', () => { state.page += 1; load(); });
$('#refresh').addEventListener('click', () => { loadTables(); load(); });
loadTables().catch((e) => { $('#meta').textContent = 'ต่อฐานข้อมูลไม่ได้: ' + e.message; });
`;

const HTML = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>ดูฐานข้อมูล Scholaryx</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<div class="app">
  <aside class="side">
    <h1>ฐานข้อมูล Scholaryx</h1>
    <p class="lock">🔒 อ่านอย่างเดียว · เปิดได้เฉพาะเครื่องนี้</p>
    <p>เลือกตารางที่อยากดู · กดที่แถวเพื่อดูทุกช่อง</p>
    <nav class="tables" id="tables" aria-label="ตาราง"></nav>
  </aside>
  <main class="main">
    <div class="head">
      <h2 id="title">กำลังโหลด…</h2>
      <label class="search"><span aria-hidden="true">🔍</span><span hidden>ค้นหา</span>
        <input type="search" id="q" placeholder="ค้นหาในตารางนี้ เช่น ชื่อ รหัส เลขที่เรื่อง" autocomplete="off"></label>
    </div>
    <p class="meta" id="meta" aria-live="polite"></p>
    <div class="grid-wrap"><table id="grid"></table></div>
    <div class="pager"><button type="button" id="prev">‹ ก่อนหน้า</button><span id="pageinfo" class="meta"></span><button type="button" id="next">ถัดไป ›</button><button type="button" id="refresh">โหลดใหม่</button></div>
  </main>
</div>
<script src="/app.js"></script>
</body>
</html>`;

// ---------- server ----------

const COOKIE = 'scx_viewer';
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const LOCKED = `<!doctype html>
<html lang="th">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>ดูฐานข้อมูล Scholaryx</title></head>
<body>
<h1>เปิดจากลิงก์ที่ npm run db:view แสดงตอนเริ่ม</h1>
<p>ลิงก์ใช้ได้ครั้งเดียว ในเบราว์เซอร์เดียว ถ้าใช้ไปแล้ว ให้หยุดแล้วรัน npm run db:view ใหม่ เพื่อรับลิงก์ใหม่</p>
<p lang="en">Open the link npm run db:view printed when it started. It works once, in one browser: to get a new one, stop and run npm run db:view again.</p>
</body>
</html>`;

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, ...extra });
  res.end(body);
}

const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function createViewer({ token, data }) {
  let unused = String(token || '');
  const sessions = new Set();
  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    // Only this computer, by its own name (stops a web page elsewhere from pointing a hostname at 127.0.0.1).
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    if (req.method !== 'GET') return send(res, 405, 'text/plain; charset=utf-8', 'Read only');
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname === '/' && url.searchParams.has('token')) {
      const extra = { Location: '/' };
      if (unused && sameText(url.searchParams.get('token'), unused)) {
        unused = '';
        const session = crypto.randomBytes(32).toString('base64url');
        sessions.add(session);
        extra['Set-Cookie'] = `${COOKIE}=${session}; Path=/; HttpOnly; SameSite=Strict`;
      }
      return send(res, 303, 'text/plain; charset=utf-8', '', extra);
    }
    if (!sessions.has(parseCookies(req.headers.cookie)[COOKIE] || '')) return send(res, 401, 'text/html; charset=utf-8', LOCKED);
    if (url.pathname.startsWith('/api/') && req.headers['x-viewer'] !== '1') return send(res, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'forbidden' }));
    try {
      if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', HTML);
      if (url.pathname === '/app.css') return send(res, 200, 'text/css; charset=utf-8', CSS);
      if (url.pathname === '/app.js') return send(res, 200, 'text/javascript; charset=utf-8', JS);
      if (url.pathname === '/api/tables') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(await data.tables()));
      if (url.pathname === '/api/rows') {
        const rows = await data.rowsOf(String(url.searchParams.get('table') || ''), {
          search: String(url.searchParams.get('q') || '').slice(0, 100),
          sort: String(url.searchParams.get('sort') || ''),
          dir: url.searchParams.get('dir') === 'asc' ? 'asc' : 'desc',
          page: Math.min(100000, Number(url.searchParams.get('page')) || 1),
        });
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(rows));
      }
      return send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'not_found' }));
    } catch (err) {
      send(res, err.status || 500, 'application/json; charset=utf-8', JSON.stringify({ error: err.status ? err.message : 'database_error' }));
      if (!err.status) console.error(err.message);
    }
  });
  return server;
}

if (require.main === module) {
  loadSecretsEnv(ROOT);
  const port = Number(process.env.SCX_DB_VIEWER_PORT) || 5051;
  pool = viewerPool();
  const token = crypto.randomBytes(24).toString('base64url');
  const server = createViewer({ token, data: { tables, rowsOf } });
  pool.query('SELECT 1').then(() => {
    server.listen(port, '127.0.0.1', () => {
      console.log(`Database viewer (read-only): http://127.0.0.1:${port}/?token=${token}`);
      console.log('The link works once, in one browser. For a new one, stop this and run npm run db:view again.');
    });
  }).catch((err) => {
    console.error(`Cannot reach the database: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { createViewer };
