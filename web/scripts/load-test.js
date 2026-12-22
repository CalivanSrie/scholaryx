'use strict';

/**
 * Load test on PostgreSQL with a university-size data set. A tool for people who run Scholaryx; not part of npm run check.
 *
 *   node scripts/load-test.js seed --db <url> --admissions-db <url> [--students 30000 --teachers 1500 ...]
 *   node scripts/load-test.js run  --db <url> --admissions-db <url> [--duration 120 --student-users 80 ...]
 *   node scripts/load-test.js all  ...   seed, then run
 *   node scripts/load-test.js confirm --db <url> --admissions-db <url>   confirm the seeded registrar and staff rights again
 *
 * seed empties both databases (their names must contain "load"), loads the demo accounts with
 * scripts/setup-postgres.js --demo, lets the server set up its tables and roles, then adds the
 * university in bulk. run starts the server on that data, signs in virtual users of every role and sends
 * the pages' main requests for --duration seconds. It prints p50/p95/p99 per route, throughput, errors,
 * the statements per request and the slowest SQL (timed inside the server by scripts/lib/load-sql-timer.js).
 * Options: node scripts/load-test.js --help
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'load-test-password';
const DEFAULTS = {
  students: 30000, teachers: 1500, staff: 300, registrars: 20, faculties: 10, departments: 6, sections: 3000, terms: 8, perTerm: 6,
  requests: 2, accessRows: 400000, signIns: 150000, gradeAudit: 100000, auditLines: 20000, announcements: 300, applications: 5000,
  duration: 120, studentUsers: 80, teacherUsers: 20, staffUsers: 12, registrarUsers: 4, adminUsers: 3, think: 400, rampSeconds: 10, pool: 0, processes: 1,
};
const HELP = `Options (defaults shown):
  --db URL --admissions-db URL   PostgreSQL databases (names must contain "load"; both are emptied by seed)
  --work DIR                     private folder, uploads and results [${path.join(os.tmpdir(), 'scx-load-<db>')}]
  seed: ${Object.entries(DEFAULTS).slice(0, 16).map(([k, v]) => `--${kebab(k)} ${v}`).join(' ')}
  run:  ${Object.entries(DEFAULTS).slice(16).map(([k, v]) => `--${kebab(k)} ${v}`).join(' ')}
        --pool N sets the server's PostgreSQL pool size (0 = the server's default); --out FILE writes the results as JSON;
        --processes N starts N server processes on the same databases and sends each request to the next one in turn
        (sign-ins are shared through the database; the SQL timings come from the first process only);
        --trace REGEX keeps the call stacks of the SQL statements that match (in sql.json of the work folder);
        --profile yes writes a CPU profile of the server (.cpuprofile in the work folder, for Chrome DevTools)`;

function kebab(s) {
  return s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function parseArgs(argv) {
  const out = { cmd: argv[0], ...DEFAULTS };
  for (let i = 1; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (!m) throw new Error(`Unknown argument ${argv[i]}`);
    const key = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const value = argv[++i];
    if (value === undefined) throw new Error(`--${m[1]} needs a value`);
    if (key in DEFAULTS) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) throw new Error(`--${m[1]} must be a number`);
      out[key] = n;
    } else if (['db', 'admissionsDb', 'work', 'out', 'trace', 'profile'].includes(key)) out[key] = value;
    else throw new Error(`Unknown option --${m[1]}`);
  }
  return out;
}

function dbName(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    return '';
  }
}

function checkTargets(o) {
  for (const [flag, url] of [['--db', o.db], ['--admissions-db', o.admissionsDb]]) {
    const name = dbName(url || '');
    if (!url || !name) throw new Error(`${flag} must be a PostgreSQL address`);
    if (!/load/.test(name) || !/^[A-Za-z0-9_]{1,63}$/.test(name)) throw new Error(`Refusing ${flag} "${name}": the name must contain "load" (this tool empties it).`);
    for (const other of ['SCX_DB_URL', 'SCX_DB_TEST_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_DEMO_DB_URL']) {
      if (process.env[other] && dbName(process.env[other]) === name) throw new Error(`Refusing ${flag}: it is the database in ${other}.`);
    }
  }
  if (dbName(o.db) === dbName(o.admissionsDb)) throw new Error('--db and --admissions-db must be two databases.');
  if (o.sections % o.faculties || o.teachers % o.faculties || o.staff % o.faculties) throw new Error('--sections, --teachers and --staff must be multiples of --faculties.');
  if (o.perTerm > o.sections / o.faculties) throw new Error('--per-term is larger than the sections of one faculty.');
  o.work = o.work || path.join(os.tmpdir(), `scx-load-${dbName(o.db)}`);
}

const ssl = () => (process.env.SCX_DB_SSL === 'off' || process.env.SCX_DB_SSL === '0' || !process.env.SCX_DB_SSL ? false : { rejectUnauthorized: false });

async function client(url) {
  const pg = require('pg');
  const c = new pg.Client({ connectionString: url, ssl: ssl() });
  await c.connect();
  return c;
}

function dirs(o) {
  return {
    private: path.join(o.work, 'private'),
    uploads: path.join(o.work, 'uploads'),
    forms: path.join(o.work, 'forms'),
    site: path.join(o.work, 'site'),
    backups: path.join(o.work, 'backups'),
    key: path.join(o.work, 'admissions.key'),
    log: path.join(o.work, 'server.log'),
    sql: path.join(o.work, 'sql.json'),
  };
}

function serverEnv(o, extra = {}) {
  const d = dirs(o);
  const env = {
    ...process.env, SCX_NO_DOTENV: '1', NODE_ENV: 'development', HOST: '127.0.0.1', SCX_DB_ADAPTER: 'postgres', SCX_DB_URL: o.db, SCX_ADMISSIONS_DB_URL: o.admissionsDb,
    SCX_DB_SSL: process.env.SCX_DB_SSL || 'off', SCX_PRIVATE_DIR: d.private, SCX_UPLOAD_DIR: d.uploads, SCX_FORMS_DIR: d.forms, SCX_SITE_DIR: d.site, SCX_BACKUP_DIR: d.backups,
    SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real', SCX_SEED_FILE: path.join(ROOT, 'scripts', 'fixtures', 'seed.json'),
    SCX_ADMISSIONS_KEY: fs.existsSync(d.key) ? fs.readFileSync(d.key, 'utf8').trim() : '',
    ...extra,
  };
  for (const k of ['SCX_DB_TEST_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_FEATURES_OFF']) delete env[k];
  return env;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = require('node:net').createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer(o, { timer = false, extra = {} } = {}) {
  const port = await freePort();
  const d = dirs(o);
  const args = [...(timer ? ['--require', path.join(__dirname, 'lib', 'load-sql-timer.js')] : []), ...(timer && o.profile ? ['--cpu-prof', `--cpu-prof-dir=${o.work}`] : []), 'server/index.js'];
  const env = serverEnv(o, { PORT: String(port), ...(timer ? { SCX_LOAD_SQL_OUT: d.sql } : {}), ...(o.trace ? { SCX_LOAD_SQL_STACK: o.trace } : {}), ...extra });
  const dbFile = path.join(d.private, 'config', 'database.json');
  if (o.pool) fs.writeFileSync(dbFile, JSON.stringify({ postgres: { poolSize: o.pool } }));
  else fs.rmSync(dbFile, { force: true });
  if (timer) fs.rmSync(d.sql, { force: true });
  const log = fs.openSync(d.log, 'a');
  const started = Date.now();
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', log, log] });
  let exited = null;
  child.on('exit', (code) => {
    exited = code;
  });
  for (let i = 0; i < 6000; i++) {
    if (exited !== null) throw new Error(`The server stopped while starting; see ${d.log}`);
    const ok = await new Promise((resolve) => {
      const r = http.get({ host: '127.0.0.1', port, path: '/api/branding', timeout: 2000 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      r.on('error', () => resolve(false));
      r.on('timeout', () => r.destroy());
    });
    if (ok) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const startMs = Date.now() - started;
  return {
    port,
    startMs,
    async stop() {
      if (exited !== null) return;
      child.kill('SIGTERM');
      await new Promise((r) => {
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          r();
        }, 15000);
        child.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
      fs.closeSync(log);
    },
  };
}

function prepareWork(o) {
  const d = dirs(o);
  fs.rmSync(o.work, { recursive: true, force: true });
  for (const p of [d.private, d.uploads, d.forms, d.site]) fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  require('./lib/fixtures').useSampleConfig(d.private);
  fs.cpSync(path.join(ROOT, 'scripts', 'fixtures', 'files'), d.forms, { recursive: true });
  const appFile = path.join(d.private, 'config', 'app.json');
  const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
  app.security = {
    ...(app.security || {}),
    loginMaxAttemptsPerAddress: 1000000,
    rateLimits: { ...((app.security || {}).rateLimits || {}), api: { perAccount: 300, perAddress: 1000000, windowMinutes: 1 } },
  };
  fs.writeFileSync(appFile, JSON.stringify(app, null, 2));
  fs.writeFileSync(path.join(d.private, 'settings.json'), JSON.stringify({ features: { admissions: true } }), { mode: 0o600 });
  fs.writeFileSync(d.key, crypto.randomBytes(32).toString('base64url'), { mode: 0o600 });
}

const FIRST = ['สมชาย', 'สมหญิง', 'วิชัย', 'ปิยะ', 'อรุณี', 'กิตติ', 'จิรายุ', 'ณัฐพล', 'พิมพ์ชนก', 'ธนา', 'อนุชา', 'สุภาวดี', 'ชยพล', 'ศิริพร', 'ปวีณา', 'ภาณุ', 'วรรณา', 'เอกชัย', 'กมลชนก', 'ธีรวัฒน์', 'นภา', 'พงศกร', 'รัตนา', 'สุรเชษฐ์', 'อัญชลี', 'ชนิดา', 'ทศพล', 'บุษบา', 'ประยุทธ', 'มานพ', 'ยุพิน', 'ลลิตา', 'วีระ', 'ศักดิ์ชัย', 'สายสุนีย์', 'หทัย', 'อำนาจ', 'เกศินี', 'ไพโรจน์', 'โสภา'];
const LAST = ['ใจดี', 'ทองดี', 'ศรีสุข', 'มีชัย', 'บุญมา', 'แก้วงาม', 'สุขสันต์', 'รุ่งเรือง', 'วงศ์ไทย', 'พรหมมา', 'จันทร์เพ็ญ', 'ทองคำ', 'นาคสวัสดิ์', 'ปัญญาดี', 'มั่นคง', 'รักไทย', 'ศรีวงศ์', 'สมบูรณ์', 'อินทร์แก้ว', 'เจริญผล'];
const LETTERS = ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F'];
const POINTS = [4, 3.5, 3, 2.5, 2, 1.5, 1, 0];

function termList(n) {
  const out = [];
  let year = 2569;
  let code = 2;
  for (let i = 0; i < n; i++) {
    out.unshift({ id: `${year}-${code}`, year, code: String(code) });
    if (code === 2) code = 1;
    else {
      code = 2;
      year -= 1;
    }
  }
  return out;
}

async function bulkMain(o, c, log) {
  const step = async (label, sql, params = []) => {
    const t = Date.now();
    const r = await c.query(sql, params);
    log(`  ${label}: ${r.rowCount ?? ''} rows, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  };
  const { hashPassword } = require('../server/lib/password');
  const hash = await hashPassword(PASSWORD);
  const { rows: [root] } = await c.query("SELECT id FROM scx_org_units WHERE kind = 'university' LIMIT 1");
  const { rows: [campus] } = await c.query("SELECT id FROM scx_org_units WHERE kind = 'campus' ORDER BY sort, id LIMIT 1");
  const items = (await c.query('SELECT id FROM scx_items ORDER BY id')).rows.map((r) => r.id);
  const terms = termList(o.terms);
  const current = terms[terms.length - 1].id;
  const closed = terms.slice(0, -1).map((t) => t.id);
  const regTerm = `${terms[terms.length - 1].year + 1}-1`;
  const NF = o.faculties;
  const ND = o.departments;
  const NC = NF * ND * 10;
  const perFacultyTeachers = o.teachers / NF;
  const perFacultyStaff = o.staff / NF;
  const fname = (f) => `'คณะทดสอบโหลด ' || ${f}`;
  const today = new Date().toISOString().slice(0, 10);
  const later = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const before = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);

  await step('faculties', `INSERT INTO scx_org_units (id, kind, parent_id, code, name, subtype, sort)
    SELECT 'ou_lf' || f, 'faculty', $1, 'lf' || f, jsonb_build_object('th', ${fname('f')}, 'en', 'Load Faculty ' || f), 'faculty', 100 + f FROM generate_series(1, $2::int) f`, [campus.id, NF]);
  await step('departments', `INSERT INTO scx_org_units (id, kind, parent_id, code, name, sort)
    SELECT 'ou_ld' || f || '_' || d, 'department', 'ou_lf' || f, 'ld' || f || '_' || d, jsonb_build_object('th', 'ภาควิชาทดสอบ ' || f || '-' || d, 'en', 'Load Department ' || f || '-' || d), d
    FROM generate_series(1, $1::int) f, generate_series(1, $2::int) d`, [NF, ND]);

  const nameExpr = (n) => `(ARRAY[${FIRST.map((x) => `'${x}'`).join(',')}])[(${n}) % ${FIRST.length} + 1] || ' ' || (ARRAY[${LAST.map((x) => `'${x}'`).join(',')}])[((${n}) / ${FIRST.length}) % ${LAST.length} + 1]`;
  await step('teachers', `INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, org_unit_id, teaching)
    SELECT 'lt' || m, 'T' || lpad(m::text, 6, '0'), 'lt' || m || '@load.example.edu', 'อ.' || ${nameExpr('m * 7 + 3')}, ${fname('(m % $2 + 1)')}, 'teacher', $1,
      'ou_ld' || (m % $2 + 1) || '_' || ((m / $2) % $3 + 1),
      jsonb_build_object('faculties', jsonb_build_array(${fname('(m % $2 + 1)')}), 'department', 'ภาควิชาทดสอบ ' || (m % $2 + 1) || '-' || ((m / $2) % $3 + 1))
    FROM generate_series(0, $4::int - 1) m`, [hash, NF, ND, o.teachers]);
  await step('students', `INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, org_unit_id, advisor_id, advisor_records, created_at)
    SELECT 'ls' || n, (66000000 + n)::text, 'ls' || n || '@load.example.edu', ${nameExpr('n')}, ${fname('(n % $2 + 1)')}, 'student', $1,
      'ou_ld' || (n % $2 + 1) || '_' || ((n / $2) % $3 + 1),
      'lt' || (((n / $2) % $5) * $2 + n % $2), CASE WHEN n % 20 = 0 THEN NULL ELSE 'lt' || (((n / $2) % $5) * $2 + n % $2) END,
      now() - ((n % 1460) || ' days')::interval
    FROM generate_series(0, $4::int - 1) n`, [hash, NF, ND, o.students, perFacultyTeachers]);
  await step('staff', `INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, org_unit_id, staff_faculties)
    SELECT 'lst' || k, 'S' || lpad(k::text, 5, '0'), 'lst' || k || '@load.example.edu', 'จนท.' || ${nameExpr('k * 11 + 5')}, ${fname('(k % $2 + 1)')}, 'staff', $1,
      'ou_lf' || (k % $2 + 1), jsonb_build_array(${fname('(k % $2 + 1)')})
    FROM generate_series(0, $3::int - 1) k`, [hash, NF, o.staff]);
  await step('registrars', `INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, org_unit_id)
    SELECT 'lrg' || k, 'R' || lpad(k::text, 4, '0'), 'lrg' || k || '@load.example.edu', 'ทะเบียน ' || ${nameExpr('k * 13 + 1')}, 'สำนักทะเบียน', 'registrar', $1, $2
    FROM generate_series(0, $3::int - 1) k`, [hash, root.id, o.registrars]);
  await step('roles', `INSERT INTO scx_user_roles (user_id, role_id, scope_unit_id)
    SELECT u.id, CASE u.role WHEN 'student' THEN 'student' WHEN 'teacher' THEN 'teacher' WHEN 'staff' THEN 'staff' ELSE 'registrar' END,
      CASE WHEN u.role = 'registrar' THEN $1 ELSE (SELECT parent_id FROM scx_org_units p WHERE p.id = u.org_unit_id AND p.kind = 'department') END
    FROM scx_users u WHERE u.id ~ '^l(s|t|st|rg)[0-9]+$'`, [root.id]);
  await c.query(`UPDATE scx_user_roles SET scope_unit_id = u.org_unit_id FROM scx_users u WHERE u.id = scx_user_roles.user_id AND scx_user_roles.scope_unit_id IS NULL AND u.id ~ '^lst[0-9]+$'`);

  const allTerms = [...terms.map((t) => ({ ...t, status: t.id === current ? 'teaching' : 'closed' })), { id: regTerm, year: terms[terms.length - 1].year + 1, code: '1', status: 'registration' }];
  for (const t of allTerms) {
    await c.query(`INSERT INTO scx_terms (id, year, code, name, kind, status, imported_at) VALUES ($1, $2, $3, $4, 'regular', $5, now())
      ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`, [t.id, t.year, t.code, JSON.stringify({ th: `ภาคเรียนที่ ${t.code}/${t.year}`, en: `Semester ${t.code}/${t.year}` }), t.status]);
  }
  await c.query(`INSERT INTO scx_calendar_events (id, term_id, kind, name, starts_on, ends_on) VALUES ('ce_load_reg', $1, 'registration', '{"th":"ลงทะเบียน","en":"Registration"}', $2, $3)
    ON CONFLICT (id) DO NOTHING`, [regTerm, before, later]);
  await c.query(`INSERT INTO scx_calendar_events (id, term_id, kind, name, starts_on, ends_on) VALUES ('ce_load_add', $1, 'add_drop', '{"th":"เพิ่มถอน","en":"Add and drop"}', $2, $3)
    ON CONFLICT (id) DO NOTHING`, [regTerm, before, later]);
  log(`  terms: ${allTerms.map((t) => `${t.id} ${t.status}`).join(', ')} (calendar window ${before} to ${later}, today ${today})`);

  await step('courses', `INSERT INTO scx_courses (code, name, credits, unit_id, faculty, description)
    SELECT 'LC' || lpad(k::text, 4, '0'), jsonb_build_object('th', 'วิชาทดสอบ ' || k, 'en', 'Load course ' || k), 3,
      'ou_ld' || (k % $1 + 1) || '_' || ((k / $1) % $2 + 1), ${fname('(k % $1 + 1)')}, '{"th":"","en":""}'
    FROM generate_series(0, $3::int - 1) k`, [NF, ND, NC]);
  const sectionId = (term, k) => `${term} || '|' || 'LC' || lpad(((${k}) % ${NC})::text, 4, '0') || '|' || lpad(((${k}) / ${NC} + 1)::text, 3, '0')`;
  const termsArr = allTerms.map((t) => t.id);
  await step('sections', `INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, seats, schedule, unit_id)
    SELECT ${sectionId('t.id', 'k')}, t.id, 'LC' || lpad((k % $1)::text, 4, '0'), lpad((k / $1 + 1)::text, 3, '0'),
      jsonb_build_array('lt' || (((k / $2) % $3) * $2 + k % $2)), 70,
      jsonb_build_array(jsonb_build_object('day', k % 5 + 1, 'start', (ARRAY['08:00','09:30','13:00','15:00'])[k % 4 + 1], 'end', (ARRAY['09:20','12:00','15:50','17:50'])[k % 4 + 1], 'room', 'L-' || (k % 300))),
      'ou_ld' || (k % $2 + 1) || '_' || ((k / $2) % $4 + 1)
    FROM unnest($5::text[]) t(id), generate_series(0, $6::int - 1) k`, [NC, NF, perFacultyTeachers, ND, termsArr, o.sections]);

  const pick = (ti) => `((((n / ${NF}) * 7 + j * 61 + ${ti} * 13) % ${o.sections / NF}) * ${NF} + n % ${NF})`;
  const histTerms = terms.map((t) => t.id);
  await step('enrolments', `INSERT INTO scx_enrollments (section_id, user_id, term_id, status, source, changed_at)
    SELECT ${sectionId('t.id', pick('t.i'))}, 'ls' || n, t.id, 'enrolled', 'import', now() - ((${o.terms} - t.i) * 120 || ' days')::interval
    FROM unnest($1::text[]) WITH ORDINALITY t(id, i), generate_series(0, $2::int - 1) n, generate_series(0, $3::int - 1) j`, [histTerms, o.students, o.perTerm]);
  await step('grade sheets', `INSERT INTO scx_grade_sheets (section_id, term_id, course_code, unit_id, status)
    SELECT id, term_id, course_code, unit_id, 'published' FROM scx_sections WHERE term_id = ANY($1::text[]) ON CONFLICT DO NOTHING`, [closed]);
  await step('grades', `INSERT INTO scx_grades (id, user_id, term_id, section_id, course_code, unit_id, letter, status, version, published_at, data)
    SELECT 'lg_' || t.i || '_' || n || '_' || j, 'ls' || n, t.id, ${sectionId('t.id', pick('t.i'))}, 'LC' || lpad((${pick('t.i')} % ${NC})::text, 4, '0'),
      'ou_ld' || (n % ${NF} + 1) || '_' || ((n / ${NF}) % ${ND} + 1), (ARRAY['${LETTERS.join("','")}'])[g.x + 1], 'current', 1, now() - ((${o.terms} - t.i) * 120 - 100 || ' days')::interval,
      jsonb_build_object('credits', 3, 'points', (ARRAY[${POINTS.join(',')}])[g.x + 1], 'gpa', true, 'earn', g.x < 7, 'register', true, 'source', 'import',
        'courseName', jsonb_build_object('th', 'วิชาทดสอบ ' || (${pick('t.i')} % ${NC}), 'en', 'Load course ' || (${pick('t.i')} % ${NC})))
    FROM unnest($1::text[]) WITH ORDINALITY t(id, i), generate_series(0, $2::int - 1) n, generate_series(0, $3::int - 1) j,
      LATERAL (SELECT ((n * 7 + j * 3 + t.i::int) % 11) AS r) h, LATERAL (SELECT CASE WHEN h.r < 8 THEN h.r ELSE h.r - 8 END AS x) g`, [closed, o.students, o.perTerm]);
  await step('grade audit', `INSERT INTO scx_grade_audit (id, at, by_id, section_id, user_id, what, from_value, to_value)
    SELECT 'la' || i, now() - ((i % 900) || ' days')::interval, 'lt' || (i % $2), ${sectionId(`$3::text`, `(i % ${o.sections})`)}, 'ls' || (i % $4), 'letter', 'B', 'A'
    FROM generate_series(0, $1::int - 1) i`, [o.gradeAudit, o.teachers, closed[closed.length - 1] || current, o.students]);

  const staffFor = (n, shift) => `'lst' || ((((${n}) + ${shift}) % ${perFacultyStaff}) * ${NF} + (${n}) % ${NF})`;
  await step('requests', `INSERT INTO scx_requests (id, reference, user_id, item_id, status, note, history, created_at, updated_at)
    SELECT 'lr' || n || '_' || i, 'LD-' || n || '-' || i, 'ls' || n, ($1::text[])[(n + i * 5) % array_length($1::text[], 1) + 1], s.status, '',
      CASE s.status
        WHEN 'submitted' THEN jsonb_build_array(jsonb_build_object('at', a.c, 'status', 'submitted'))
        ELSE jsonb_build_array(jsonb_build_object('at', a.c, 'status', 'submitted'),
          jsonb_build_object('at', a.c + interval '1 day', 'status', 'processing', 'by', ${staffFor('n', 0)}, 'byName', 'เจ้าหน้าที่'),
          jsonb_build_object('at', a.c + interval '1 day 2 hours', 'type', 'message', 'from', 'staff', 'by', ${staffFor('n', 0)}, 'byName', 'เจ้าหน้าที่', 'text', 'กรุณาแนบเอกสารเพิ่มเติม'))
          || CASE WHEN s.status IN ('approved', 'cancelled', 'attention') THEN jsonb_build_array(jsonb_build_object('at', a.c + interval '2 days', 'status', s.status, 'by', ${staffFor('n', 0)}, 'byName', 'เจ้าหน้าที่')) ELSE '[]'::jsonb END
      END, a.c, a.c + CASE s.status WHEN 'submitted' THEN interval '0' WHEN 'processing' THEN interval '1 day 2 hours' ELSE interval '2 days' END
    FROM generate_series(0, $2::int - 1) n, generate_series(0, $3::int - 1) i,
      LATERAL (SELECT now() - (((n * 37 + i * 101) % 365) || ' days')::interval - ((n % 24) || ' hours')::interval AS c) a,
      LATERAL (SELECT (ARRAY['approved','approved','approved','approved','approved','approved','processing','submitted','attention','cancelled'])[(n * 3 + i) % 10 + 1] AS status) s`,
  [items, o.students, o.requests]);

  await step('announcements', `INSERT INTO scx_announcements (id, title, body, important, published_at, unit_id, audience, created_by)
    SELECT 'lan' || i, jsonb_build_object('th', 'ประกาศทดสอบ ' || i, 'en', 'Load announcement ' || i), jsonb_build_object('th', 'รายละเอียดประกาศ ' || i, 'en', 'Details ' || i),
      i % 25 = 0, now() - ((i % 200) || ' days')::interval, CASE WHEN i % 3 = 0 THEN 'ou_lf' || (i % $2 + 1) END,
      CASE WHEN i % 3 = 0 THEN jsonb_build_object('kind', 'units', 'unitIds', jsonb_build_array('ou_lf' || (i % $2 + 1))) ELSE '{"kind": "everyone"}'::jsonb END, 'lst0'
    FROM generate_series(0, $1::int - 1) i`, [o.announcements, NF]);
  await step('access log', `INSERT INTO scx_data_access (id, subject_id, viewer_id, viewer_kind, what, ref, unit_id, at)
    SELECT 'lda' || i, 'ls' || ((i * 7) % $2), CASE WHEN i % 3 = 0 THEN 'lt' || (i % $3) ELSE 'lst' || (i % $4) END, 'user',
      (ARRAY['advisors.advisee','fees.student','assistance.request','absences.request','activities.hours','transfer.request'])[i % 6 + 1], 'ref' || (i % 1000),
      'ou_ld' || (((i * 7) % $2) % $5 + 1) || '_' || ((((i * 7) % $2) / $5) % $6 + 1), now() - ((i % (180 * 24)) || ' hours')::interval
    FROM generate_series(0, $1::int - 1) i`, [o.accessRows, o.students, o.teachers, o.staff, NF, ND]);
  await step('sign-ins', `INSERT INTO scx_sign_ins (id, user_id, at, ok, reason, method, ip, device)
    SELECT 'lsi' || i, 'ls' || (i % $2), now() - ((i % (90 * 24)) || ' hours')::interval, i % 17 <> 0, CASE WHEN i % 17 = 0 THEN 'password' ELSE '' END, 'password',
      '10.' || (i % 250) || '.' || (i % 199) || '.' || (i % 97), 'Chrome on Windows'
    FROM generate_series(0, $1::int - 1) i`, [o.signIns, o.students]);
  await c.query('UPDATE scx_roles SET require_two_factor = false');
  await c.query('ANALYZE');
  return { regTerm, current, closed };
}

async function bulkAdmissions(o, log) {
  const { ConflictError } = require('../server/db');
  const adb = await require('../server/db/admissions/admissions-postgres')({ url: o.admissionsDb, ssl: ssl() }, { ConflictError });
  try {
    const rounds = [];
    for (let i = 1; i <= 3; i++) {
      const r = await adb.saveRound({ code: `LOAD-${i}`, status: i === 3 ? 'open' : 'closed', name: { th: `รอบทดสอบโหลด ${i}`, en: `Load round ${i}` },
        opensAt: new Date(Date.now() - (40 - i * 10) * 864e5).toISOString(), closesAt: new Date(Date.now() + (i === 3 ? 20 : -5) * 864e5).toISOString() });
      const p = await adb.saveProgramme({ roundId: r.id, seats: 400, waitlist: 100 });
      rounds.push({ r, p });
    }
    const t = Date.now();
    const each = Math.ceil(o.applications / rounds.length);
    await adb.pool.query(`INSERT INTO adm_applicants (id, email_hash) SELECT 'ac_load_' || g, 'load' || g FROM generate_series(1, $1::int) g ON CONFLICT DO NOTHING`, [each]);
    for (const [k, { r, p }] of rounds.entries()) {
      await adb.pool.query(`INSERT INTO adm_applications (id, number, round_id, programme_ids, applicant_id, status, sent_at, created_at, updated_at)
        SELECT 'aa_load_' || $1 || '_' || g, CASE WHEN g % 5 <> 0 THEN 'L' || $1 || '-' || lpad(g::text, 6, '0') END, $2, ARRAY[$3]::text[], 'ac_load_' || g,
          CASE WHEN g % 5 = 0 THEN 'draft' ELSE 'sent' END, CASE WHEN g % 5 = 0 THEN NULL ELSE now() - (g % 30 || ' days')::interval END, now() - (g % 40 || ' days')::interval, now()
        FROM generate_series(1, $4::int) g`, [k + 1, r.id, p.id, each]);
    }
    await adb.pool.query('ANALYZE');
    log(`  admissions: 3 rounds, ${each * rounds.length} applications, ${((Date.now() - t) / 1000).toFixed(1)} s`);
    return rounds.map(({ r }) => r.id);
  } finally {
    await adb.close();
  }
}

async function auditLines(n) {
  const { loadConfig } = require('../server/lib/config');
  const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
  const settings = createSettings({ appConfig: loadConfig().app, envState: loadSecretsEnv(ROOT) });
  const actions = ['settings_saved', 'user_updated', 'role_granted', 'backup_made', 'user_created'];
  for (let i = 0; i < n; i++) settings.audit({ action: actions[i % actions.length], name: `load ${i}`, by: `lst${i % 50}`, byName: 'Load test' });
}

/**
 * Confirms the protected rights (grades, records, class lists) of the seeded registrar and staff accounts, the way
 * an administrator's grant confirmation would, so their pages answer instead of 403 forbidden.
 */
async function confirmRights() {
  const { createDb } = require('../server/db');
  const { loadConfig } = require('../server/lib/config');
  const db = await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root: ROOT });
  try {
    const ids = [];
    for (const roleId of ['registrar', 'staff']) for (const u of await db.listUsers({ roleId, limit: 100000 })) if (/^(lrg|lst)\d+$/.test(u.id)) ids.push(u.id);
    await require('./lib/grant-keeper').confirmHolders(db, ids);
    console.log(`  confirmed protected rights for ${ids.length} registrar and staff accounts`);
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

function confirmStep(o) {
  const out = spawnSync(process.execPath, [__filename, 'confirm-rights'], { cwd: ROOT, env: serverEnv(o), stdio: 'inherit' });
  if (out.status !== 0) throw new Error('confirming the registrar and staff rights failed');
}

async function emptyDb(url) {
  const c = await client(url);
  try {
    await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public');
  } finally {
    await c.end();
  }
}

async function seed(o) {
  const log = (s) => console.log(s);
  const t0 = Date.now();
  await emptyDb(o.db);
  await emptyDb(o.admissionsDb);
  prepareWork(o);
  log(`Emptied ${dbName(o.db)} and ${dbName(o.admissionsDb)}; work folder ${o.work}`);
  const setup = spawnSync(process.execPath, [path.join('scripts', 'setup-postgres.js'), '--demo'], { cwd: ROOT, env: serverEnv(o), stdio: 'inherit' });
  if (setup.status !== 0) throw new Error('setup-postgres.js --demo failed');
  let s = await startServer(o);
  log(`First start (tables, roles, approval steps): ${(s.startMs / 1000).toFixed(1)} s`);
  await s.stop();
  const c = await client(o.db);
  let info;
  try {
    info = await bulkMain(o, c, log);
  } finally {
    await c.end();
  }
  info.rounds = await bulkAdmissions(o, log);
  const t = Date.now();
  const audit = spawnSync(process.execPath, [__filename, 'audit-lines', '--audit-lines', String(o.auditLines)], { cwd: ROOT, env: serverEnv(o), stdio: 'inherit' });
  if (audit.status !== 0) throw new Error('writing the admin audit lines failed');
  log(`  admin audit log: ${o.auditLines} lines, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  confirmStep(o);
  s = await startServer(o);
  log(`Second start on the full data (student records for every student): ${(s.startMs / 1000).toFixed(1)} s`);
  await s.stop();
  const c2 = await client(o.db);
  try {
    await c2.query('ANALYZE');
    const { rows } = await c2.query(`SELECT relname, n_live_tup::bigint AS n FROM pg_stat_user_tables WHERE n_live_tup > 1000 ORDER BY n_live_tup DESC`);
    const { rows: [size] } = await c2.query('SELECT pg_size_pretty(pg_database_size(current_database())) AS s');
    log(`Database ${dbName(o.db)}: ${size.s}; ${rows.map((r) => `${r.relname.replace(/^scx_/, '')} ${r.n}`).join(', ')}`);
  } finally {
    await c2.end();
  }
  fs.writeFileSync(path.join(o.work, 'seed.json'), JSON.stringify({ ...info, options: o, seconds: Math.round((Date.now() - t0) / 1000) }, null, 2));
  log(`Seeded in ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 512 });

const retries = { n: 0 };

function request(port, { method = 'GET', url, body, cookie, route }, retried = false) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { 'X-Load-Route': route, Accept: 'application/json', Origin: `http://127.0.0.1:${port}` };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    if (cookie) headers.Cookie = cookie;
    const started = process.hrtime.bigint();
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers, agent, timeout: 60000 }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        let data = null;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {}
        resolve({ status: res.statusCode, ms, data, headers: res.headers, bytes: chunks.reduce((n, c) => n + c.length, 0) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => {
      // A kept-alive socket the server closed after its idle timeout fails on reuse; a browser resends a GET then, so do the same once.
      if (err.code === 'ECONNRESET' && req.reusedSocket && method === 'GET' && !retried) {
        retries.n += 1;
        resolve(request(port, { method, url, body, cookie, route }, true));
        return;
      }
      resolve({ status: 0, ms: Number(process.hrtime.bigint() - started) / 1e6, error: err.message, data: null, headers: {} });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/** The version of the student's draft cart, as GET /api/registration/me shows it (0 with no draft). */
function cartFrom(vu, res) {
  if (res.status === 200 && res.data) vu.cart = res.data.cart ? res.data.cart.version : 0;
}

/** The newest admissions round this account's rounds list shows ('' when it shows none). */
function roundFrom(vu, res) {
  if (res.status === 200 && res.data && Array.isArray(res.data.items)) vu.round = res.data.items.length ? res.data.items[0].id : '';
}

function scenarios(info, o) {
  const NF = o.faculties;
  const pickStudent = (i) => (i * 7919) % o.students;
  const q = (s) => encodeURIComponent(s);
  const prefix = (n) => `${FIRST[n % FIRST.length].slice(0, 3)} ${LAST[Math.floor(n / FIRST.length) % LAST.length].slice(0, 2)}`;
  return {
    student: {
      login: (i) => `${66000000 + pickStudent(i)}`,
      actions: [
        [4, 'me', () => ({ url: '/api/me' })],
        [3, 'home', () => ({ url: '/api/home' })],
        [2, 'notifications', () => ({ url: '/api/notifications' })],
        [2, 'requests list', () => ({ url: '/api/requests' })],
        [2, 'grades me', () => ({ url: '/api/grades/me' })],
        [1, 'grades plan', () => ({ url: '/api/grades/me/plan' })],
        [1, 'class timetable', () => ({ url: '/api/me/class-timetable' })],
        [1, 'announcements', () => ({ url: '/api/announcements' })],
        [1, 'registration me', (vu) => ({ url: `/api/registration/me?termId=${q(info.regTerm)}`, after: (res) => cartFrom(vu, res) })],
        [1, 'registration search', (vu) => ({ url: `/api/registration/sections?termId=${q(info.regTerm)}&q=${q(`LC0${(vu.n % NF) + 1}`)}` })],
        [1, 'registration cart', (vu) => (vu.cart === null ? { url: `/api/registration/me?termId=${q(info.regTerm)}`, route: 'registration me', after: (res) => cartFrom(vu, res) } : {
          method: 'PUT', url: '/api/registration/me/cart',
          body: { termId: info.regTerm, version: vu.cart || 0, items: [0, 1, 2].map((j) => ({ action: 'add', sectionId: `${info.regTerm}|LC${String(((vu.n + j * 61) % (o.departments * 10)) * NF + (vu.n % NF)).padStart(4, '0')}|001` })) },
          after: (res) => {
            if (res.status === 200 && res.data && res.data.cart) vu.cart = res.data.cart.version;
            else if (res.status === 409) vu.cart = null;
          },
        })],
      ],
    },
    teacher: {
      login: (i) => `T${String((i * 37) % o.teachers).padStart(6, '0')}`,
      actions: [
        [3, 'me', () => ({ url: '/api/me' })],
        [3, 'home', () => ({ url: '/api/home' })],
        [2, 'notifications', () => ({ url: '/api/notifications' })],
        [2, 'teacher requests', () => ({ url: '/api/teacher/requests?state=waiting' })],
        [2, 'grade sections', () => ({ url: `/api/grades/sections?termId=${q(info.current)}` })],
        [2, 'grade sheet', (vu) => (vu.section ? { url: `/api/grades/sheets/${q(vu.section)}` } : { url: `/api/grades/sections?termId=${q(info.current)}` })],
        [1, 'attendance sections', () => ({ url: '/api/attendance/sections' })],
        [2, 'advisees', () => ({ url: '/api/advisors/advisees?limit=50&offset=0' })],
        [1, 'class timetable', () => ({ url: '/api/me/class-timetable' })],
        [1, 'record search', (vu) => ({ url: `/api/record-students?q=${q(prefix(vu.k++))}` })],
      ],
      warm: async (vu, call) => {
        const res = await call({ url: `/api/grades/sections?termId=${q(info.current)}` }, 'grade sections');
        const list = res.data && (res.data.sections || res.data.items);
        if (Array.isArray(list) && list.length) vu.section = list[0].sectionId || list[0].id;
      },
    },
    staff: {
      login: (i) => `S${String((i * 13) % o.staff).padStart(5, '0')}`,
      actions: [
        [3, 'me', () => ({ url: '/api/me' })],
        [3, 'staff summary', () => ({ url: '/api/staff/summary' })],
        [3, 'staff requests', (vu) => ({ url: `/api/staff/requests?status=${['', 'submitted', 'processing'][vu.k++ % 3]}&offset=${(vu.k % 4) * 50}` })],
        [1, 'staff requests mine', () => ({ url: '/api/staff/requests?mine=1' })],
        [1, 'staff requests search', (vu) => ({ url: `/api/staff/requests?q=${q(`LD-${(vu.k++ * 97) % o.students}`)}` })],
        [3, 'workflow inbox', (vu) => ({ url: `/api/workflow/inbox?limit=20&offset=${(vu.k % 3) * 20}` })],
        [2, 'workflow summary', () => ({ url: '/api/workflow/summary' })],
        [2, 'notifications', () => ({ url: '/api/notifications' })],
        [1, 'admissions rounds', (vu) => ({ url: '/api/admissions/rounds', after: (res) => roundFrom(vu, res) })],
        // Only a round this account's rounds list shows: a faculty's staff get 404 for a university-wide round, by design.
        [1, 'admissions applications', (vu) => (vu.round === undefined ? { url: '/api/admissions/rounds', route: 'admissions rounds', after: (res) => roundFrom(vu, res) }
          : vu.round ? { url: `/api/admissions/rounds/${q(vu.round)}/applications?limit=50&offset=0` } : { url: '/api/admissions/rounds', route: 'admissions rounds' })],
      ],
    },
    registrar: {
      login: (i) => `R${String(i % o.registrars).padStart(4, '0')}`,
      actions: [
        [2, 'me', () => ({ url: '/api/me' })],
        [2, 'dashboard', () => ({ url: '/api/dashboard' })],
        [2, 'registration office', () => ({ url: '/api/registration/office/requests' })],
        [2, 'grade students', (vu) => ({ url: `/api/grades/students?q=${q(String(66000000 + ((vu.k++ * 131) % o.students)))}` })],
        [1, 'stats runs', () => ({ url: '/api/stats/runs?limit=20&offset=0' })],
        [1, 'stats templates', () => ({ url: '/api/stats/templates' })],
        [2, 'workflow inbox', () => ({ url: '/api/workflow/inbox?limit=20&offset=0' })],
        [1, 'academics sections', (vu) => ({ url: `/api/academics/sections?termId=${q(info.current)}&limit=50&offset=${(vu.k++ % 10) * 50}` })],
        [1, 'class lists', () => ({ url: `/api/class-lists?termId=${q(info.current)}` })],
      ],
    },
    admin: {
      login: () => 'admin',
      password: 'scholaryx-admin',
      actions: [
        [2, 'me', () => ({ url: '/api/me' })],
        [2, 'admin overview', () => ({ url: '/api/admin/overview' })],
        [2, 'admin users', (vu) => ({ url: `/api/admin/users?q=${q(prefix(vu.k++))}` })],
        [1, 'admin users all', () => ({ url: '/api/admin/users' })],
        [2, 'admin audit', () => ({ url: '/api/admin/audit' })],
        [1, 'admin health', () => ({ url: '/api/admin/health' })],
      ],
    },
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function run(o) {
  const seedInfo = JSON.parse(fs.readFileSync(path.join(o.work, 'seed.json'), 'utf8'));
  const info = { ...seedInfo };
  const seedKeys = Object.keys(DEFAULTS).slice(0, 16);
  const opt = { ...o, ...Object.fromEntries(seedKeys.map((k) => [k, seedInfo.options[k]])) };
  const server = await startServer(opt, { timer: true });
  console.log(`Server started in ${(server.startMs / 1000).toFixed(1)} s on port ${server.port}`);
  const servers = [server];
  for (let i = 1; i < Math.max(1, Math.floor(opt.processes)); i += 1) servers.push(await startServer(opt));
  if (servers.length > 1) console.log(`${servers.length} server processes on ports ${servers.map((x) => x.port).join(', ')}`);
  let turn = 0;
  const nextPort = () => servers[(turn++) % servers.length].port;
  const stats = new Map();
  const record = (route, res) => {
    const s = stats.get(route) || { route, ms: [], ok: 0, client: 0, limited: 0, errors: 0, bytes: 0, samples: [] };
    s.ms.push(res.ms);
    s.bytes += res.bytes || 0;
    if (res.status >= 200 && res.status < 400) s.ok += 1;
    else if (res.status === 429) s.limited += 1;
    else if (res.status >= 400 && res.status < 500) s.client += 1;
    else s.errors += 1;
    if (!(res.status >= 200 && res.status < 300) && s.samples.length < 3) s.samples.push(`${res.status} ${res.error || JSON.stringify(res.data || '').slice(0, 160)}`);
    stats.set(route, s);
  };
  const plan = scenarios(info, opt);
  const counts = { student: opt.studentUsers, teacher: opt.teacherUsers, staff: opt.staffUsers, registrar: opt.registrarUsers, admin: opt.adminUsers };
  const vus = [];
  for (const [role, n] of Object.entries(counts)) for (let i = 0; i < n; i++) vus.push({ role, n: i, k: i, cookie: '', cart: null });
  const endAt = { t: Infinity };
  let signInFails = 0;
  const loop = async (vu, delay) => {
    await new Promise((r) => setTimeout(r, delay));
    const p = plan[vu.role];
    const call = async (spec, route) => {
      const res = await request(nextPort(), { ...spec, cookie: vu.cookie, route: `${vu.role} ${route}` });
      record(`${vu.role} ${route}`, res);
      return res;
    };
    const login = await call({ method: 'POST', url: '/api/auth/login', body: { identifier: p.login(vu.n), password: p.password || PASSWORD } }, 'sign in');
    const sid = [].concat(login.headers['set-cookie'] || []).map((l) => l.split(';')[0]).find((l) => l.startsWith('scx_sid='));
    if (login.status !== 200 || !sid) {
      signInFails += 1;
      return;
    }
    vu.cookie = sid;
    if (p.warm) await p.warm(vu, call);
    const total = p.actions.reduce((n, [w]) => n + w, 0);
    while (Date.now() < endAt.t) {
      let r = Math.random() * total;
      const action = p.actions.find(([w]) => (r -= w) < 0) || p.actions[0];
      const spec = action[2](vu);
      const res = await call(spec, spec.route || action[1]);
      if (spec.after) spec.after(res);
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 2 * opt.think));
    }
  };
  const started = Date.now();
  endAt.t = started + (opt.rampSeconds + opt.duration) * 1000;
  console.log(`Running ${vus.length} virtual users (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}) for ${opt.duration} s after a ${opt.rampSeconds} s ramp, think time ~${opt.think} ms`);
  await Promise.all(vus.map((vu, i) => loop(vu, (i / vus.length) * opt.rampSeconds * 1000)));
  const seconds = (Date.now() - started) / 1000;
  for (const x of servers) await x.stop();
  let sql = { statements: [], routes: [] };
  try {
    sql = JSON.parse(fs.readFileSync(dirs(opt).sql, 'utf8'));
  } catch {}
  const queriesByRoute = new Map(sql.routes.map((r) => [r.route, r]));
  const rows = [...stats.values()].map((s) => {
    const sorted = s.ms.sort((a, b) => a - b);
    const qr = queriesByRoute.get(s.route);
    return {
      route: s.route, count: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: sorted[sorted.length - 1] || 0,
      ok: s.ok, client: s.client, limited: s.limited, errors: s.errors, kb: Math.round(s.bytes / Math.max(1, sorted.length) / 1024 * 10) / 10,
      queries: qr ? Math.round((qr.queries / Math.max(1, qr.requests)) * 10) / 10 : null, maxQueries: qr ? qr.maxQueries : null, samples: s.samples,
    };
  }).sort((a, b) => b.p95 - a.p95);
  const totalReq = rows.reduce((n, r) => n + r.count, 0);
  const slowest = sql.statements.sort((a, b) => b.totalMs - a.totalMs).slice(0, 25)
    .map((s) => ({ ...s, meanMs: Math.round((s.totalMs / s.calls) * 100) / 100, totalMs: Math.round(s.totalMs), maxMs: Math.round(s.maxMs) }));
  const fmt = (n) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  console.log(`\n${totalReq} requests in ${seconds.toFixed(0)} s = ${(totalReq / seconds).toFixed(1)} requests/s; sign-ins that failed: ${signInFails}; GETs resent once after a stale kept-alive socket: ${retries.n}`);
  console.log('route | count | p50 ms | p95 ms | p99 ms | max ms | 2xx | 4xx | 429 | 5xx/err | KB | SQL/req (max)');
  for (const r of rows) {
    console.log(`${r.route} | ${r.count} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.p99)} | ${fmt(r.max)} | ${r.ok} | ${r.client} | ${r.limited} | ${r.errors} | ${r.kb} | ${r.queries ?? '-'} (${r.maxQueries ?? '-'})${r.samples.length ? `  ${r.samples[0]}` : ''}`);
  }
  console.log('\nSlowest SQL by total time (calls, mean ms, max ms, total ms, routes):');
  for (const s of slowest.slice(0, 15)) {
    const top = Object.entries(s.routes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join('; ');
    console.log(`- ${s.calls} × ${s.meanMs} ms (max ${s.maxMs}, total ${s.totalMs}) [${top}]\n    ${s.sql.slice(0, 300)}`);
  }
  const out = { at: new Date().toISOString(), seconds, requests: totalReq, throughput: totalReq / seconds, signInFails, retries: retries.n, startMs: server.startMs, options: opt, routes: rows, slowest };
  fs.writeFileSync(o.out || path.join(o.work, `results-${Date.now()}.json`), JSON.stringify(out, null, 2));
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(`Usage: node scripts/load-test.js seed|run|all|confirm [options]\n${HELP}`);
    return;
  }
  const o = parseArgs(argv);
  if (o.cmd === 'audit-lines') return auditLines(o.auditLines);
  if (o.cmd === 'confirm-rights') return confirmRights();
  if (!['seed', 'run', 'all', 'confirm'].includes(o.cmd)) throw new Error('The first argument is seed, run, all or confirm.');
  checkTargets(o);
  if (o.cmd === 'confirm') return confirmStep(o);
  if (o.cmd === 'seed' || o.cmd === 'all') await seed(o);
  if (o.cmd === 'run' || o.cmd === 'all') await run(o);
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, termList, percentile };
