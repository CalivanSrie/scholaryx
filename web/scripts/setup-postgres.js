'use strict';

/**
 * Creates the Scholaryx tables in PostgreSQL.
 *   node scripts/setup-postgres.js          tables and the document categories (safe to run again)
 *   node scripts/setup-postgres.js --demo   also a sample university from scripts/fixtures/seed.json (never on a live system)
 *   node scripts/setup-postgres.js --demo-db   the separate database of the demo site mode (SCX_DEMO_DB_URL, or the same name
 *                                              with _demo): made when missing, then its tables and the sample university
 * Needs `npm ci` and SCX_DB_URL (or postgres.connectionString in config/database.json).
 */

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

loadSecretsEnv(ROOT); // SCX_DB_URL may be in .env or the private secrets.env
const { loadConfig } = require('../server/lib/config');
const { hashPassword } = require('../server/lib/password');
const { buildSeedRequest } = require('../server/db/seed-helpers');
const siteMode = require('../server/lib/site-mode');
const { refuseNpmFlags } = require('./lib/npm-flags');

async function createDemoDatabase(pg, connectionString, opts) {
  const target = siteMode.parseDbUrl(connectionString);
  if (!target || !target.name.endsWith(siteMode.DEMO_SUFFIX) || !/^[A-Za-z0-9_]{1,63}$/.test(target.name)) throw new Error('The demo database name must use letters, digits and _ only, and end with _demo.');
  const admin = new URL(connectionString);
  admin.pathname = '/postgres';
  const pool = new pg.Pool({ connectionString: admin.href, max: 1, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  try {
    const { rows } = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [target.name]);
    if (rows.length) return;
    await pool.query(`CREATE DATABASE "${target.name}"`);
    console.log(`Made the demo database ${target.name}.`);
  } finally {
    await pool.end();
  }
}

async function main() {
  refuseNpmFlags('db:postgres', { '--demo-db': 'demo-db' }, '--demo-db');
  if (!process.argv.includes('--demo-db')) refuseNpmFlags('db:postgres', { '--demo': 'demo' }, '--demo');
  let pg;
  try {
    pg = require('pg');
  } catch {
    throw new Error('Run `npm ci` in web/ first: it brings the pg package.');
  }
  const opts = loadConfig().database.postgres || {};
  const demoDb = process.argv.includes('--demo-db');
  let connectionString = process.env.SCX_DB_URL || opts.connectionString;
  if (!connectionString) throw new Error('Set SCX_DB_URL (or postgres.connectionString in config/database.json).');
  if (demoDb) {
    const { assertDemoDatabase } = require('../server/lib/demo-reset');
    const config = { database: loadConfig().database };
    connectionString = siteMode.demoDbUrl(config.database);
    await assertDemoDatabase(config, { missingOk: true });
    await createDemoDatabase(pg, connectionString, opts);
    await assertDemoDatabase(config);
  }

  const pool = new pg.Pool({
    connectionString,
    ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false,
  });
  const q = (text, params) => pool.query(text, params);

  try {
    await q(fs.readFileSync(path.join(ROOT, 'server', 'db', 'schema.postgres.sql'), 'utf8'));
    console.log('Tables are ready.');
    const json = (v) => (v == null ? null : JSON.stringify(v));
    const addCategories = async (list) => {
      for (const c of list || []) {
        await q('INSERT INTO scx_categories (id, name, icon, sort) VALUES ($1, $2::jsonb, $3, $4) ON CONFLICT DO NOTHING',
          [c.id, json(c.name), c.icon || null, c.sort || 0]);
      }
    };
    // Every installation starts with the document categories of data/seed.json (there is no screen to add them).
    const kit = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'seed.json'), 'utf8'));
    await addCategories(kit.categories);

    if (!process.argv.includes('--demo') && !demoDb) return;

    const seedFile = demoDb ? siteMode.SAMPLE_SEED : path.resolve(ROOT, process.env.SCX_SEED_FILE || path.join('scripts', 'fixtures', 'seed.json'));
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    // Demo accounts have public passwords (one is an admin): never next to real accounts.
    const { rows: [{ n: real }] } = await q('SELECT count(*)::int AS n FROM scx_users WHERE NOT (id = ANY($1))', [seed.users.map((u) => u.id)]);
    if (real > 0) throw new Error(`The database already has ${real} account(s) that are not demo accounts. Demo data was not loaded.`);
    const now = Date.now();
    await addCategories(seed.categories);
    for (const i of seed.items) {
      await q(`INSERT INTO scx_items (id, kind, category_id, title, description, icon, file, uses, signing)
               VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9::jsonb) ON CONFLICT DO NOTHING`,
        [i.id, i.kind, i.categoryId, json(i.title), json(i.description), i.icon || null, i.file || null, i.uses || 0, json(i.signing)]);
    }
    for (const a of seed.announcements) {
      await q(`INSERT INTO scx_announcements (id, title, body, important, published_at, public_page)
               VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [a.id, json(a.title), json(a.body), Boolean(a.important), new Date(now - (a.daysAgo || 0) * 864e5).toISOString(), a.publicPage === true]);
    }
    for (const u of seed.users) {
      await q(`INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, staff_faculties, teaching, faculty_en)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10) ON CONFLICT DO NOTHING`,
        [u.id, u.studentId, u.email, u.name, u.faculty || '', u.role || 'student', await hashPassword(u.password), json(u.staffFaculties), json(u.teaching), u.facultyEn || '']);
    }
    for (const u of seed.users) {
      if (u.advisorId) await q('UPDATE scx_users SET advisor_id = $2, advisor_records = $3 WHERE id = $1', [u.id, u.advisorId, u.advisorRecords === u.advisorId ? u.advisorRecords : null]);
    }
    const timetableTerms = Object.entries((seed.timetable || {}).terms || {});
    if (timetableTerms.length) {
      await q(`CREATE TABLE IF NOT EXISTS scx_timetable_terms (term TEXT PRIMARY KEY, imported_at TIMESTAMPTZ, moved_at TIMESTAMPTZ);
               CREATE TABLE IF NOT EXISTS scx_timetable_courses (term TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, faculty TEXT NOT NULL DEFAULT '', PRIMARY KEY (term, code));
               CREATE TABLE IF NOT EXISTS scx_timetable_sections (id TEXT PRIMARY KEY, term TEXT NOT NULL, course_code TEXT NOT NULL, section TEXT NOT NULL,
                 teacher_ids JSONB NOT NULL DEFAULT '[]', schedule JSONB NOT NULL DEFAULT '[]');
               CREATE TABLE IF NOT EXISTS scx_timetable_enrollments (term TEXT NOT NULL, user_id TEXT NOT NULL, section_id TEXT NOT NULL, PRIMARY KEY (user_id, section_id));`);
    }
    for (const [term, t] of timetableTerms) {
      await q('INSERT INTO scx_timetable_terms (term, imported_at) VALUES ($1, now()) ON CONFLICT DO NOTHING', [term]);
      for (const c of t.courses) {
        await q('INSERT INTO scx_timetable_courses (term, code, name, faculty) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [term, c.code, c.name, c.faculty]);
      }
      for (const s of t.sections) {
        await q(`INSERT INTO scx_timetable_sections (id, term, course_code, section, teacher_ids, schedule)
                 VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb) ON CONFLICT DO NOTHING`,
        [s.id, term, s.courseCode, s.section, json(s.teacherIds), json(s.schedule)]);
      }
      for (const e of t.enrollments) {
        await q('INSERT INTO scx_timetable_enrollments (term, user_id, section_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [term, e.userId, e.sectionId]);
      }
    }
    for (const entry of seed.requests) {
      const r = buildSeedRequest(entry, now);
      await q(`INSERT INTO scx_requests (id, reference, user_id, item_id, status, note, history, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9) ON CONFLICT DO NOTHING`,
        [r.id, r.reference, r.userId, r.itemId, r.status, r.note, json(r.history), r.createdAt, r.updatedAt]);
    }
    console.log('Demo data loaded. Remove the demo accounts before real use.');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(`[setup-postgres] ${err.message}`);
  process.exit(1);
});
