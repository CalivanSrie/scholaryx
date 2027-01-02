'use strict';

/**
 * PostgreSQL adapter. Needs `npm ci` and the tables in server/db/schema.postgres.sql.
 * Connection string comes from SCX_DB_URL (preferred) or database.json → postgres.connectionString.
 *
 * Create the tables with: node scripts/setup-postgres.js (add --demo for sample data).
 * After an update, the server brings the tables up to date by itself at start-up (see below); the data in
 * them stays as it is. Turn that off with SCX_DB_AUTO_UPGRADE=0 if the app's database user may not change
 * tables, and run `npm run db:postgres` as the table owner after each update instead.
 *
 * Tested: `npm run check:postgres` runs the full check suite through the `pg` driver against a PostgreSQL
 * server, on a database kept for tests (SCX_DB_TEST_URL, its name ending in _test).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { facultyKey, uniqueFaculties, compareByName } = require('../ordering');
const { openPool } = require('../pool');
const { userExpectation } = require('../user-expectation');
const { sectionUse } = require('./section-use-postgres');
const { insertHistory } = require('./registration-postgres');
const { freshRightIds, nextRightIds, keepConfirmed } = require('../grant-marks');
const L = require('../../lib/academics/legacy');

const pageNumber = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));

module.exports = async function createPostgresAdapter(options) {
  try {
    require('pg');
  } catch {
    throw new Error('The postgres adapter needs the "pg" package. Run in web/: npm ci');
  }
  const { ConflictError } = require('..');

  const connectionString = options.url || process.env.SCX_DB_URL || options.connectionString;
  if (!connectionString) throw new Error('Set SCX_DB_URL (or postgres.connectionString in config/database.json).');

  const pool = openPool({ url: connectionString, max: options.poolSize || 10, ssl: options.ssl, sslRejectUnauthorized: options.sslRejectUnauthorized, label: 'db:postgres' });
  await pool.query('SELECT 1');

  // New tables and columns from an update are added here. Every statement in the schema file is safe to run
  // again (CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS), so existing rows are never touched.
  const schemaUpgrade = { auto: options.autoUpgrade !== false && process.env.SCX_DB_AUTO_UPGRADE !== '0', ok: null };
  if (schemaUpgrade.auto) {
    try {
      await pool.query(fs.readFileSync(path.join(__dirname, '..', 'schema.postgres.sql'), 'utf8'));
      schemaUpgrade.ok = true;
    } catch (err) {
      schemaUpgrade.ok = false;
      console.error(`[db:postgres] ERROR: the tables were NOT brought up to date (${err.message}); none of this update's new tables or columns were added, so newer pages may fail. Run as the table owner: npm run db:postgres (or set SCX_DB_AUTO_UPGRADE=0 if the app's database user may not change tables). System health shows this until it is fixed and the server restarts.`);
    }
  }

  const { rows, inTransaction, saveTogether } = require('./together-postgres')({ pool, ConflictError });
  const one = async (text, params) => (await rows(text, params))[0] || null;
  async function dropSections(q, ids) {
    for (const table of ['scx_section_links', 'scx_attendance_plans']) await q(`DELETE FROM ${table} WHERE section_id = ANY($1::text[])`, [ids]);
    await q('DELETE FROM scx_sections WHERE id = ANY($1::text[])', [ids]);
  }
  // Which unique value an INSERT or UPDATE of an account collided with (the index names in schema.postgres.sql).
  const conflictField = (err) => {
    const name = String(err.constraint || '');
    return name.includes('email') ? 'email' : name.includes('sso_subject') ? 'ssoSubject' : name.includes('directory_id') ? 'directoryId' : 'studentId';
  };
  const like = (q) => `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  /**
   * The stored faculty names that match these faculties, compared with facultyKey (server/lib/access.js) like
   * every other faculty check. Done in JavaScript because SQL lower()/trim() differ from it (Unicode form,
   * double spaces, case outside ASCII); the distinct names are few, so this is one small query.
   */
  async function facultyValues(faculties) {
    const keys = new Set(faculties.map(facultyKey));
    return (await rows('SELECT DISTINCT faculty FROM scx_users')).map((r) => r.faculty).filter((f) => keys.has(facultyKey(f)));
  }

  const toUser = (r) =>
    r && {
      id: r.id,
      studentId: r.student_id,
      email: r.email,
      name: r.name,
      faculty: r.faculty || '',
      ...(r.faculty_en ? { facultyEn: r.faculty_en } : {}),
      role: r.role,
      passwordHash: r.password_hash,
      avatar: r.avatar || null,
      active: r.active !== false,
      staffFaculties: Array.isArray(r.staff_faculties) ? r.staff_faculties : null,
      mustChangePassword: r.must_change_password === true,
      teaching: r.teaching || null,
      advisorId: r.advisor_id || null,
      advisorRecords: r.advisor_records || null,
      withheld: Array.isArray(r.withheld) ? r.withheld : [],
      confirmed: Array.isArray(r.confirmed) ? r.confirmed : [],
      twoFactor: r.two_factor || null,
      signedUp: r.signed_up === true,
      ssoSubject: r.sso_subject || null,
      ssoUnlinked: r.sso_unlinked === true,
      directoryId: r.directory_id || null,
      orgUnitId: r.org_unit_id || null,
      roles: Array.isArray(r.user_roles) ? r.user_roles : [],
      invitedAt: r.invited_at ? new Date(r.invited_at).toISOString() : null,
      lang: r.lang || null,
      createdAt: r.created_at,
    };

  const toItem = (r) =>
    r && {
      id: r.id,
      kind: r.kind,
      categoryId: r.category_id,
      title: r.title,
      description: r.description,
      icon: r.icon,
      file: r.file,
      fileName: r.file_name || null,
      signing: r.signing || null,
      fields: r.fields || null,
      uses: r.uses,
    };

  const toRequest = (r) =>
    r && {
      id: r.id,
      reference: r.reference,
      userId: r.user_id,
      itemId: r.item_id,
      status: r.status,
      note: r.note || '',
      history: r.history || [],
      signers: r.signers || [],
      ...(r.contact ? { contact: r.contact } : {}),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      item: r.item_kind ? { id: r.item_id, kind: r.item_kind, title: r.item_title, icon: r.item_icon } : null,
      ...(r.student_name !== undefined
        ? { student: r.student_name === null ? null : { id: r.user_id, name: r.student_name, studentId: r.student_number, email: r.student_email, faculty: r.student_faculty || '', orgUnitId: r.student_unit || null, lang: r.student_lang || null } }
        : {}),
    };

  const toFile = (r) =>
    r && {
      id: r.id,
      requestId: r.request_id,
      ownerId: r.owner_id,
      kind: r.kind,
      name: r.name,
      mime: r.mime,
      size: Number(r.size),
      storeId: r.store_id,
      sha256: r.sha256 || null,
      createdAt: new Date(r.created_at).toISOString(),
    };

  const toAnnouncement = (a) =>
    a && { id: a.id, title: a.title, body: a.body, important: a.important, publishedAt: new Date(a.published_at).toISOString() };

  const toMessage = (r) =>
    r && {
      id: r.id,
      kind: r.kind,
      category: r.category || '',
      name: r.name || '',
      email: r.email || '',
      phone: r.phone || '',
      subject: r.subject || '',
      body: r.body || '',
      status: r.status,
      answer: r.answer || '',
      answeredBy: r.answered_by || '',
      answeredAt: r.answered_at ? new Date(r.answered_at).toISOString() : null,
      published: r.published === true,
      ipHash: r.ip_hash || '',
      createdAt: new Date(r.created_at).toISOString(),
    };
  /** WHERE for listMessages and countMessages, with its parameters. */
  const messageWhere = ({ kind, status, published } = {}) => {
    const where = [];
    const params = [];
    if (kind) where.push(`kind = $${params.push(kind)}`);
    if (status) where.push(`status = $${params.push(status)}`);
    if (published !== undefined) where.push(`published = $${params.push(Boolean(published))}`);
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  };

  const STAFF_SELECT = `
    SELECT r.*, i.kind AS item_kind, i.title AS item_title, i.icon AS item_icon,
           u.name AS student_name, u.student_id AS student_number, u.email AS student_email, u.faculty AS student_faculty,
           u.org_unit_id AS student_unit, u.lang AS student_lang
    FROM scx_requests r
    LEFT JOIN scx_items i ON i.id = r.item_id
    LEFT JOIN scx_users u ON u.id = r.user_id`;

  const toSignIn = (r) => r && ({ id: r.id, userId: r.user_id, at: new Date(r.at).toISOString(), ok: r.ok, reason: r.reason, method: r.method, ip: r.ip, device: r.device });
  const toPasskey = (r) =>
    r && {
      id: r.id,
      userId: r.user_id,
      publicKey: r.public_key,
      alg: r.alg,
      signCount: Number(r.sign_count),
      transports: r.transports || [],
      label: r.label,
      backedUp: r.backed_up,
      createdAt: new Date(r.created_at).toISOString(),
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    };

  const USER_SELECT = `
    SELECT u.*, coalesce((SELECT jsonb_agg(jsonb_build_object('roleId', ur.role_id, 'scopeUnitId', ur.scope_unit_id) ORDER BY ur.role_id, ur.scope_unit_id)
                          FROM scx_user_roles ur WHERE ur.user_id = u.id), '[]'::jsonb) AS user_roles
    FROM scx_users u`;
  const toUnit = (r) => r && {
    id: r.id, kind: r.kind, parentId: r.parent_id || null, code: r.code, name: r.name || {}, subtype: r.subtype || '',
    siteCode: r.site_code || '', active: r.active !== false, sort: Number(r.sort) || 0,
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
  const toRole = (r) => r && {
    id: r.id, name: r.name || {}, permissions: Array.isArray(r.permissions) ? r.permissions : [], builtIn: r.built_in === true,
    requireTwoFactor: r.require_two_factor === true, idleMinutes: Number(r.idle_minutes) || 0,
    ...(r.right_ids && typeof r.right_ids === 'object' ? { rightIds: r.right_ids } : {}),
    grandfathered: Array.isArray(r.grandfathered) ? r.grandfathered : [],
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
  async function writeUserRoles(q, userId, list) {
    await q('DELETE FROM scx_user_roles WHERE user_id = $1', [userId]);
    if (!list.length) return;
    await q(`INSERT INTO scx_user_roles (user_id, role_id, scope_unit_id)
             SELECT $1, x."roleId", x."scopeUnitId" FROM jsonb_to_recordset($2::jsonb) AS x("roleId" text, "scopeUnitId" text)
             ON CONFLICT DO NOTHING`, [userId, JSON.stringify(list.map((a) => ({ roleId: a.roleId, scopeUnitId: a.scopeUnitId || null })))]);
  }

  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRecordPhoto = (r) => r && {
    id: r.id, userId: r.user_id, kind: r.kind || 'photo', status: r.status, storeId: r.store_id || '', sha256: r.sha256 || '', size: Number(r.size) || 0,
    width: Number(r.width) || 0, height: Number(r.height) || 0, avatarStoreId: r.avatar_store_id || '', avatarSha256: r.avatar_sha256 || '',
    avatarSize: Number(r.avatar_size) || 0, crop: r.crop || null, caseId: r.case_id || '', createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
    decidedBy: r.decided_by || '',
  };
  const RECORD_PHOTO_COLUMNS = { status: 'status', storeId: 'store_id', avatarStoreId: 'avatar_store_id', caseId: 'case_id', decidedAt: 'decided_at', decidedBy: 'decided_by' };
  const toFlow = (r) => r && { type: r.type, steps: Array.isArray(r.steps) ? r.steps : null, updatedAt: iso(r.updated_at), updatedBy: r.updated_by || '' };
  const toCase = (r) => r && {
    id: r.id, reference: r.reference || '', type: r.type, subjectUserId: r.subject_user_id, createdBy: r.created_by, unitId: r.unit_id || null,
    title: r.title || {}, payload: r.payload === undefined ? null : r.payload, context: r.context || {}, version: r.version, status: r.status,
    round: Number(r.round) || 1, steps: Array.isArray(r.steps) ? r.steps : [], history: Array.isArray(r.history) ? r.history : [],
    participants: Array.isArray(r.participants) ? r.participants : [], createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toDocTemplate = (r) => r && { ...(r.data || {}), key: r.key, updatedAt: iso(r.updated_at), updatedBy: r.updated_by || '' };
  const toIssued = (r) => r && {
    id: r.id, code: r.code, templateKey: r.template_key, title: r.title || {}, subjectUserId: r.subject_user_id, unitId: r.unit_id || null, lang: r.lang,
    fingerprint: r.fingerprint, snapshot: r.snapshot, issuedBy: r.issued_by || '', issuedAt: iso(r.issued_at), source: r.source || '',
    revokedAt: iso(r.revoked_at), revokedBy: r.revoked_by || null, revokeReason: r.revoke_reason || null,
  };
  const toDelegation = (r) => r && {
    id: r.id, fromUserId: r.from_user_id, toUserId: r.to_user_id, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), note: r.note || '', createdAt: iso(r.created_at),
  };
  const toRecord = (r) => r && { userId: r.user_id, open: r.open || {}, sealed: r.sealed || '', version: Number(r.version) || 0, updatedAt: iso(r.updated_at) };
  const toRecordChange = (r) => r && {
    id: r.id, userId: r.user_id, kind: r.kind, group: r.field_group, fields: Array.isArray(r.fields) ? r.fields : [], sealed: r.sealed || '', baseVersion: Number(r.base_version) || 0,
    baseHash: r.base_hash || '', caseId: r.case_id || null, status: r.status, createdBy: r.created_by || '', createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };
  const toRecordHistory = (r) => r && { id: r.id, userId: r.user_id, at: iso(r.at), by: r.by_id || '', action: r.action, fields: Array.isArray(r.fields) ? r.fields : [], changeId: r.change_id || null };
  const toRecordView = (r) => r && { id: r.id, recordUserId: r.record_user_id, viewerId: r.viewer_id, at: iso(r.at), what: r.what };
  const toProtectedHold = (r) => r && {
    id: r.id, kind: r.kind, userId: r.user_id || null, source: r.source || null, reason: r.reason || '', at: iso(r.at), until: iso(r.until_at),
    by: r.by_id || '', byName: r.by_name || '', fields: Array.isArray(r.fields) ? r.fields : [],
  };
  const toVaultCheck = (r) => r && { name: r.name, check: r.check_value, at: iso(r.at) };
  async function writeAssignees(q, caseId, c) {
    await q('DELETE FROM scx_case_assignees WHERE case_id = $1', [caseId]);
    if (c.status !== 'pending') return;
    const pairs = [];
    for (const s of c.steps) if (s.status === 'active') for (const userId of s.assignees || []) pairs.push({ userId, stepId: s.stepId });
    if (!pairs.length) return;
    await q(`INSERT INTO scx_case_assignees (case_id, user_id, step_id)
             SELECT $1, x."userId", x."stepId" FROM jsonb_to_recordset($2::jsonb) AS x("userId" text, "stepId" text) ON CONFLICT DO NOTHING`,
    [caseId, JSON.stringify(pairs)]);
  }

  async function insertCase(q, c) {
    if (c.reference) {
      await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`scx_cases.reference:${c.reference}`]);
      if ((await q('SELECT 1 AS x FROM scx_cases WHERE reference = $1 LIMIT 1', [c.reference])).length) throw new ConflictError('reference');
    }
    const [made] = await q(
      `INSERT INTO scx_cases (id, reference, type, subject_user_id, created_by, unit_id, title, payload, context, version, status, round, steps, history, participants, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb,
               date_trunc('milliseconds', coalesce($16::timestamptz, clock_timestamp())), date_trunc('milliseconds', coalesce($17::timestamptz, $16::timestamptz, clock_timestamp())))
       RETURNING *`,
      [c.id, c.reference || '', c.type, c.subjectUserId, c.createdBy, c.unitId || null, JSON.stringify(c.title || {}), JSON.stringify(c.payload === undefined ? null : c.payload),
        JSON.stringify(c.context || {}), c.version, c.status, Number(c.round) || 1, JSON.stringify(c.steps || []), JSON.stringify(c.history || []),
        JSON.stringify(c.participants || []), c.createdAt || null, c.updatedAt || null],
    );
    const out = toCase(made);
    await writeAssignees(q, out.id, out);
    return out;
  }

  const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
  const toTerm = (r) => r && {
    id: r.id, year: Number(r.year), code: r.code, name: r.name || {}, kind: r.kind, startsOn: r.starts_on || null, endsOn: r.ends_on || null,
    status: r.status, importedAt: iso(r.imported_at), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toEvent = (r) => r && {
    id: r.id, termId: r.term_id, kind: r.kind, name: r.name || {}, startsOn: r.starts_on, endsOn: r.ends_on, unitId: r.unit_id || null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toCourse = (r) => r && {
    code: r.code, name: r.name || {}, credits: Number(r.credits) || 0, creditPattern: r.credit_pattern || '', unitId: r.unit_id || null,
    prerequisites: Array.isArray(r.prerequisites) ? r.prerequisites : [], description: r.description || {}, active: r.active !== false,
    faculty: r.faculty || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toCurriculum = (r) => r && {
    id: r.id, code: r.code, unitId: r.unit_id || null, name: r.name || {}, degree: r.degree || {}, year: Number(r.year), totalCredits: Number(r.total_credits) || 0,
    categories: Array.isArray(r.categories) ? r.categories : [], courses: Array.isArray(r.courses) ? r.courses : [], active: r.active !== false,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toSection = (r) => r && {
    id: r.id, termId: r.term_id, courseCode: r.course_code, section: r.section, teacherIds: Array.isArray(r.teacher_ids) ? r.teacher_ids : [],
    seats: r.seats === null || r.seats === undefined ? null : Number(r.seats), schedule: Array.isArray(r.schedule) ? r.schedule : [], unitId: r.unit_id || null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toEnrollment = (r) => r && {
    sectionId: r.section_id, userId: r.user_id, termId: r.term_id, status: r.status, source: r.source, at: iso(r.changed_at), by: r.changed_by || '',
  };

  const REQUEST_SELECT = `
    SELECT r.*, i.kind AS item_kind, i.title AS item_title, i.icon AS item_icon
    FROM scx_requests r LEFT JOIN scx_items i ON i.id = r.item_id`;

  const adapter = {
    name: 'postgres',
    close: () => pool.end(),

    async findUserByLogin(identifier) {
      const id = String(identifier).trim().toLowerCase();
      return toUser(await one(`${USER_SELECT} WHERE lower(u.student_id) = $1 OR lower(u.email) = $1 LIMIT 1`, [id]));
    },

    async findUsersByStudentIds(ids) {
      const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
      const out = [];
      for (let i = 0; i < wanted.length; i += 5000) {
        out.push(...(await rows(`${USER_SELECT} WHERE lower(u.student_id) = ANY($1::text[])`, [wanted.slice(i, i + 5000)])).map(toUser));
      }
      return out;
    },

    async findUserById(id) {
      return toUser(await one(`${USER_SELECT} WHERE u.id = $1`, [id]));
    },

    /** The account a university sign-in identity is bound to (server/api/sso.js), or null. */
    async findUserBySsoSubject(subject) {
      return subject ? toUser(await one(`${USER_SELECT} WHERE u.sso_subject = $1`, [subject])) : null;
    },

    /** Sets (or clears, with null) the profile picture. Returns the previous one so its file can be removed. */
    async setUserAvatar(userId, avatar) {
      // One statement: lock the row, remember the old picture, set the new one.
      const r = await one(
        `WITH old AS (SELECT id, avatar FROM scx_users WHERE id = $1 FOR UPDATE)
         UPDATE scx_users u SET avatar = $2::jsonb FROM old WHERE u.id = old.id RETURNING old.avatar AS previous`,
        [userId, avatar ? JSON.stringify(avatar) : null],
      );
      return (r && r.previous) || null;
    },

    async createRecordPhoto(row) {
      try {
        return toRecordPhoto(await one(
          `INSERT INTO scx_record_photos (id, user_id, status, store_id, sha256, size, width, height, avatar_store_id, avatar_sha256, avatar_size, crop, case_id, created_at, kind)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, COALESCE($14::timestamptz, now()), $15) RETURNING *`,
          [row.id || crypto.randomUUID(), row.userId, row.status || 'pending', row.storeId || '', row.sha256 || '', Number(row.size) || 0, Number(row.width) || 0,
            Number(row.height) || 0, row.avatarStoreId || '', row.avatarSha256 || '', Number(row.avatarSize) || 0, row.crop ? JSON.stringify(row.crop) : null,
            row.caseId || '', row.createdAt || null, row.kind || 'photo'],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('pending');
        throw err;
      }
    },

    async getRecordPhoto(id) {
      return toRecordPhoto(await one('SELECT * FROM scx_record_photos WHERE id = $1', [String(id)]));
    },

    async listRecordPhotos(userId, { status = null } = {}) {
      const wanted = status === null || status === undefined || status === '' ? null : [].concat(status);
      return (await rows(
        'SELECT * FROM scx_record_photos WHERE user_id = $1 AND ($2::text[] IS NULL OR status = ANY($2::text[])) ORDER BY created_at DESC, id',
        [userId, wanted],
      )).map(toRecordPhoto);
    },

    async updateRecordPhoto(id, patch, { fromStatus = null } = {}) {
      const sets = [];
      const params = [String(id), fromStatus];
      for (const [k, col] of Object.entries(RECORD_PHOTO_COLUMNS)) {
        if (patch[k] === undefined) continue;
        params.push(patch[k]);
        sets.push(`${col} = $${params.length}${col === 'decided_at' ? '::timestamptz' : ''}`);
      }
      if (!sets.length) return toRecordPhoto(await one('SELECT * FROM scx_record_photos WHERE id = $1 AND ($2::text IS NULL OR status = $2)', params));
      return toRecordPhoto(await one(
        `UPDATE scx_record_photos SET ${sets.join(', ')} WHERE id = $1 AND ($2::text IS NULL OR status = $2) RETURNING *`,
        params,
      ));
    },

    async createUser({ studentId, email, name, faculty, facultyEn = '', passwordHash, role = 'student', staffFaculties = null, mustChangePassword = false, teaching = null, signedUp = false, ssoSubject = null, orgUnitId = null, roles = null, directoryId = null, withheld = null }) {
      const id = crypto.randomUUID();
      try {
        await inTransaction(async (q) => {
          await q(
            `INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash, staff_faculties, must_change_password, teaching,
                                    signed_up, sso_subject, org_unit_id, directory_id, withheld, faculty_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb, $16)`,
            [id, studentId, email, name, faculty || '', role, passwordHash,
              Array.isArray(staffFaculties) ? JSON.stringify(staffFaculties) : null, Boolean(mustChangePassword),
              teaching ? JSON.stringify(teaching) : null, Boolean(signedUp), ssoSubject || null, orgUnitId || null, directoryId || null,
              Array.isArray(withheld) && withheld.length ? JSON.stringify(withheld) : null, facultyEn ? String(facultyEn) : ''],
          );
          if (Array.isArray(roles)) await writeUserRoles(q, id, roles);
        });
        return this.findUserById(id);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(conflictField(err));
        throw err;
      }
    },

    async listAnnouncements({ limit = 10 } = {}) {
      const list = await rows('SELECT * FROM scx_announcements ORDER BY published_at DESC LIMIT $1', [pageNumber(limit)]);
      return list.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        important: a.important,
        publishedAt: new Date(a.published_at).toISOString(),
      }));
    },

    async listCategories() {
      return rows('SELECT id, name, icon, sort FROM scx_categories ORDER BY sort, id');
    },

    async updateCategory(id, patch) {
      const columns = { name: 'name', icon: 'icon', sort: 'sort' };
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        sets.push(`${column} = $${params.push(key === 'name' ? JSON.stringify(patch[key]) : patch[key])}${key === 'name' ? '::jsonb' : ''}`);
      }
      if (!sets.length) return one('SELECT id, name, icon, sort FROM scx_categories WHERE id = $1', [id]);
      return one(`UPDATE scx_categories SET ${sets.join(', ')} WHERE id = $1 RETURNING id, name, icon, sort`, params);
    },

    async listItems({ q = '', categoryId = '', kind = '', sort = 'popular', limit = 50 } = {}) {
      const where = [];
      const params = [];
      if (categoryId) where.push(`category_id = $${params.push(categoryId)}`);
      if (kind) where.push(`kind = $${params.push(kind)}`);
      // Search the text in every language, not the JSON keys ("en", "th"). A document without a description may
      // hold JSON null there (saved so before), which jsonb_each_text refuses: it is read as no text.
      if (q) {
        const n = params.push(like(q));
        where.push(`(EXISTS (SELECT 1 FROM jsonb_each_text(title) t WHERE t.value ILIKE $${n})
          OR EXISTS (SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(description) = 'object' THEN description ELSE '{}'::jsonb END) d
            WHERE d.value ILIKE $${n}))`);
      }
      const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
      // By name: sorted here with the same rule as the json adapter (Thai title first, Thai collation; SQL would
      // sort by one language and the database's own collation). The document list is small.
      if (sort === 'name') return (await rows(`SELECT * FROM scx_items ${filter}`, params)).map(toItem).sort(compareByName).slice(0, limit);
      params.push(pageNumber(limit));
      return (await rows(`SELECT * FROM scx_items ${filter} ORDER BY uses DESC, id COLLATE "C" LIMIT $${params.length}`, params)).map(toItem);
    },

    async getItem(id) {
      return toItem(await one('SELECT * FROM scx_items WHERE id = $1', [id]));
    },

    async incrementItemUse(id) {
      const r = await one('UPDATE scx_items SET uses = uses + 1 WHERE id = $1 RETURNING uses', [id]);
      return r ? r.uses : null;
    },

    async listRequests(userId, { q = '', status = '' } = {}) {
      const where = ['r.user_id = $1'];
      const params = [userId];
      if (status) where.push(`r.status = $${params.push(status)}`);
      if (q) {
        const n = params.push(like(q));
        where.push(`(EXISTS (SELECT 1 FROM jsonb_each_text(i.title) t WHERE t.value ILIKE $${n}) OR r.reference ILIKE $${n})`);
      }
      const list = await rows(`${REQUEST_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.updated_at DESC`, params);
      return list.map(toRequest);
    },

    async getRequest(userId, id) {
      return toRequest(await one(`${REQUEST_SELECT} WHERE r.id = $1 AND r.user_id = $2`, [id, userId]));
    },

    async createRequest({ userId, itemId, contact }) {
      const id = crypto.randomUUID();
      const reference = `SCX-${id.slice(0, 8).toUpperCase()}`;
      const history = JSON.stringify([{ status: 'submitted', at: new Date().toISOString() }]);
      try {
        await rows(
          `INSERT INTO scx_requests (id, reference, user_id, item_id, status, history, contact)
           VALUES ($1, $2, $3, $4, 'submitted', $5::jsonb, $6)`,
          [id, reference, userId, itemId, history, contact || null],
        );
      } catch (err) {
        // Unique partial index scx_requests_one_active blocks a second open request for the same item.
        if (err.code === '23505') throw new ConflictError('itemId');
        throw err;
      }
      return this.getRequest(userId, id);
    },

    // ----- Staff: every student's requests -----

    async listAllRequests({ q = '', status = '', limit = 200, offset = 0, sort = 'newest', faculties, orgUnits } = {}) {
      const where = [];
      const params = [];
      if (status) where.push(`r.status = $${params.push(status)}`);
      if (Array.isArray(faculties)) where.push(`u.faculty = ANY($${params.push(await facultyValues(faculties))}::text[])`);
      if (Array.isArray(orgUnits)) where.push(`u.org_unit_id = ANY($${params.push(orgUnits)}::text[])`);
      if (q) {
        const n = params.push(like(q));
        where.push(`(EXISTS (SELECT 1 FROM jsonb_each_text(i.title) t WHERE t.value ILIKE $${n})
          OR r.reference ILIKE $${n} OR u.name ILIKE $${n} OR u.student_id ILIKE $${n} OR u.email ILIKE $${n})`);
      }
      params.push(pageNumber(limit));
      const limitAt = params.length;
      params.push(pageNumber(offset));
      const order = sort === 'oldest' ? 'ASC' : 'DESC';
      // The id breaks ties: without it, rows changed at the same moment can come back in any order, so a page
      // could repeat a request and skip another.
      const sql = `${STAFF_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.updated_at ${order}, r.id ${order} LIMIT $${limitAt} OFFSET $${params.length}`;
      return (await rows(sql, params)).map(toRequest);
    },

    async getRequestById(id) {
      return toRequest(await one(`${STAFF_SELECT} WHERE r.id = $1`, [id]));
    },

    async updateRequest(id, { status, note, entry, from, signers }) {
      try {
        // With `from` (and `signers`), the row changes only if it still has that status (and that signer list):
        // checked and changed in one statement.
        const r = await one(
          `UPDATE scx_requests
             SET status = $2, note = coalesce($3, note), history = history || $4::jsonb, updated_at = $5
           WHERE id = $1 AND ($6::text IS NULL OR status = $6) AND ($7::jsonb IS NULL OR signers = $7::jsonb) RETURNING id`,
          [id, status, note === undefined ? null : note, JSON.stringify([entry]), entry.at, from === undefined ? null : from,
            signers === undefined ? null : JSON.stringify(signers || [])],
        );
        if (r) return this.getRequestById(id);
        if (from !== undefined || signers !== undefined) {
          const now = await one('SELECT ($2::text IS NULL OR status = $2) AS same_status FROM scx_requests WHERE id = $1', [id, from === undefined ? null : from]);
          if (now) throw new ConflictError(now.same_status ? 'signers' : 'status');
        }
        return null;
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('itemId');
        throw err;
      }
    },

    // ----- Teacher signatures (signers on a request) -----

    async setRequestSigners(id, signers, expected, from) {
      // With `from`, also only while the status is still that one (not approved or cancelled meanwhile).
      const r = await one(
        `UPDATE scx_requests SET signers = $2::jsonb, updated_at = now()
         WHERE id = $1 AND signers = $3::jsonb AND ($4::text IS NULL OR status = $4) RETURNING id`,
        [id, JSON.stringify(signers), JSON.stringify(expected || []), from === undefined ? null : from],
      );
      if (r) return this.getRequestById(id);
      const now = await one('SELECT ($2::text IS NULL OR status = $2) AS same_status FROM scx_requests WHERE id = $1', [id, from === undefined ? null : from]);
      if (now) throw new ConflictError(now.same_status ? 'signers' : 'status');
      return null;
    },

    async listRequestsForSigner(userId) {
      return (await rows(`${STAFF_SELECT} WHERE r.signers @> $1::jsonb ORDER BY r.updated_at DESC LIMIT 300`,
        [JSON.stringify([{ userId }])])).map(toRequest);
    },

    // ----- Class timetable (server/lib/timetable.js) -----

    async replaceTimetableTerm(term, { courses, sections }, { confirmed = null } = {}) {
      const termId = L.termIdOf(term);
      const now = new Date().toISOString();
      const unique = [...new Map(courses.map((c) => [c.code, c])).values()];
      await inTransaction(async (q) => {
        const t = L.termFromLegacy(term, now);
        await q(`INSERT INTO scx_terms (id, year, code, name, kind, starts_on, ends_on, status, imported_at)
                 VALUES ($1, $2, $3, $4::jsonb, $5, NULL, NULL, $6, now())
                 ON CONFLICT (id) DO UPDATE SET imported_at = now(), updated_at = now()`,
        [t.id, t.year, t.code, JSON.stringify(t.name), t.kind, t.status]);
        const current = new Map((await q('SELECT * FROM scx_courses WHERE code = ANY($1::text[])', [unique.map((c) => c.code)])).map((r) => [r.code, toCourse(r)]));
        const next = unique.map((c) => L.courseFromLegacy(c, current.get(c.code) || null, now));
        await q(`INSERT INTO scx_courses (code, name, credits, credit_pattern, unit_id, prerequisites, description, active, faculty)
                 SELECT x.code, x.name, x.credits, x."creditPattern", x."unitId", x.prerequisites, x.description, x.active, x.faculty
                 FROM jsonb_to_recordset($1::jsonb) AS x(code text, name jsonb, credits numeric, "creditPattern" text, "unitId" text, prerequisites jsonb, description jsonb, active boolean, faculty text)
                 ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, unit_id = EXCLUDED.unit_id, faculty = EXCLUDED.faculty, updated_at = now()`,
        [JSON.stringify(next)]);
        const given = [...new Map(sections.map((s) => {
          const id = L.sectionIdOf(termId, s.courseCode, s.section);
          return [id, { id, courseCode: s.courseCode, section: s.section, teacherIds: s.teacherIds || [], schedule: s.schedule || [] }];
        })).values()];
        const gone = (await q('SELECT id FROM scx_sections WHERE term_id = $1 AND NOT (id = ANY($2::text[])) FOR UPDATE', [termId, given.map((s) => s.id)])).map((r) => r.id);
        if (confirmed) {
          const seen = new Set([...confirmed.sections, ...confirmed.enrollments]);
          const lost = (await q('SELECT user_id, section_id FROM scx_enrollments WHERE section_id = ANY($1::text[]) FOR UPDATE', [gone])).map((r) => `${r.user_id}\n${r.section_id}`);
          if ([...gone, ...lost].some((k) => !seen.has(k))) throw new ConflictError('changed');
          if ((await sectionUse(q, gone)).some((x) => Object.keys(x.uses).some((k) => k !== 'students'))) throw new ConflictError('in_use');
        }
        await dropSections(q, gone);
        await q(`INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, seats, schedule, unit_id)
                 SELECT x.id, $1, x."courseCode", x.section, x."teacherIds", NULL, x.schedule, c.unit_id
                 FROM jsonb_to_recordset($2::jsonb) AS x(id text, "courseCode" text, section text, "teacherIds" jsonb, schedule jsonb)
                 LEFT JOIN scx_courses c ON c.code = x."courseCode"
                 ON CONFLICT (id) DO UPDATE SET course_code = EXCLUDED.course_code, section = EXCLUDED.section,
                   teacher_ids = EXCLUDED.teacher_ids, schedule = EXCLUDED.schedule, updated_at = now()`,
        [termId, JSON.stringify(given)]);
      });
    },

    async replaceEnrollments(term, enrollments, { confirmed = null } = {}) {
      const termId = L.termIdOf(term);
      const list = [...new Map(enrollments.map((e) => {
        const sectionId = L.normalizeSectionId(e.sectionId);
        return [`${e.userId}\n${sectionId}`, { userId: e.userId, sectionId }];
      })).values()];
      await inTransaction(async (q) => {
        if (!(await q('SELECT 1 FROM scx_terms WHERE id = $1', [termId])).length) throw new Error(`no timetable for term ${term}`);
        const lost = await q(`DELETE FROM scx_enrollments WHERE term_id = $1 AND status IN ('enrolled', 'audit') AND (user_id, section_id) NOT IN (
                   SELECT x."userId", x."sectionId" FROM jsonb_to_recordset($2::jsonb) AS x("userId" text, "sectionId" text)) RETURNING user_id, section_id`,
        [termId, JSON.stringify(list)]);
        if (confirmed) {
          const seen = new Set(confirmed);
          const changed = await q(`SELECT user_id, section_id FROM scx_enrollments WHERE term_id = $1 AND status NOT IN ('enrolled', 'audit') AND (user_id, section_id) IN (
                   SELECT x."userId", x."sectionId" FROM jsonb_to_recordset($2::jsonb) AS x("userId" text, "sectionId" text)) FOR UPDATE`,
          [termId, JSON.stringify(list)]);
          if ([...lost, ...changed].some((r) => !seen.has(`${r.user_id}\n${r.section_id}`))) throw new ConflictError('changed');
        }
        await q(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status, source, changed_at, changed_by)
                 SELECT x."sectionId", x."userId", $1, 'enrolled', 'import', now(), ''
                 FROM jsonb_to_recordset($2::jsonb) AS x("userId" text, "sectionId" text)
                 ON CONFLICT (section_id, user_id) DO UPDATE SET status = CASE WHEN scx_enrollments.status = 'audit' THEN 'audit' ELSE 'enrolled' END`,
        [termId, JSON.stringify(list)]);
        await q('UPDATE scx_terms SET imported_at = now() WHERE id = $1', [termId]);
      });
    },

    async setAdvisors(pairs) {
      await rows(`UPDATE scx_users u SET advisor_records = CASE WHEN x.confirmed IS TRUE AND x."advisorId" IS NOT NULL THEN x."advisorId"
                    WHEN u.advisor_id IS DISTINCT FROM x."advisorId" THEN NULL ELSE u.advisor_records END,
                  advisor_id = x."advisorId"
                  FROM jsonb_to_recordset($1::jsonb) AS x("userId" text, "advisorId" text, confirmed boolean) WHERE u.id = x."userId"`,
      [JSON.stringify(pairs)]);
    },

    async listTimetableTerms() {
      return (await rows(`SELECT t.id, t.imported_at,
          (SELECT count(DISTINCT s.course_code)::int FROM scx_sections s WHERE s.term_id = t.id) AS courses,
          (SELECT count(*)::int FROM scx_sections s WHERE s.term_id = t.id) AS sections,
          (SELECT count(*)::int FROM scx_enrollments e WHERE e.term_id = t.id AND e.status <> 'withdrawn') AS enrollments
        FROM scx_terms t`))
        .filter((r) => r.imported_at || r.sections > 0)
        .map((r) => ({ term: L.legacyTermOf(r.id), courses: r.courses, sections: r.sections, enrollments: r.enrollments, importedAt: iso(r.imported_at) }))
        .sort((a, b) => a.term.localeCompare(b.term));
    },

    async getTimetable(term) {
      const termId = L.termIdOf(term);
      const label = L.legacyTermOf(termId);
      const sections = (await rows('SELECT * FROM scx_sections WHERE term_id = $1', [termId])).map(toSection).sort(L.compareSections);
      const courses = await rows('SELECT code, name, faculty FROM scx_courses WHERE code IN (SELECT DISTINCT course_code FROM scx_sections WHERE term_id = $1) ORDER BY code', [termId]);
      return {
        term: label,
        courses: courses.map((c) => ({ code: c.code, name: L.legacyName(c.name), names: { en: (c.name || {}).en || '', th: (c.name || {}).th || '' }, faculty: c.faculty || '' })),
        sections: sections.map((s) => ({ id: s.id, term: label, courseCode: s.courseCode, section: s.section, teacherIds: s.teacherIds, schedule: s.schedule })),
      };
    },

    async listEnrollments(term, userId) {
      return (await rows(`SELECT section_id FROM scx_enrollments WHERE term_id = $1 AND user_id = $2 AND status IN ('enrolled', 'audit')`,
        [L.termIdOf(term), userId])).map((r) => r.section_id);
    },

    async legacyTimetable() {
      const found = await one(`SELECT to_regclass('scx_timetable_courses') IS NOT NULL AND to_regclass('scx_timetable_terms') IS NOT NULL
        AND to_regclass('scx_timetable_sections') IS NOT NULL AND to_regclass('scx_timetable_enrollments') IS NOT NULL AS ok`);
      if (!found || !found.ok) return null;
      const terms = await rows('SELECT term, imported_at FROM scx_timetable_terms WHERE moved_at IS NULL ORDER BY term');
      if (!terms.length) return null;
      const out = {};
      for (const t of terms) {
        out[t.term] = {
          courses: await rows('SELECT code, name, faculty FROM scx_timetable_courses WHERE term = $1 ORDER BY code', [t.term]),
          sections: (await rows('SELECT * FROM scx_timetable_sections WHERE term = $1 ORDER BY course_code, section', [t.term])).map((s) => ({
            id: s.id, term: s.term, courseCode: s.course_code, section: s.section, teacherIds: s.teacher_ids || [], schedule: s.schedule || [],
          })),
          enrollments: (await rows('SELECT user_id, section_id FROM scx_timetable_enrollments WHERE term = $1', [t.term])).map((e) => ({ userId: e.user_id, sectionId: e.section_id })),
          importedAt: iso(t.imported_at),
        };
      }
      return { terms: out };
    },

    async markLegacyTimetableMoved(term) {
      await rows('UPDATE scx_timetable_terms SET moved_at = now() WHERE term = $1', [term]);
    },

    async listTerms() {
      return (await rows('SELECT * FROM scx_terms')).map(toTerm).sort(L.compareTerms);
    },

    async saveTerm(t) {
      return toTerm(await one(`INSERT INTO scx_terms (id, year, code, name, kind, starts_on, ends_on, status, imported_at)
        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO UPDATE SET year = EXCLUDED.year, code = EXCLUDED.code, name = EXCLUDED.name, kind = EXCLUDED.kind,
          starts_on = EXCLUDED.starts_on, ends_on = EXCLUDED.ends_on, status = EXCLUDED.status,
          imported_at = coalesce(EXCLUDED.imported_at, scx_terms.imported_at), updated_at = now()
        RETURNING *`,
      [t.id, t.year, t.code, JSON.stringify(t.name || {}), t.kind, t.startsOn || null, t.endsOn || null, t.status, t.importedAt || null]));
    },

    async deleteTerm(id) {
      let gone = false;
      await inTransaction(async (q) => {
        if ((await q('SELECT 1 FROM scx_sections WHERE term_id = $1 LIMIT 1', [id])).length) throw new ConflictError('in_use');
        gone = (await q('DELETE FROM scx_terms WHERE id = $1 RETURNING id', [id])).length > 0;
      });
      return gone;
    },

    async listCalendarEvents({ termId } = {}) {
      return (await rows('SELECT * FROM scx_calendar_events WHERE ($1::text IS NULL OR term_id = $1) ORDER BY starts_on, ends_on, id', [termId || null])).map(toEvent);
    },

    async saveCalendarEvent(e) {
      try {
        return toEvent(await one(`INSERT INTO scx_calendar_events (id, term_id, kind, name, starts_on, ends_on, unit_id)
          VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
          ON CONFLICT (id) DO UPDATE SET term_id = EXCLUDED.term_id, kind = EXCLUDED.kind, name = EXCLUDED.name,
            starts_on = EXCLUDED.starts_on, ends_on = EXCLUDED.ends_on, unit_id = EXCLUDED.unit_id, updated_at = now()
          RETURNING *`,
        [e.id, e.termId, e.kind, JSON.stringify(e.name || {}), e.startsOn, e.endsOn, e.unitId || null]));
      } catch (err) {
        if (err.code === '23503') throw new ConflictError('term');
        throw err;
      }
    },

    async deleteCalendarEvent(id) {
      return (await rows('DELETE FROM scx_calendar_events WHERE id = $1 RETURNING id', [id])).length > 0;
    },

    async listCourses({ q = '', unitIds, active, limit = 50, offset = 0 } = {}) {
      const needle = String(q || '').trim();
      return (await rows(`SELECT * FROM scx_courses
        WHERE ($1::text = '' OR code ILIKE $2 OR name->>'en' ILIKE $2 OR name->>'th' ILIKE $2)
          AND ($3::text[] IS NULL OR unit_id = ANY($3::text[]))
          AND ($4::boolean IS NULL OR active = $4)
        ORDER BY code LIMIT $5 OFFSET $6`,
      [needle, like(needle), Array.isArray(unitIds) ? unitIds : null, typeof active === 'boolean' ? active : null, pageNumber(limit), pageNumber(offset)])).map(toCourse);
    },

    async getCourse(code) {
      return toCourse(await one('SELECT * FROM scx_courses WHERE code = $1', [code]));
    },

    async saveCourse(c) {
      return toCourse(await one(`INSERT INTO scx_courses (code, name, credits, credit_pattern, unit_id, prerequisites, description, active, faculty)
        VALUES ($1, $2::jsonb, $3, $4, $5, $6::jsonb, $7::jsonb, $8, coalesce($9, ''))
        ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, credits = EXCLUDED.credits, credit_pattern = EXCLUDED.credit_pattern,
          unit_id = EXCLUDED.unit_id, prerequisites = EXCLUDED.prerequisites, description = EXCLUDED.description, active = EXCLUDED.active,
          faculty = coalesce($9, scx_courses.faculty), updated_at = now()
        RETURNING *`,
      [c.code, JSON.stringify(c.name || {}), Number(c.credits) || 0, c.creditPattern || '', c.unitId || null, JSON.stringify(c.prerequisites || []),
        JSON.stringify(c.description || {}), c.active !== false, typeof c.faculty === 'string' ? c.faculty : null]));
    },

    async listCurricula({ unitIds } = {}) {
      return (await rows('SELECT * FROM scx_curricula WHERE ($1::text[] IS NULL OR unit_id = ANY($1::text[])) ORDER BY code',
        [Array.isArray(unitIds) ? unitIds : null])).map(toCurriculum);
    },

    async getCurriculum(id) {
      return toCurriculum(await one('SELECT * FROM scx_curricula WHERE id = $1', [id]));
    },

    async saveCurriculum(c) {
      try {
        return toCurriculum(await one(`INSERT INTO scx_curricula (id, code, unit_id, name, degree, year, total_credits, categories, courses, active)
          VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8::jsonb, $9::jsonb, $10)
          ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, unit_id = EXCLUDED.unit_id, name = EXCLUDED.name, degree = EXCLUDED.degree,
            year = EXCLUDED.year, total_credits = EXCLUDED.total_credits, categories = EXCLUDED.categories, courses = EXCLUDED.courses,
            active = EXCLUDED.active, updated_at = now()
          RETURNING *`,
        [c.id, c.code, c.unitId || null, JSON.stringify(c.name || {}), JSON.stringify(c.degree || {}), c.year, Number(c.totalCredits) || 0,
          JSON.stringify(c.categories || []), JSON.stringify(c.courses || []), c.active !== false]));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('code');
        throw err;
      }
    },

    async listSections({ termId, courseCode, courseCodes, ids, teacherId, unitIds, limit = 200, offset = 0 } = {}) {
      return (await rows(`SELECT * FROM scx_sections
        WHERE ($1::text IS NULL OR term_id = $1) AND ($2::text IS NULL OR course_code = $2)
          AND ($3::text IS NULL OR teacher_ids @> jsonb_build_array($3::text))
          AND ($4::text[] IS NULL OR unit_id = ANY($4::text[]))
          AND ($7::text[] IS NULL OR course_code = ANY($7::text[]))
          AND ($8::text[] IS NULL OR id = ANY($8::text[]))
        ORDER BY course_code, section, id LIMIT $5 OFFSET $6`,
      [termId || null, courseCode || null, teacherId || null, Array.isArray(unitIds) ? unitIds : null, pageNumber(limit), pageNumber(offset), Array.isArray(courseCodes) ? courseCodes : null, Array.isArray(ids) ? ids.map(String) : null])).map(toSection);
    },

    async listTermIdsWithSections() {
      return (await rows('SELECT t.id FROM scx_terms t WHERE EXISTS (SELECT 1 FROM scx_sections s WHERE s.term_id = t.id) ORDER BY t.id')).map((r) => r.id);
    },

    async getSection(id) {
      return toSection(await one('SELECT * FROM scx_sections WHERE id = $1', [id]));
    },

    async saveSection(s) {
      if (!(await one('SELECT 1 AS ok FROM scx_terms WHERE id = $1', [s.termId]))) throw new ConflictError('term');
      if (!(await one('SELECT 1 AS ok FROM scx_courses WHERE code = $1', [s.courseCode]))) throw new ConflictError('course');
      return toSection(await one(`INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, seats, schedule, unit_id)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8)
        ON CONFLICT (id) DO UPDATE SET term_id = EXCLUDED.term_id, course_code = EXCLUDED.course_code, section = EXCLUDED.section,
          teacher_ids = EXCLUDED.teacher_ids, seats = EXCLUDED.seats, schedule = EXCLUDED.schedule, unit_id = EXCLUDED.unit_id, updated_at = now()
        RETURNING *`,
      [s.id, s.termId, s.courseCode, s.section, JSON.stringify(s.teacherIds || []), Number.isInteger(s.seats) ? s.seats : null, JSON.stringify(s.schedule || []), s.unitId || null]));
    },

    async deleteSection(id, { unused = false } = {}) {
      let gone = false;
      await inTransaction(async (q) => {
        if (!(await q('SELECT 1 FROM scx_sections WHERE id = $1 FOR UPDATE', [id])).length) return;
        const [used] = unused ? await sectionUse(q, [id]) : [];
        if (used) throw Object.assign(new ConflictError('in_use'), { uses: used.uses });
        await dropSections(q, [id]);
        gone = true;
      });
      return gone;
    },

    async listSectionEnrollments({ sectionId, userId, termId, status } = {}) {
      const statuses = asList(status);
      return (await rows(`SELECT * FROM scx_enrollments
        WHERE ($1::text IS NULL OR section_id = $1) AND ($2::text IS NULL OR user_id = $2) AND ($3::text IS NULL OR term_id = $3)
          AND ($4::text[] IS NULL OR status = ANY($4::text[]))
        ORDER BY section_id, user_id`,
      [sectionId || null, userId || null, termId || null, statuses])).map(toEnrollment);
    },

    async setEnrollment(e, { seats = false, from = null, waitlistMax = null, history = null } = {}) {
      const status = e.status || 'enrolled';
      const counted = seats && (status === 'enrolled' || status === 'audit');
      const capped = Number.isInteger(waitlistMax);
      const write = (q) => q(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status, source, changed_at, changed_by)
        SELECT s.id, $2, s.term_id, $3, $4, coalesce($5::timestamptz, now()), $6 FROM scx_sections s WHERE s.id = $1
        ON CONFLICT (section_id, user_id) DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source,
          changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by
          WHERE $7::text[] IS NULL OR scx_enrollments.status = ANY($7::text[])
        RETURNING *`,
      [e.sectionId, e.userId, status, e.source || 'staff', e.at || null, e.by || '', from]).then((list) => list[0] || null);
      let r = null;
      if (counted || from || capped || history) {
        await inTransaction(async (q) => {
          const [s] = await q('SELECT id, seats FROM scx_sections WHERE id = $1 FOR UPDATE', [e.sectionId]);
          if (!s) return;
          if (counted && s.seats !== null && s.seats !== undefined) {
            const [n] = await q(`SELECT
              (SELECT count(*)::int FROM scx_enrollments WHERE section_id = $1 AND user_id <> $2 AND status IN ('enrolled', 'audit')) +
              (SELECT count(*)::int FROM scx_seat_holds WHERE section_id = $1 AND user_id <> $2) AS taken,
              EXISTS (SELECT 1 FROM scx_enrollments WHERE section_id = $1 AND user_id = $2 AND status IN ('enrolled', 'audit')) AS mine`, [e.sectionId, e.userId]);
            if (!n.mine && Number(n.taken) >= Number(s.seats)) throw new ConflictError('seats');
          }
          if (from) {
            const [mine] = await q('SELECT status FROM scx_enrollments WHERE section_id = $1 AND user_id = $2 FOR UPDATE', [e.sectionId, e.userId]);
            if (!from.includes(mine ? mine.status : null)) throw new ConflictError('status');
          }
          if (capped) {
            const [n] = await q("SELECT count(*)::int AS n FROM scx_enrollments WHERE section_id = $1 AND user_id <> $2 AND status = 'waitlisted'", [e.sectionId, e.userId]);
            if (Number(n.n) >= waitlistMax) throw new ConflictError('waitlist_full');
          }
          r = await write(q);
          if (!r) throw new ConflictError('status');
          if (history) await insertHistory(q, [history]);
        });
      } else r = await write(rows);
      if (!r) throw new ConflictError('section');
      return toEnrollment(r);
    },

    async removeEnrollment(sectionId, userId, { status = null, history = null } = {}) {
      const take = (q) => q('DELETE FROM scx_enrollments WHERE section_id = $1 AND user_id = $2 AND ($3::text IS NULL OR status = $3) RETURNING section_id', [sectionId, userId, status]).then((list) => list.length > 0);
      if (!history) return take(rows);
      let gone = false;
      await inTransaction(async (q) => {
        gone = await take(q);
        if (gone) await insertHistory(q, [history]);
      });
      return gone;
    },

    async countRequestsByStatus({ faculties, orgUnits } = {}) {
      const out = { submitted: 0, processing: 0, approved: 0, attention: 0, cancelled: 0, rejected: 0 };
      const where = [];
      const params = [];
      if (Array.isArray(faculties)) where.push(`u.faculty = ANY($${params.push(await facultyValues(faculties))}::text[])`);
      if (Array.isArray(orgUnits)) where.push(`u.org_unit_id = ANY($${params.push(orgUnits)}::text[])`);
      const sql = where.length
        ? `SELECT r.status, count(*)::int AS n FROM scx_requests r JOIN scx_users u ON u.id = r.user_id
           WHERE ${where.join(' AND ')} GROUP BY r.status`
        : 'SELECT status, count(*)::int AS n FROM scx_requests GROUP BY status';
      for (const r of await rows(sql, params)) out[r.status] = r.n;
      return out;
    },

    // ----- Account management (admin) -----

    async listUsers({ q = '', role = '', active, limit = 200, roleId = '', roleScopeUnitIds, orgUnitId, orgUnitIds, ids, advisorId = '', advisorRecords = '', nameOrNumber = false, strict = false } = {}) {
      const where = [];
      const params = [];
      if (Array.isArray(ids)) where.push(`u.id = ANY($${params.push(ids.map(String))}::text[])`);
      if (Array.isArray(orgUnitIds)) where.push(`u.org_unit_id = ANY($${params.push(orgUnitIds.map(String))}::text[])`);
      if (advisorId) where.push(`u.advisor_id = $${params.push(advisorId)}`);
      if (advisorRecords) where.push(`u.advisor_records = $${params.push(advisorRecords)}`);
      if (role) where.push(`u.role = $${params.push(role)}`);
      if (active !== undefined) where.push(`u.active = $${params.push(Boolean(active))}`);
      if (roleId && Array.isArray(roleScopeUnitIds)) {
        where.push(`EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = $${params.push(roleId)}
          AND (x.scope_unit_id IS NULL OR x.scope_unit_id = ANY($${params.push(roleScopeUnitIds.map(String))}::text[])))`);
      } else if (roleId) where.push(`EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = $${params.push(roleId)})`);
      if (orgUnitId === null) where.push('u.org_unit_id IS NULL');
      else if (orgUnitId !== undefined) where.push(`u.org_unit_id = $${params.push(orgUnitId)}`);
      if (q && strict) {
        const text = String(q).normalize('NFC').trim();
        const words = text.split(/\s+/).filter(Boolean).slice(0, 2);
        const start = (w) => String(w).replace(/[\\%_]/g, (m) => `\\${m}`);
        const exact = params.push(text.toLowerCase());
        const first = params.push(`${start(words[0] || '')}%`);
        const last = words[1] ? params.push(`% ${start(words[1])}%`) : 0;
        where.push(`(lower(u.student_id) = $${exact} OR lower(u.email) = $${exact} OR (u.name ILIKE $${first}${last ? ` AND u.name ILIKE $${last}` : ''}))`);
      } else if (q) {
        const n = params.push(like(q));
        where.push(nameOrNumber ? `(u.name ILIKE $${n} OR u.student_id ILIKE $${n})` : `(u.name ILIKE $${n} OR u.student_id ILIKE $${n} OR u.email ILIKE $${n} OR u.faculty ILIKE $${n})`);
      }
      params.push(pageNumber(limit));
      return (await rows(`${USER_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY u.name COLLATE scx_name LIMIT $${params.length}`, params)).map(toUser);
    },

    async searchTeachers({ text, anchor = 'none', limit = 25 } = {}) {
      const needle = String(text || '').normalize('NFC');
      if (!needle) return [];
      const escaped = needle.replace(/[\\%_]/g, (m) => `\\${m}`);
      const pattern = anchor === 'start' ? `${escaped}%` : anchor === 'end' ? `%${escaped}` : `%${escaped}%`;
      return (await rows(`SELECT u.id, u.name, u.faculty, u.org_unit_id FROM scx_users u
        WHERE u.active AND u.name ILIKE $1 ESCAPE '\\'
          AND EXISTS (SELECT 1 FROM scx_sections s WHERE s.teacher_ids @> jsonb_build_array(u.id::text))
        ORDER BY u.name COLLATE scx_name, u.id LIMIT $2`, [pattern, pageNumber(limit)]))
        .map((r) => ({ id: r.id, name: r.name, faculty: r.faculty || '', orgUnitId: r.org_unit_id || null }));
    },

    async updateUser(id, patch, { expect = null } = {}) {
      const columns = {
        name: 'name', email: 'email', faculty: 'faculty', facultyEn: 'faculty_en', role: 'role', active: 'active',
        staffFaculties: 'staff_faculties', passwordHash: 'password_hash', mustChangePassword: 'must_change_password',
        teaching: 'teaching', advisorId: 'advisor_id', twoFactor: 'two_factor', ssoSubject: 'sso_subject', orgUnitId: 'org_unit_id', invitedAt: 'invited_at', lang: 'lang', directoryId: 'directory_id',
        withheld: 'withheld', advisorRecords: 'advisor_records', ssoUnlinked: 'sso_unlinked',
      };
      const JSONB = new Set(['staffFaculties', 'teaching', 'twoFactor', 'withheld']);
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        const value = key === 'facultyEn' ? String(patch[key] || '') : key === 'withheld' ?(Array.isArray(patch[key]) && patch[key].length ? JSON.stringify(patch[key]) : null) : JSONB.has(key) ? (patch[key] ? JSON.stringify(patch[key]) : null) : key === 'ssoSubject' || key === 'orgUnitId' || key === 'invitedAt' || key === 'lang' || key === 'directoryId' || key === 'advisorRecords' ? patch[key] || null : patch[key];
        sets.push(`${column} = $${params.push(value)}${JSONB.has(key) ? '::jsonb' : ''}`);
      }
      const newRoles = Array.isArray(patch.roles) ? patch.roles : null;
      const marks = patch.confirmed !== undefined || Boolean(newRoles);
      if (!sets.length && !marks) return this.findUserById(id);
      const only = userExpectation(expect);
      const where = ['id = $1'];
      const whereParams = sets.length ? params : [id];
      if ('twoFactor' in only) where.push(`NULLIF(two_factor, 'null'::jsonb) IS NOT DISTINCT FROM $${whereParams.push(only.twoFactor ? JSON.stringify(only.twoFactor) : null)}::jsonb`);
      if ('passwordHash' in only) where.push(`COALESCE(password_hash, '') = $${whereParams.push(only.passwordHash || '')}`);
      try {
        let found = true;
        await inTransaction(async (q) => {
          if (sets.length) found = (await q(`UPDATE scx_users SET ${sets.join(', ')} WHERE ${where.join(' AND ')} RETURNING id`, whereParams)).length > 0;
          else found = (await q(`SELECT id FROM scx_users WHERE ${where.join(' AND ')} FOR UPDATE`, whereParams)).length > 0;
          if (found && newRoles) await writeUserRoles(q, id, newRoles);
          if (!found || !marks) return;
          const [row] = await q('SELECT confirmed FROM scx_users WHERE id = $1 FOR UPDATE', [id]);
          const held = await q('SELECT role_id AS "roleId", scope_unit_id AS "scopeUnitId" FROM scx_user_roles WHERE user_id = $1', [id]);
          const kept = keepConfirmed(patch.confirmed !== undefined ? patch.confirmed : row && row.confirmed, held);
          await q('UPDATE scx_users SET confirmed = $2::jsonb WHERE id = $1', [id, kept.length ? JSON.stringify(kept) : null]);
        });
        return found ? this.findUserById(id) : null;
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(conflictField(err));
        throw err;
      }
    },

    async listOrgUnits() {
      return (await rows("SELECT * FROM scx_org_units ORDER BY sort, name->>'en', id")).map(toUnit);
    },

    async createOrgUnit(u) {
      try {
        return toUnit(await one(
          `INSERT INTO scx_org_units (id, kind, parent_id, code, name, subtype, site_code, active, sort, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, coalesce($10::timestamptz, now()), coalesce($11::timestamptz, now())) RETURNING *`,
          [u.id, u.kind, u.parentId || null, u.code, JSON.stringify(u.name || {}), u.subtype || '', u.siteCode || '', u.active !== false,
            Number(u.sort) || 0, u.createdAt || null, u.updatedAt || null],
        ));
      } catch (err) {
        if (err.code === '23505') {
          const name = String(err.constraint || '');
          throw new ConflictError(name.includes('code') ? 'code' : name.includes('university') ? 'university' : 'id');
        }
        throw err;
      }
    },

    async updateOrgUnit(id, patch) {
      const columns = { parentId: 'parent_id', code: 'code', name: 'name', subtype: 'subtype', siteCode: 'site_code', active: 'active', sort: 'sort' };
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        const value = key === 'name' ? JSON.stringify(patch[key]) : key === 'parentId' ? patch[key] || null : patch[key];
        sets.push(`${column} = $${params.push(value)}${key === 'name' ? '::jsonb' : ''}`);
      }
      sets.push('updated_at = now()');
      try {
        return toUnit(await one(`UPDATE scx_org_units SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('code');
        throw err;
      }
    },

    async deleteOrgUnit(id) {
      const used = await one(
        `SELECT EXISTS (SELECT 1 FROM scx_org_units WHERE parent_id = $1) OR EXISTS (SELECT 1 FROM scx_users WHERE org_unit_id = $1)
           OR EXISTS (SELECT 1 FROM scx_user_roles WHERE scope_unit_id = $1) AS used`, [id],
      );
      if (used && used.used) throw new ConflictError('in_use');
      const keyed = await one(`SELECT EXISTS (SELECT 1 FROM scx_api_keys WHERE unit_id = $1 AND status IN ('active', 'pending')) AS used`, [id]);
      if (keyed && keyed.used) throw new ConflictError('api_keys');
      try {
        return (await rows('DELETE FROM scx_org_units WHERE id = $1 RETURNING id', [id])).length > 0;
      } catch (err) {
        if (err.code === '23503') throw new ConflictError('in_use');
        throw err;
      }
    },

    async listRoles() {
      return (await rows('SELECT * FROM scx_roles ORDER BY built_in DESC, id')).map(toRole);
    },

    async createRole(r) {
      try {
        return toRole(await one(
          `INSERT INTO scx_roles (id, name, permissions, built_in, require_two_factor, idle_minutes, created_at, updated_at, right_ids)
           VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, coalesce($7::timestamptz, now()), coalesce($8::timestamptz, now()), $9::jsonb) RETURNING *`,
          [r.id, JSON.stringify(r.name || {}), JSON.stringify(r.permissions || []), r.builtIn === true, r.requireTwoFactor === true,
            Math.max(0, Math.floor(Number(r.idleMinutes) || 0)), r.createdAt || null, r.updatedAt || null, JSON.stringify(freshRightIds(r.permissions || []))],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
    },

    async updateRole(id, patch) {
      const columns = { name: 'name', permissions: 'permissions', requireTwoFactor: 'require_two_factor', idleMinutes: 'idle_minutes' };
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        const json = key === 'name' || key === 'permissions';
        sets.push(`${column} = $${params.push(json ? JSON.stringify(patch[key]) : key === 'idleMinutes' ? Math.max(0, Math.floor(Number(patch[key]) || 0)) : patch[key] === true)}${json ? '::jsonb' : ''}`);
      }
      sets.push('updated_at = now()');
      if (patch.permissions === undefined && !Array.isArray(patch.grandfathered)) return toRole(await one(`UPDATE scx_roles SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params));
      let saved = null;
      await inTransaction(async (q) => {
        const [row] = await q('SELECT permissions, right_ids, grandfathered FROM scx_roles WHERE id = $1 FOR UPDATE', [id]);
        if (!row) return;
        if (patch.permissions !== undefined) sets.push(`right_ids = $${params.push(JSON.stringify(nextRightIds(row.permissions, row.right_ids, patch.permissions)))}::jsonb`);
        if (Array.isArray(patch.grandfathered)) {
          const all = [...new Set([...(Array.isArray(row.grandfathered) ? row.grandfathered : []), ...patch.grandfathered.map(String)])];
          sets.push(`grandfathered = $${params.push(JSON.stringify(all))}::jsonb`);
        }
        [saved] = await q(`UPDATE scx_roles SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
      });
      return toRole(saved);
    },

    async deleteRole(id) {
      const used = await one('SELECT EXISTS (SELECT 1 FROM scx_user_roles WHERE role_id = $1) AS used', [id]);
      if (used && used.used) throw new ConflictError('in_use');
      try {
        return (await rows('DELETE FROM scx_roles WHERE id = $1 RETURNING id', [id])).length > 0;
      } catch (err) {
        if (err.code === '23503') throw new ConflictError('in_use');
        throw err;
      }
    },

    async listFaculties() {
      return uniqueFaculties((await rows('SELECT DISTINCT faculty FROM scx_users')).map((r) => r.faculty));
    },

    // ----- Attached files (metadata; the bytes live in the upload folder) -----

    async addFile(f, { max, statuses } = {}) {
      const insert = (q) => q(
        `INSERT INTO scx_files (id, request_id, owner_id, kind, name, mime, size, store_id, sha256, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [f.id, f.requestId, f.ownerId, f.kind, f.name, f.mime, f.size, f.storeId, f.sha256 || null, f.createdAt],
      );
      if (max === undefined && !statuses) {
        await insert(rows);
        return f;
      }
      await inTransaction(async (q) => {
        // The request row is locked first, so a second upload to the same request waits here until this one is
        // saved; its count (a new statement, so it sees what was saved) then includes this file.
        const r = (await q('SELECT status FROM scx_requests WHERE id = $1 FOR UPDATE', [f.requestId]))[0];
        if (!r || (statuses && !statuses.includes(r.status))) throw new ConflictError('status');
        if (max !== undefined) {
          const { n } = (await q('SELECT count(*)::int AS n FROM scx_files WHERE request_id = $1 AND kind = $2', [f.requestId, f.kind]))[0];
          if (n >= max) throw new ConflictError('files');
        }
        await insert(q);
      });
      return f;
    },

    async updateFileStore(id, storeId) {
      return toFile(await one('UPDATE scx_files SET store_id = $2 WHERE id = $1 RETURNING *', [id, storeId]));
    },

    async listFiles(requestIds) {
      if (!requestIds.length) return [];
      return (await rows('SELECT * FROM scx_files WHERE request_id = ANY($1::text[]) ORDER BY created_at', [requestIds])).map(toFile);
    },

    async getFile(id) {
      return toFile(await one('SELECT * FROM scx_files WHERE id = $1', [id]));
    },

    async listCancelledFiles() {
      return (await rows(`SELECT f.* FROM scx_files f JOIN scx_requests r ON r.id = f.request_id
        WHERE r.status = 'cancelled' AND f.kind = 'student' ORDER BY f.created_at`)).map(toFile);
    },

    // ----- Announcements and the document list (staff) -----

    async createAnnouncement(a) {
      await rows('INSERT INTO scx_announcements (id, title, body, important, published_at) VALUES ($1, $2::jsonb, $3::jsonb, $4, $5)',
        [a.id, JSON.stringify(a.title), JSON.stringify(a.body || null), Boolean(a.important), a.publishedAt]);
      return a;
    },

    async updateAnnouncement(id, patch) {
      const cur = await one('SELECT * FROM scx_announcements WHERE id = $1', [id]);
      if (!cur) return null;
      const next = { ...toAnnouncement(cur), ...patch };
      await rows('UPDATE scx_announcements SET title = $2::jsonb, body = $3::jsonb, important = $4 WHERE id = $1',
        [id, JSON.stringify(next.title), JSON.stringify(next.body || null), Boolean(next.important)]);
      return next;
    },

    async deleteAnnouncement(id) {
      return (await rows('DELETE FROM scx_announcements WHERE id = $1 RETURNING id', [id])).length > 0;
    },

    async createItem(i) {
      try {
        await rows(
          `INSERT INTO scx_items (id, kind, category_id, title, description, icon, file, file_name, uses, signing, fields)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10::jsonb, $11::jsonb)`,
          [i.id, i.kind, i.categoryId, JSON.stringify(i.title), i.description ? JSON.stringify(i.description) : null, i.icon || null, i.file || null, i.fileName || null, i.uses || 0,
            i.signing ? JSON.stringify(i.signing) : null, i.fields && i.fields.length ? JSON.stringify(i.fields) : null],
        );
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
      return i;
    },

    async updateItem(id, patch) {
      const cur = toItem(await one('SELECT * FROM scx_items WHERE id = $1', [id]));
      if (!cur) return null;
      const next = { ...cur, ...patch };
      await rows(
        `UPDATE scx_items SET kind = $2, category_id = $3, title = $4::jsonb, description = $5::jsonb, icon = $6, file = $7, file_name = $8,
           signing = $9::jsonb, fields = $10::jsonb
         WHERE id = $1`,
        [id, next.kind, next.categoryId, JSON.stringify(next.title), next.description ? JSON.stringify(next.description) : null, next.icon || null, next.file || null, next.fileName || null,
          next.signing ? JSON.stringify(next.signing) : null, next.fields && next.fields.length ? JSON.stringify(next.fields) : null],
      );
      return next;
    },

    async deleteItem(id) {
      try {
        return (await rows('DELETE FROM scx_items WHERE id = $1 RETURNING id', [id])).length > 0;
      } catch (err) {
        if (err.code === '23503') throw new ConflictError('in_use');
        throw err;
      }
    },

    // ----- Messages from the public contact pages (/contact, /qa, /feedback) -----

    async createMessage(m) {
      return toMessage(await one(
        `INSERT INTO scx_messages (id, kind, category, name, email, phone, subject, body, status, answer, answered_by, answered_at, published, ip_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
        [m.id, m.kind, m.category || '', m.name || '', m.email || '', m.phone || '', m.subject || '', m.body || '', m.status || 'new',
          m.answer || '', m.answeredBy || '', m.answeredAt || null, m.published === true, m.ipHash || '', m.createdAt],
      ));
    },

    async listMessages({ kind = '', status = '', published, limit = 50, offset = 0 } = {}) {
      const { sql, params } = messageWhere({ kind, status, published });
      params.push(pageNumber(limit));
      const limitAt = params.length;
      params.push(pageNumber(offset));
      return (await rows(`SELECT * FROM scx_messages ${sql} ORDER BY created_at DESC, id DESC LIMIT $${limitAt} OFFSET $${params.length}`, params)).map(toMessage);
    },

    async countMessages({ kind = '', published } = {}) {
      const out = { new: 0, read: 0, answered: 0, closed: 0, total: 0 };
      const { sql, params } = messageWhere({ kind, published });
      for (const r of await rows(`SELECT status, count(*)::int AS n FROM scx_messages ${sql} GROUP BY status`, params)) {
        out[r.status] = r.n;
        out.total += r.n;
      }
      return out;
    },

    async getMessage(id) {
      return toMessage(await one('SELECT * FROM scx_messages WHERE id = $1', [id]));
    },

    async updateMessage(id, patch) {
      const columns = { status: 'status', answer: 'answer', answeredBy: 'answered_by', answeredAt: 'answered_at', published: 'published' };
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] !== undefined) sets.push(`${column} = $${params.push(patch[key])}`);
      }
      if (!sets.length) return this.getMessage(id);
      return toMessage(await one(`UPDATE scx_messages SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params));
    },

    async deleteMessage(id) {
      return (await rows('DELETE FROM scx_messages WHERE id = $1 RETURNING id', [id])).length > 0;
    },

    async countMessageSendersBefore({ before }) {
      return (await one(`SELECT count(*)::int AS n FROM scx_messages WHERE status IN ('answered', 'closed') AND coalesce(answered_at, created_at) < $1::timestamptz
        AND (name <> '' OR email <> '' OR phone <> '' OR ip_hash <> '')`, [String(before)])).n;
    },

    async anonymiseMessageSendersBefore({ before, limit }) {
      return (await one(`WITH d AS (UPDATE scx_messages SET name = '', email = '', phone = '', ip_hash = '' WHERE id IN (SELECT id FROM scx_messages
        WHERE status IN ('answered', 'closed') AND coalesce(answered_at, created_at) < $1::timestamptz AND (name <> '' OR email <> '' OR phone <> '' OR ip_hash <> '')
        ORDER BY coalesce(answered_at, created_at), id LIMIT $2) RETURNING 1) SELECT count(*)::int AS n FROM d`, [String(before), Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },

    // ----- Passkeys (sign in with fingerprint or face) -----

    async listPasskeys(userId) {
      return (await rows('SELECT * FROM scx_passkeys WHERE user_id = $1 ORDER BY created_at DESC', [userId])).map(toPasskey);
    },

    async findPasskey(id) {
      return toPasskey(await one('SELECT * FROM scx_passkeys WHERE id = $1', [id]));
    },

    async addPasskey(p) {
      try {
        await rows(
          `INSERT INTO scx_passkeys (id, user_id, public_key, alg, sign_count, transports, label, backed_up, created_at)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7, $8, $9)`,
          [p.id, p.userId, JSON.stringify(p.publicKey), p.alg, p.signCount, JSON.stringify(p.transports || []), p.label, p.backedUp, p.createdAt],
        );
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
      return p;
    },

    async updatePasskeyUse(id, signCount) {
      await rows('UPDATE scx_passkeys SET sign_count = $2, last_used_at = now() WHERE id = $1', [id, signCount]);
    },

    async deletePasskey(userId, id) {
      const r = await rows('DELETE FROM scx_passkeys WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId]);
      return r.length > 0;
    },

    /** Every passkey of one person (admin resets). Returns how many were removed. */
    async deleteUserPasskeys(userId) {
      return (await rows('DELETE FROM scx_passkeys WHERE user_id = $1 RETURNING id', [userId])).length;
    },

    /** { userId: number of passkeys } for these people (0 for none). */
    async countPasskeys(userIds) {
      const counts = Object.fromEntries(userIds.map((id) => [id, 0]));
      if (!userIds.length) return counts;
      const found = await rows('SELECT user_id, count(*)::int AS n FROM scx_passkeys WHERE user_id = ANY($1::text[]) GROUP BY user_id', [userIds]);
      for (const r of found) counts[r.user_id] = r.n;
      return counts;
    },

    // ----- University pages (/edu) kept in the database (server/lib/site-sync.js) -----

    /** Every stored path with its fingerprint (no contents). */
    async listSiteFiles() {
      return (await rows('SELECT path, sha256 FROM scx_site_files ORDER BY path')).map((r) => ({ path: r.path, sha256: r.sha256 }));
    },

    /** The stored bytes of one path (JSON is given back as text), or null. */
    async readSiteFile(p) {
      const r = await one('SELECT data, bytes FROM scx_site_files WHERE path = $1', [p]);
      if (!r) return null;
      return r.bytes ? Buffer.from(r.bytes) : Buffer.from(`${JSON.stringify(r.data, null, 2)}\n`, 'utf8');
    },

    /** Stores one path: `.json` (and "@" settings) as JSONB so it can be read in the database, anything else as bytes. */
    async writeSiteFile(p, buf, sha256) {
      const isJson = p.endsWith('.json') || p.startsWith('@');
      let data = null;
      if (isJson) {
        try {
          data = JSON.parse(buf.toString('utf8'));
        } catch {
          data = null;
        }
      }
      await rows(
        `INSERT INTO scx_site_files (path, data, bytes, sha256, size, updated_at) VALUES ($1, $2::jsonb, $3, $4, $5, now())
         ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, bytes = EXCLUDED.bytes, sha256 = EXCLUDED.sha256, size = EXCLUDED.size, updated_at = now()`,
        [p, data === null ? null : JSON.stringify(data), data === null ? buf : null, sha256, buf.length],
      );
    },

    /** Removes one path, or everything under a folder when `prefix` ends with "/". */
    async deleteSiteFiles(prefix) {
      if (prefix.endsWith('/')) await rows("DELETE FROM scx_site_files WHERE left(path, length($1)) = $1", [prefix]);
      else await rows('DELETE FROM scx_site_files WHERE path = $1', [prefix]);
    },

    async getWorkflowFlow(type) {
      return toFlow(await one('SELECT * FROM scx_workflow_flows WHERE type = $1', [type]));
    },

    async listWorkflowFlows() {
      return (await rows('SELECT * FROM scx_workflow_flows ORDER BY type')).map(toFlow);
    },

    async saveWorkflowFlow(flow) {
      return toFlow(await one(
        `INSERT INTO scx_workflow_flows (type, steps, updated_at, updated_by) VALUES ($1, $2::jsonb, coalesce($3::timestamptz, now()), $4)
         ON CONFLICT (type) DO UPDATE SET steps = EXCLUDED.steps, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by RETURNING *`,
        [flow.type, flow.steps ? JSON.stringify(flow.steps) : null, flow.updatedAt || null, flow.updatedBy || ''],
      ));
    },

    async createCase(c) {
      let made = null;
      try {
        await inTransaction(async (q) => { made = await insertCase(q, c); });
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
      return made;
    },

    async getCase(id) {
      return toCase(await one('SELECT * FROM scx_cases WHERE id = $1', [id]));
    },

    async updateCase(id, patch, { expectedUpdatedAt } = {}) {
      const columns = { title: 'title', payload: 'payload', context: 'context', version: 'version', status: 'status', round: 'round', steps: 'steps', history: 'history', participants: 'participants', unitId: 'unit_id' };
      const JSONB = new Set(['title', 'payload', 'context', 'steps', 'history', 'participants']);
      const sets = [];
      const params = [id, expectedUpdatedAt === undefined ? null : expectedUpdatedAt];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        const value = JSONB.has(key) ? JSON.stringify(patch[key]) : key === 'round' ? Number(patch[key]) || 1 : patch[key];
        sets.push(`${column} = $${params.push(value)}${JSONB.has(key) ? '::jsonb' : ''}`);
      }
      sets.push("updated_at = greatest(date_trunc('milliseconds', clock_timestamp()), updated_at + interval '1 millisecond')");
      let saved = null;
      await inTransaction(async (q) => {
        saved = (await q(`UPDATE scx_cases SET ${sets.join(', ')} WHERE id = $1 AND ($2::timestamptz IS NULL OR updated_at = $2::timestamptz) RETURNING *`, params))[0] || null;
        if (saved) await writeAssignees(q, id, toCase(saved));
      });
      if (saved) return toCase(saved);
      if (expectedUpdatedAt !== undefined && (await one('SELECT 1 AS x FROM scx_cases WHERE id = $1', [id]))) throw new ConflictError('case');
      return null;
    },

    async listCases({ type, status, subjectUserId, owner, assignee, limit = 50, offset = 0 } = {}) {
      const list = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
      const where = [];
      const params = [];
      if (list(type)) where.push(`c.type = ANY($${params.push(list(type))}::text[])`);
      if (list(status)) where.push(`c.status = ANY($${params.push(list(status))}::text[])`);
      if (subjectUserId) where.push(`c.subject_user_id = $${params.push(subjectUserId)}`);
      if (owner) {
        const n = params.push(owner);
        where.push(`(c.subject_user_id = $${n} OR c.created_by = $${n})`);
      }
      if (list(assignee)) where.push(`EXISTS (SELECT 1 FROM scx_case_assignees a WHERE a.case_id = c.id AND a.user_id = ANY($${params.push(list(assignee))}::text[]))`);
      const lim = params.push(pageNumber(limit));
      const off = params.push(pageNumber(offset));
      return (await rows(`SELECT c.* FROM scx_cases c ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.updated_at DESC, c.id DESC LIMIT $${lim} OFFSET $${off}`, params)).map(toCase);
    },

    async listDelegations({ toUserId, fromUserId, at, endedBefore } = {}) {
      const where = [];
      const params = [];
      if (toUserId) where.push(`to_user_id = $${params.push(toUserId)}`);
      if (fromUserId) where.push(`from_user_id = $${params.push(fromUserId)}`);
      if (at) {
        const n = params.push(at);
        where.push(`starts_at <= $${n}::timestamptz AND ends_at > $${n}::timestamptz`);
      }
      if (endedBefore) where.push(`ends_at <= $${params.push(endedBefore)}::timestamptz`);
      return (await rows(`SELECT * FROM scx_delegations ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY starts_at DESC, id DESC`, params)).map(toDelegation);
    },

    async createDelegation(d) {
      try {
        return toDelegation(await one(
          `INSERT INTO scx_delegations (id, from_user_id, to_user_id, starts_at, ends_at, note, created_at)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, coalesce($7::timestamptz, now())) RETURNING *`,
          [d.id, d.fromUserId, d.toUserId, d.startsAt, d.endsAt, d.note || '', d.createdAt || null],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
    },

    async deleteDelegation(id) {
      return (await rows('DELETE FROM scx_delegations WHERE id = $1 RETURNING id', [id])).length > 0;
    },

    async getDocTemplate(key) {
      return toDocTemplate(await one('SELECT * FROM scx_doc_templates WHERE key = $1', [key]));
    },

    async listDocTemplates() {
      return (await rows('SELECT * FROM scx_doc_templates ORDER BY key')).map(toDocTemplate);
    },

    async saveDocTemplate(t) {
      const { key, updatedAt, updatedBy, ...rest } = t;
      return toDocTemplate(await one(
        `INSERT INTO scx_doc_templates (key, data, updated_at, updated_by) VALUES ($1, $2::jsonb, coalesce($3::timestamptz, now()), $4)
         ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by RETURNING *`,
        [key, JSON.stringify(rest), updatedAt || null, updatedBy || ''],
      ));
    },

    async createIssuedDocument(d) {
      try {
        return toIssued(await one(
          `INSERT INTO scx_issued_documents (id, code, template_key, title, subject_user_id, unit_id, lang, fingerprint, snapshot, issued_by, issued_at, source)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, coalesce($11::timestamptz, now()), $12) RETURNING *`,
          [d.id, d.code, d.templateKey, JSON.stringify(d.title || {}), d.subjectUserId, d.unitId || null, d.lang, d.fingerprint, d.snapshot, d.issuedBy || '', d.issuedAt || null, d.source || ''],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('code') ? 'code' : 'id');
        throw err;
      }
    },

    async getIssuedDocument(id) {
      return toIssued(await one('SELECT * FROM scx_issued_documents WHERE id = $1', [id]));
    },

    async getIssuedDocumentByCode(code) {
      return toIssued(await one('SELECT * FROM scx_issued_documents WHERE code = $1', [code]));
    },

    async listIssuedDocuments({ subjectUserId, templateKey, unitIds, limit = 50, offset = 0 } = {}) {
      const where = [];
      const params = [];
      if (subjectUserId) where.push(`subject_user_id = $${params.push(subjectUserId)}`);
      if (templateKey) where.push(`template_key = $${params.push(templateKey)}`);
      if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      const lim = params.push(pageNumber(limit));
      const off = params.push(pageNumber(offset));
      return (await rows(`SELECT * FROM scx_issued_documents ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY issued_at DESC, id DESC LIMIT $${lim} OFFSET $${off}`, params)).map(toIssued);
    },

    async revokeIssuedDocument(id, { by, reason, at } = {}) {
      const done = await one(
        `UPDATE scx_issued_documents SET revoked_at = coalesce($2::timestamptz, now()), revoked_by = $3, revoke_reason = $4
         WHERE id = $1 AND revoked_at IS NULL RETURNING *`,
        [id, at || null, by || '', reason || ''],
      );
      return done ? toIssued(done) : toIssued(await one('SELECT * FROM scx_issued_documents WHERE id = $1', [id]));
    },

    async addSignIn(r) {
      const id = crypto.randomUUID();
      const row = await one(
        `INSERT INTO scx_sign_ins (id, user_id, at, ok, reason, method, ip, device)
         VALUES ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6, $7, $8) RETURNING *`,
        [id, r.userId, r.at || null, Boolean(r.ok), r.reason || '', r.method || '', r.ip || '', r.device || ''],
      );
      return toSignIn(row);
    },

    async listSignIns(userId, { from = '', to = '', limit = 500, ok = null } = {}) {
      const max = Math.max(1, Math.min(500, Math.floor(Number(limit) || 500)));
      return (await rows(
        `SELECT * FROM scx_sign_ins WHERE user_id = $1 AND ($2::text = '' OR at >= NULLIF($2::text, '')::timestamptz) AND ($3::text = '' OR at < NULLIF($3::text, '')::timestamptz) AND ($5::boolean IS NULL OR ok = $5::boolean)
         ORDER BY at DESC, id DESC LIMIT $4`,
        [userId, from, to, max, ok === null ? null : Boolean(ok)],
      )).map(toSignIn);
    },

    async signInMonths(userId, offsetMinutes = 0) {
      const mins = Math.trunc(Number(offsetMinutes) || 0);
      return (await rows(
        `SELECT DISTINCT to_char((at AT TIME ZONE 'UTC') + make_interval(mins => $2::int), 'YYYY-MM') AS month
         FROM scx_sign_ins WHERE user_id = $1 ORDER BY month DESC`,
        [userId, mins],
      )).map((r) => r.month);
    },

    async deleteSignInsBefore(iso) {
      return (await rows('DELETE FROM scx_sign_ins WHERE at < $1::timestamptz RETURNING id', [iso])).length;
    },

    async countSignInsBefore({ before }) {
      return (await one('SELECT count(*)::int AS n FROM scx_sign_ins WHERE at < $1::timestamptz', [before])).n;
    },

    async purgeSignInsBefore({ before, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_sign_ins WHERE id IN (SELECT id FROM scx_sign_ins WHERE at < $1::timestamptz ORDER BY at LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [before, pageNumber(limit)])).n;
    },

    async countSignIns({ since }) {
      const r = await one(
        'SELECT count(*)::int AS total, count(*) FILTER (WHERE NOT ok)::int AS failed FROM scx_sign_ins WHERE at >= $1::timestamptz',
        [since],
      );
      return r || { total: 0, failed: 0 };
    },

    async countRequests(userId) {
      const r = await one(
        `SELECT
           count(*) FILTER (WHERE status IN ('submitted','processing'))::int AS pending,
           count(*) FILTER (WHERE status = 'attention')::int AS attention,
           count(*) FILTER (WHERE status = 'approved')::int AS approved,
           count(*)::int AS total
         FROM scx_requests WHERE user_id = $1`,
        [userId],
      );
      return r || { pending: 0, attention: 0, approved: 0, total: 0 };
    },
    async getStudentRecord(userId) {
      return toRecord(await one('SELECT * FROM scx_student_records WHERE user_id = $1', [userId]));
    },

    async listStudentRecords({ userIds, limit = 500, offset = 0 } = {}) {
      const params = [Math.max(0, Math.min(5000, Math.floor(Number(limit) || 0))), pageNumber(offset)];
      const where = Array.isArray(userIds) ? `WHERE user_id = ANY($${params.push(userIds.map(String))}::text[])` : '';
      return (await rows(`SELECT * FROM scx_student_records ${where} ORDER BY user_id LIMIT $1 OFFSET $2`, params)).map(toRecord);
    },

    async saveStudentRecord(rec, { expectedVersion } = {}) {
      const expected = Number(expectedVersion) || 0;
      const saved = expected === 0
        ? await one(`INSERT INTO scx_student_records (user_id, open, sealed, version, updated_at) VALUES ($1, $2::jsonb, $3, 1, clock_timestamp())
                     ON CONFLICT (user_id) DO NOTHING RETURNING *`, [rec.userId, JSON.stringify(rec.open || {}), String(rec.sealed || '')])
        : await one(`UPDATE scx_student_records SET open = $2::jsonb, sealed = $3, version = version + 1, updated_at = greatest(clock_timestamp(), updated_at + interval '1 millisecond')
                     WHERE user_id = $1 AND version = $4 RETURNING *`, [rec.userId, JSON.stringify(rec.open || {}), String(rec.sealed || ''), expected]);
      if (!saved) throw new ConflictError('record');
      return toRecord(saved);
    },

    async createRecordChange(c) {
      try {
        return toRecordChange(await one(
          `INSERT INTO scx_record_changes (id, user_id, kind, field_group, fields, sealed, base_version, base_hash, case_id, status, created_by, created_at, decided_at)
           VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9, $10, $11, coalesce($12::timestamptz, now()), $13::timestamptz) RETURNING *`,
          [c.id, c.userId, c.kind, c.group, c.fields || [], String(c.sealed || ''), Number(c.baseVersion) || 0, String(c.baseHash || ''), c.caseId || null,
            c.status || 'pending', c.createdBy || '', c.createdAt || null, c.decidedAt || null],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('one_pending') ? 'pending' : 'id');
        throw err;
      }
    },

    async createRecordChanges(list, history = []) {
      const given = Array.isArray(list) ? list : [];
      if (given.some((c) => c.kind !== 'import')) throw new ConflictError('kind');
      let saved = [];
      try {
        await inTransaction(async (q) => {
          saved = (await q(`INSERT INTO scx_record_changes (id, user_id, kind, field_group, fields, sealed, base_version, base_hash, case_id, status, created_by, created_at, decided_at)
            SELECT x.id, x.user_id, x.kind, x.field_group, ARRAY(SELECT jsonb_array_elements_text(x.fields)), x.sealed, x.base_version, x.base_hash, x.case_id, x.status, x.created_by,
                   coalesce(x.created_at, now()), x.decided_at
            FROM jsonb_to_recordset($1::jsonb) AS x(id text, user_id text, kind text, field_group text, fields jsonb, sealed text, base_version int, base_hash text, case_id text,
                 status text, created_by text, created_at timestamptz, decided_at timestamptz)
            RETURNING *`, [JSON.stringify(given.map((c) => ({
            id: c.id, user_id: c.userId, kind: c.kind, field_group: c.group, fields: c.fields || [], sealed: String(c.sealed || ''), base_version: Number(c.baseVersion) || 0,
            base_hash: String(c.baseHash || ''), case_id: c.caseId || null, status: c.status || 'pending', created_by: c.createdBy || '', created_at: c.createdAt || null, decided_at: c.decidedAt || null,
          })))]));
          const notes = Array.isArray(history) ? history : [];
          if (notes.length) {
            await q(`INSERT INTO scx_record_history (id, user_id, at, by_id, action, fields, change_id)
              SELECT x.id, x.user_id, coalesce(x.at, now()), x.by_id, x.action, ARRAY(SELECT jsonb_array_elements_text(x.fields)), x.change_id
              FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (id text, user_id text, at timestamptz, by_id text, action text, fields jsonb, change_id text))
              WITH ORDINALITY AS x(id, user_id, at, by_id, action, fields, change_id, n) ORDER BY x.n`, [JSON.stringify(notes.map((h) => ({
              id: h.id || crypto.randomUUID(), user_id: h.userId, at: h.at || null, by_id: h.by || '', action: h.action, fields: h.fields || [], change_id: h.changeId || null,
            })))]);
          }
        });
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
      const order = new Map(given.map((c, i) => [c.id, i]));
      return saved.map(toRecordChange).sort((a, b) => order.get(a.id) - order.get(b.id));
    },

    async getRecordChange(id) {
      return toRecordChange(await one('SELECT * FROM scx_record_changes WHERE id = $1', [id]));
    },

    async listRecordChanges({ userId, status, caseId, kind, limit = 200 } = {}) {
      const where = [];
      const params = [];
      const list = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
      if (userId) where.push(`user_id = $${params.push(userId)}`);
      if (list(status)) where.push(`status = ANY($${params.push(list(status))}::text[])`);
      if (caseId) where.push(`case_id = $${params.push(caseId)}`);
      if (kind) where.push(`kind = $${params.push(kind)}`);
      const lim = params.push(Math.max(0, Math.min(5000, Math.floor(Number(limit) || 0))));
      return (await rows(`SELECT * FROM scx_record_changes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT $${lim}`, params)).map(toRecordChange);
    },

    async updateRecordChange(id, patch, { from } = {}) {
      const columns = { status: 'status', caseId: 'case_id', decidedAt: 'decided_at', sealed: 'sealed' };
      const sets = [];
      const params = [id];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] === undefined) continue;
        sets.push(`${column} = $${params.push(patch[key])}${key === 'decidedAt' ? '::timestamptz' : ''}`);
      }
      const allowed = from === undefined || from === null ? null : (Array.isArray(from) ? from : [from]).map(String);
      const guard = allowed ? ` AND status = ANY($${params.push(allowed)}::text[])` : '';
      if (!sets.length) return toRecordChange(await one(`SELECT * FROM scx_record_changes WHERE id = $1${guard}`, params));
      return toRecordChange(await one(`UPDATE scx_record_changes SET ${sets.join(', ')} WHERE id = $1${guard} RETURNING *`, params));
    },

    async applyRecordChange({ changeId, userId, expectedVersion, open, sealed, userPatch, history, decidedAt }) {
      let saved = null;
      await inTransaction(async (q) => {
        const change = (await q('SELECT status, user_id FROM scx_record_changes WHERE id = $1 FOR UPDATE', [changeId]))[0];
        if (!change || change.status !== 'pending' || change.user_id !== userId) throw new ConflictError('change');
        const expected = Number(expectedVersion) || 0;
        saved = expected === 0
          ? (await q(`INSERT INTO scx_student_records (user_id, open, sealed, version, updated_at) VALUES ($1, $2::jsonb, $3, 1, clock_timestamp())
                      ON CONFLICT (user_id) DO NOTHING RETURNING *`, [userId, JSON.stringify(open || {}), String(sealed || '')]))[0]
          : (await q(`UPDATE scx_student_records SET open = $2::jsonb, sealed = $3, version = version + 1, updated_at = greatest(clock_timestamp(), updated_at + interval '1 millisecond')
                      WHERE user_id = $1 AND version = $4 RETURNING *`, [userId, JSON.stringify(open || {}), String(sealed || ''), expected]))[0];
        if (!saved) throw new ConflictError('record');
        if (userPatch && typeof userPatch.name === 'string' && userPatch.name) {
          const changed = await q('UPDATE scx_users SET name = $2 WHERE id = $1 RETURNING id', [userId, userPatch.name]);
          if (!changed.length) throw new ConflictError('user');
        }
        await q("UPDATE scx_record_changes SET status = 'applied', decided_at = coalesce($2::timestamptz, now()) WHERE id = $1", [changeId, decidedAt || null]);
        if (history) {
          await q('INSERT INTO scx_record_history (id, user_id, at, by_id, action, fields, change_id) VALUES ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6::text[], $7)',
            [history.id, userId, history.at || decidedAt || null, history.by || '', history.action, history.fields || [], history.changeId || changeId]);
        }
      });
      return toRecord(saved);
    },

    async addRecordHistory(h) {
      return toRecordHistory(await one(
        'INSERT INTO scx_record_history (id, user_id, at, by_id, action, fields, change_id) VALUES ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6::text[], $7) RETURNING *',
        [h.id || crypto.randomUUID(), h.userId, h.at || null, h.by || '', h.action, h.fields || [], h.changeId || null],
      ));
    },

    async listRecordHistory(userId, { limit = 200 } = {}) {
      return (await rows('SELECT * FROM scx_record_history WHERE user_id = $1 ORDER BY at DESC, seq DESC LIMIT $2', [userId, Math.max(0, Math.min(1000, Math.floor(Number(limit) || 0)))])).map(toRecordHistory);
    },

    async addRecordView(v) {
      return toRecordView(await one(
        'INSERT INTO scx_record_views (id, record_user_id, viewer_id, at, what) VALUES ($1, $2, $3, coalesce($4::timestamptz, now()), $5) RETURNING *',
        [v.id || crypto.randomUUID(), v.recordUserId, v.viewerId, v.at || null, v.what],
      ));
    },

    async listRecordViews(recordUserId, { limit = 200 } = {}) {
      return (await rows('SELECT * FROM scx_record_views WHERE record_user_id = $1 ORDER BY at DESC, id DESC LIMIT $2', [recordUserId, Math.max(0, Math.min(1000, Math.floor(Number(limit) || 0)))])).map(toRecordView);
    },

    async countRecordViewsBefore({ before }) {
      return (await one('SELECT count(*)::int AS n FROM scx_record_views WHERE at < $1::timestamptz', [before])).n;
    },

    async deleteRecordViewsBefore({ before, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_record_views WHERE id IN (SELECT id FROM scx_record_views WHERE at < $1::timestamptz ORDER BY at LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [before, pageNumber(limit)])).n;
    },

    async addProtectedHold(h) {
      try {
        return toProtectedHold(await one(
          `INSERT INTO scx_protected_holds (id, kind, user_id, source, reason, at, until_at, by_id, by_name, fields)
           VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10) RETURNING *`,
          [h.id, h.kind === 'lift' ? 'lift' : 'hold', h.userId || null, h.source || null, h.reason || '', h.at, h.until, h.by || '', h.byName || '', Array.isArray(h.fields) ? h.fields.map(String) : []],
        ));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
    },

    async listProtectedHolds({ since = '' } = {}) {
      const params = [];
      const where = since ? `WHERE until_at >= $${params.push(since)}::timestamptz` : '';
      return (await rows(`SELECT * FROM scx_protected_holds ${where} ORDER BY at, id`, params)).map(toProtectedHold);
    },

    async getVaultCheck(name) {
      return toVaultCheck(await one('SELECT * FROM scx_vault_checks WHERE name = $1', [name]));
    },

    async addVaultCheck({ name, check, at }) {
      await rows('INSERT INTO scx_vault_checks (name, check_value, at) VALUES ($1, $2, coalesce($3::timestamptz, now())) ON CONFLICT (name) DO NOTHING', [String(name), String(check), at || null]);
      return toVaultCheck(await one('SELECT * FROM scx_vault_checks WHERE name = $1', [name]));
    },

    ...require('./section-use-postgres')({ rows }),
    ...require('./grades-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./registration-postgres')({ rows, one, inTransaction, ConflictError, insertCase }),
    ...require('./exams-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./assistance-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./absences-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./graduation-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./standing-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./competency-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./classlists-postgres')({ rows, one }),
    ...require('./transfer-postgres')({ rows, one, ConflictError }),
    ...require('./thesis-postgres')({ rows, one, ConflictError }),
    ...require('./integrity-postgres')({ rows, one, ConflictError }),
    ...require('./attendance-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./assignments-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./issues-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./evaluation-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./advisors-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./feedback-postgres')({ rows, one, ConflictError }),
    ...require('./bookings-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./fees-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./scholarships-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./activities-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./internships-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./access-log-postgres')({ rows, one }),
    ...require('./announcements-postgres')({ rows, one, ConflictError }),
    ...require('./calendar-postgres')({ rows, one, ConflictError }),
    ...require('./notice-keys-postgres')({ rows, one, ConflictError }),
    ...require('./quality-postgres')({ rows, one, ConflictError }),
    ...require('./health-postgres')({ one, pool, schemaUpgrade }),
    ...require('./metrics-postgres')({ rows, one }),
    ...require('./privacy-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./retention-postgres')({ rows, one, ConflictError }),
    ...require('./data-export-postgres')({ rows, one, ConflictError }),
    ...require('./stats-postgres')({ rows, one, ConflictError }),
    ...require('./integrations-postgres')({ rows, one, ConflictError }),
    ...require('./admission-enrolments-postgres')({ rows, one, inTransaction, ConflictError }),
    ...require('./ops-postgres')({ rows, one, inTransaction }),
    ...require('./attempts-postgres')({ rows, one }),
    ...require('../sealed-places').sealedPlacesPostgres({ rows }),
    ...require('./account-facts-postgres')({ rows }),
    ...require('./view-history-postgres')({ one }),
    ...require('./uploads-postgres')({ pool, poolSize: options.poolSize || 10 }),
  };
  adapter.saveTogether = saveTogether({ ...adapter });
  return adapter;
};
