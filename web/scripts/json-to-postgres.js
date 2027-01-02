'use strict';

/**
 * Moves an installation from the json file to PostgreSQL: every account (with passwords, two-step sign-in,
 * profile pictures), document, announcement, request (history, signatures), file record, passkey, the
 * academic records (terms, calendar, courses, curricula, sections, enrolments, and a class timetable not moved yet) and the messages sent from the contact pages. Uploaded files stay where they are (data/uploads); only their records move.
 *
 *   npm run db:from-json                  copies data/db.json into the database in SCX_DB_URL
 *   npm run db:from-json -- --from x.json copies another json file
 *   npm run db:from-json -- --replace     empties the Scholaryx tables first (asks nothing: back up first),
 *                                         also the pages kept in the database, so the next start takes them from data/site
 *
 * All in one transaction: either everything arrives or nothing changes. Refuses to write into tables that
 * already hold accounts, unless --replace. The json file is only read, never changed.
 */

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT); // SCX_DB_URL may be in .env or the private secrets.env
const { loadConfig } = require('../server/lib/config');
const { forgetSealedOnly } = require('../server/lib/sealed-only');
const L = require('../server/lib/academics/legacy');
const { refuseNpmFlags } = require('./lib/npm-flags');

// --replace empties these. scx_site_files too: otherwise pages left from an earlier PostgreSQL run would win at
// the next start and overwrite or delete the pages in data/site (server/lib/site-sync.js restore()).
const TABLES = ['scx_vault_checks', 'scx_protected_holds', 'scx_record_views', 'scx_record_history', 'scx_record_changes', 'scx_student_records', 'scx_record_photos', 'scx_issued_documents', 'scx_doc_templates', 'scx_case_assignees', 'scx_cases', 'scx_workflow_flows', 'scx_delegations', 'scx_site_files','scx_messages', 'scx_enrollments', 'scx_sections', 'scx_curricula', 'scx_courses', 'scx_calendar_events', 'scx_terms', 'scx_files', 'scx_passkeys',
  'scx_requests', 'scx_announcements', 'scx_items', 'scx_categories', 'scx_user_roles', 'scx_users', 'scx_org_units', 'scx_roles'];

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : '';
};

async function main() {
  refuseNpmFlags('db:from-json', { '--from': 'from' }, '--from <file>');
  const { copyStudentRecords } = require('./lib/copy-student-records');
  let pg;
  try {
    pg = require('pg');
  } catch {
    throw new Error('Run `npm ci` in web/ first: it brings the pg package.');
  }
  const config = loadConfig();
  const opts = config.database.postgres || {};
  const connectionString = process.env.SCX_DB_URL || opts.connectionString;
  if (!connectionString) throw new Error('Set SCX_DB_URL (or postgres.connectionString in config/database.json).');
  const from = path.resolve(ROOT, arg('--from') || (config.database.json && config.database.json.file) || 'data/db.json');
  if (!fs.existsSync(from)) throw new Error(`No json file at ${from}`);
  const data = JSON.parse(fs.readFileSync(from, 'utf8'));
  const replace = process.argv.includes('--replace');

  const client = new pg.Client({ connectionString, ssl: require('../server/lib/tls-peer').databaseTls(opts) });
  await client.connect();
  const q = (text, params) => client.query(text, params);
  const json = (v) => (v == null ? null : JSON.stringify(v));
  const time = (v) => v || null;
  const counts = {};
  const count = (table) => { counts[table] = (counts[table] || 0) + 1; };

  try {
    await q(fs.readFileSync(path.join(ROOT, 'server', 'db', 'schema.postgres.sql'), 'utf8'));
    await q('BEGIN');
    const { rows: [{ n }] } = await q('SELECT count(*)::int AS n FROM scx_users');
    if (n > 0 && !replace) throw new Error(`The database already has ${n} account(s). Run with --replace to empty it first (back it up before).`);
    if (replace) await q(`TRUNCATE ${TABLES.join(', ')} CASCADE`);

    for (const r of data.roles || []) {
      await q(`INSERT INTO scx_roles (id, name, permissions, built_in, require_two_factor, idle_minutes, created_at, updated_at, right_ids, grandfathered)
               VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, coalesce($7::timestamptz, now()), coalesce($8::timestamptz, now()), $9::jsonb, $10::jsonb)`,
      [r.id, json(r.name || {}), json(r.permissions || []), r.builtIn === true, r.requireTwoFactor === true, Number(r.idleMinutes) || 0, time(r.createdAt), time(r.updatedAt),
        json(r.rightIds && typeof r.rightIds === 'object' ? r.rightIds : null), json(Array.isArray(r.grandfathered) && r.grandfathered.length ? r.grandfathered : null)]);
      count('roles');
    }
    const KIND_ORDER = ['university', 'campus', 'faculty', 'department', 'program'];
    for (const u of [...(data.orgUnits || [])].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))) {
      await q(`INSERT INTO scx_org_units (id, kind, parent_id, code, name, subtype, site_code, active, sort, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, coalesce($10::timestamptz, now()), coalesce($11::timestamptz, now()))`,
      [u.id, u.kind, u.parentId || null, u.code, json(u.name || {}), u.subtype || '', u.siteCode || '', u.active !== false, Number(u.sort) || 0, time(u.createdAt), time(u.updatedAt)]);
      count('units');
    }
    for (const u of data.users || []) {
      await q(`INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, created_at, avatar, active,
                 staff_faculties, must_change_password, teaching, advisor_id, two_factor, signed_up, sso_subject, org_unit_id, invited_at, lang, directory_id, withheld, advisor_records, confirmed, faculty_en, sso_unlinked)
               VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($8::timestamptz, now()),$9::jsonb,$10,$11::jsonb,$12,$13::jsonb,$14,$15::jsonb,$16,$17,$18,$19::timestamptz,$20,$21,$22::jsonb,$23,$24::jsonb,$25,$26)`,
      [u.id, u.studentId, u.email, u.name, u.faculty || '', u.role || 'student', u.passwordHash || '', time(u.createdAt), json(u.avatar),
        u.active !== false, json(Array.isArray(u.staffFaculties) ? u.staffFaculties : null), u.mustChangePassword === true,
        json(u.teaching), u.advisorId || null, json(u.twoFactor), u.signedUp === true, u.ssoSubject || null, u.orgUnitId || null, time(u.invitedAt), u.lang || null, u.directoryId || null,
        json(Array.isArray(u.withheld) && u.withheld.length ? u.withheld : null), u.advisorRecords || null,
        json(Array.isArray(u.confirmed) && u.confirmed.length ? u.confirmed : null), u.facultyEn || '', u.ssoUnlinked === true]);
      for (const a of Array.isArray(u.roles) ? u.roles : []) {
        await q('INSERT INTO scx_user_roles (user_id, role_id, scope_unit_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [u.id, a.roleId, a.scopeUnitId || null]);
      }
      count('accounts');
    }
    for (const c of data.categories || []) {
      await q('INSERT INTO scx_categories (id, name, icon, sort) VALUES ($1, $2::jsonb, $3, $4)', [c.id, json(c.name), c.icon || null, c.sort || 0]);
      count('categories');
    }
    for (const i of data.items || []) {
      await q(`INSERT INTO scx_items (id, kind, category_id, title, description, icon, file, file_name, uses, signing, fields)
               VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11::jsonb)`,
      [i.id, i.kind, i.categoryId || null, json(i.title), json(i.description), i.icon || null, i.file || null, i.fileName || null,
        i.uses || 0, json(i.signing), json(Array.isArray(i.fields) && i.fields.length ? i.fields : null)]);
      count('documents');
    }
    for (const a of data.announcements || []) {
      await q('INSERT INTO scx_announcements (id, title, body, important, published_at, public_page) VALUES ($1,$2::jsonb,$3::jsonb,$4,coalesce($5::timestamptz, now()),$6)',
        [a.id, json(a.title), json(a.body), Boolean(a.important), time(a.publishedAt), a.publicPage === true]);
      count('announcements');
    }
    for (const r of data.requests || []) {
      await q(`INSERT INTO scx_requests (id, reference, user_id, item_id, status, note, history, created_at, updated_at, signers)
               VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb)`,
      [r.id, r.reference, r.userId, r.itemId, r.status, r.note || '', json(r.history || []), r.createdAt, r.updatedAt, json(r.signers || [])]);
      count('requests');
    }
    for (const p of data.passkeys || []) {
      await q(`INSERT INTO scx_passkeys (id, user_id, public_key, alg, sign_count, transports, label, backed_up, created_at, last_used_at)
               VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,coalesce($9::timestamptz, now()),$10)`,
      [p.id, p.userId, json(p.publicKey), p.alg, p.signCount || 0, json(p.transports || []), p.label || '', Boolean(p.backedUp), time(p.createdAt), time(p.lastUsedAt)]);
      count('passkeys');
    }
    for (const f of data.files || []) {
      await q(`INSERT INTO scx_files (id, request_id, owner_id, kind, name, mime, size, store_id, sha256, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,coalesce($10::timestamptz, now()))`,
      [f.id, f.requestId, f.ownerId, f.kind, f.name, f.mime, f.size, f.storeId, f.sha256 || null, time(f.createdAt)]);
      count('file records');
    }
    const saved = data.academics || {};
    const moved = L.convertLegacy(data.timetable);
    const firstWins = (key, id) => {
      const out = new Map();
      for (const x of [...(saved[key] || []), ...(moved[key] || [])]) if (!out.has(id(x))) out.set(id(x), x);
      return [...out.values()];
    };
    for (const t of firstWins('terms', (x) => x.id)) {
      await q(`INSERT INTO scx_terms (id, year, code, name, kind, starts_on, ends_on, status, imported_at, created_at, updated_at)
               VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,coalesce($10::timestamptz, now()),coalesce($11::timestamptz, now()))`,
      [t.id, t.year, t.code, json(t.name || {}), t.kind || 'regular', t.startsOn || null, t.endsOn || null, t.status || 'planning', time(t.importedAt), time(t.createdAt), time(t.updatedAt)]);
      count('terms');
    }
    for (const e of saved.events || []) {
      await q(`INSERT INTO scx_calendar_events (id, term_id, kind, name, starts_on, ends_on, unit_id, created_at, updated_at)
               VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,coalesce($8::timestamptz, now()),coalesce($9::timestamptz, now()))`,
      [e.id, e.termId, e.kind, json(e.name || {}), e.startsOn, e.endsOn, e.unitId || null, time(e.createdAt), time(e.updatedAt)]);
      count('calendar dates');
    }
    for (const c of firstWins('courses', (x) => x.code)) {
      await q(`INSERT INTO scx_courses (code, name, credits, credit_pattern, unit_id, prerequisites, description, active, faculty, created_at, updated_at)
               VALUES ($1,$2::jsonb,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,coalesce($10::timestamptz, now()),coalesce($11::timestamptz, now()))`,
      [c.code, json(c.name || {}), Number(c.credits) || 0, c.creditPattern || '', c.unitId || null, json(c.prerequisites || []), json(c.description || {}),
        c.active !== false, c.faculty || '', time(c.createdAt), time(c.updatedAt)]);
      count('courses');
    }
    for (const c of saved.curricula || []) {
      await q(`INSERT INTO scx_curricula (id, code, unit_id, name, degree, year, total_credits, categories, courses, active, created_at, updated_at)
               VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8::jsonb,$9::jsonb,$10,coalesce($11::timestamptz, now()),coalesce($12::timestamptz, now()))`,
      [c.id, c.code, c.unitId || null, json(c.name || {}), json(c.degree || {}), c.year, Number(c.totalCredits) || 0, json(c.categories || []), json(c.courses || []),
        c.active !== false, time(c.createdAt), time(c.updatedAt)]);
      count('curricula');
    }
    for (const x of firstWins('sections', (v) => v.id)) {
      await q(`INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, seats, schedule, unit_id, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,coalesce($9::timestamptz, now()),coalesce($10::timestamptz, now()))`,
      [x.id, x.termId, x.courseCode, x.section, json(x.teacherIds || []), Number.isInteger(x.seats) ? x.seats : null, json(x.schedule || []), x.unitId || null,
        time(x.createdAt), time(x.updatedAt)]);
      count('sections');
    }
    for (const e of firstWins('enrollments', (v) => `${v.sectionId}\n${v.userId}`)) {
      await q(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status, source, changed_at, changed_by)
               VALUES ($1,$2,$3,$4,$5,coalesce($6::timestamptz, now()),$7)`,
      [e.sectionId, e.userId, e.termId, e.status || 'enrolled', e.source || 'import', time(e.at), e.by || '']);
      count('enrolments');
    }
    for (const m of data.messages || []) {
      await q(`INSERT INTO scx_messages (id, kind, category, name, email, phone, subject, body, status, answer, answered_by, answered_at, published, ip_hash, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,coalesce($15::timestamptz, now()))`,
      [m.id, m.kind, m.category || '', m.name || '', m.email || '', m.phone || '', m.subject || '', m.body || '', m.status || 'new',
        m.answer || '', m.answeredBy || '', time(m.answeredAt), m.published === true, m.ipHash || '', time(m.createdAt)]);
      count('messages');
    }
    for (const f of data.workflowFlows || []) {
      await q('INSERT INTO scx_workflow_flows (type, steps, updated_at, updated_by) VALUES ($1, $2::jsonb, coalesce($3::timestamptz, now()), $4)',
        [f.type, json(f.steps), time(f.updatedAt), f.updatedBy || '']);
      count('approval flows');
    }
    for (const c of data.cases || []) {
      await q(`INSERT INTO scx_cases (id, reference, type, subject_user_id, created_by, unit_id, title, payload, context, version, status, round, steps, history, participants, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb,$14::jsonb,$15::jsonb,$16,$17)`,
      [c.id, c.reference || '', c.type, c.subjectUserId, c.createdBy, c.unitId || null, json(c.title || {}), json(c.payload), json(c.context || {}), c.version, c.status,
        Number(c.round) || 1, json(c.steps || []), json(c.history || []), json(c.participants || []), c.createdAt, c.updatedAt]);
      if (c.status === 'pending') {
        for (const s of c.steps || []) {
          if (s.status !== 'active') continue;
          for (const userId of s.assignees || []) {
            await q('INSERT INTO scx_case_assignees (case_id, user_id, step_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [c.id, userId, s.stepId]);
          }
        }
      }
      count('approval cases');
    }
    for (const d of data.delegations || []) {
      await q('INSERT INTO scx_delegations (id, from_user_id, to_user_id, starts_at, ends_at, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,coalesce($7::timestamptz, now()))',
        [d.id, d.fromUserId, d.toUserId, d.startsAt, d.endsAt, d.note || '', time(d.createdAt)]);
      count('approval hand-overs');
    }
    for (const h of data.protectedHolds || []) {
      await q('INSERT INTO scx_protected_holds (id, kind, user_id, source, reason, at, until_at, by_id, by_name, fields) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [h.id, h.kind === 'lift' ? 'lift' : 'hold', h.userId || null, h.source || null, h.reason || '', h.at, h.until, h.by || '', h.byName || '', Array.isArray(h.fields) ? h.fields : []]);
      count('protected-access holds');
    }
    for (const v of data.vaultChecks || []) {
      await q('INSERT INTO scx_vault_checks (name, check_value, at) VALUES ($1, $2, coalesce($3::timestamptz, now())) ON CONFLICT (name) DO NOTHING', [v.name, v.check, time(v.at)]);
      count('key check values');
    }
    for (const t of data.docTemplates || []) {
      const { key, updatedAt, updatedBy, ...rest } = t;
      await q('INSERT INTO scx_doc_templates (key, data, updated_at, updated_by) VALUES ($1, $2::jsonb, coalesce($3::timestamptz, now()), $4)',
        [key, json(rest), time(updatedAt), updatedBy || '']);
      count('document templates');
    }
    for (const d of data.issuedDocuments || []) {
      await q(`INSERT INTO scx_issued_documents (id, code, template_key, title, subject_user_id, unit_id, lang, fingerprint, snapshot, issued_by, issued_at, source, revoked_at, revoked_by, revoke_reason)
               VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,coalesce($11::timestamptz, now()),$12,$13,$14,$15)`,
      [d.id, d.code, d.templateKey, json(d.title || {}), d.subjectUserId, d.unitId || null, d.lang, d.fingerprint, d.snapshot, d.issuedBy || '', time(d.issuedAt), d.source || '',
        time(d.revokedAt), d.revokedBy || null, d.revokeReason || null]);
      count('issued documents');
    }
    await copyStudentRecords({ q, data, count });
    forgetSealedOnly(createSettings({ appConfig: config.app, envState }), ['text']);
    await q('COMMIT');
    console.log(`Copied from ${path.relative(process.cwd(), from) || from}:`);
    for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
    console.log('Now set SCX_DB_ADAPTER=postgres and restart the server.');
  } catch (err) {
    await q('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`Not copied: ${err.message}`);
  process.exit(1);
});
