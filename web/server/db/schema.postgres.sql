-- Scholaryx tables for the postgres adapter.
-- Multi-language text fields are JSONB objects keyed by language, e.g. {"en": "...", "th": "..."}.

CREATE TABLE IF NOT EXISTS scx_users (
  id            TEXT PRIMARY KEY,
  student_id    TEXT NOT NULL,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL,
  faculty       TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher', 'department_head', 'dean', 'registrar', 'finance', 'staff', 'admin')),
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Databases created before the admin role existed:
ALTER TABLE scx_users DROP CONSTRAINT IF EXISTS scx_users_role_check;
ALTER TABLE scx_users ADD CONSTRAINT scx_users_role_check CHECK (role IN ('student', 'teacher', 'department_head', 'dean', 'registrar', 'finance', 'staff', 'admin'));
CREATE UNIQUE INDEX IF NOT EXISTS scx_users_student_id_key ON scx_users (lower(student_id));
CREATE UNIQUE INDEX IF NOT EXISTS scx_users_email_key ON scx_users (lower(email));

CREATE TABLE IF NOT EXISTS scx_categories (
  id   TEXT PRIMARY KEY,
  name JSONB NOT NULL,
  icon TEXT,
  sort INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS scx_items (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('issued', 'form')),
  category_id TEXT REFERENCES scx_categories (id),
  title       JSONB NOT NULL,
  description JSONB,
  icon        TEXT,
  file        TEXT,
  uses        INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS scx_announcements (
  id           TEXT PRIMARY KEY,
  title        JSONB NOT NULL,
  body         JSONB,
  important    BOOLEAN NOT NULL DEFAULT false,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scx_requests (
  id         TEXT PRIMARY KEY,
  reference  TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL REFERENCES scx_users (id),
  item_id    TEXT NOT NULL REFERENCES scx_items (id),
  status     TEXT NOT NULL CHECK (status IN ('submitted', 'processing', 'approved', 'attention')),
  note       TEXT NOT NULL DEFAULT '',
  history    JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_requests_user_idx ON scx_requests (user_id, updated_at DESC);
-- One open request per student per document.
CREATE UNIQUE INDEX IF NOT EXISTS scx_requests_one_active
  ON scx_requests (user_id, item_id) WHERE status IN ('submitted', 'processing');

-- Passkeys: sign in with fingerprint or face. Only the public key is stored.
CREATE TABLE IF NOT EXISTS scx_passkeys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  public_key   JSONB NOT NULL,
  alg          INT NOT NULL,
  sign_count   BIGINT NOT NULL DEFAULT 0,
  transports   JSONB NOT NULL DEFAULT '[]',
  label        TEXT NOT NULL DEFAULT '',
  backed_up    BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_passkeys_user_idx ON scx_passkeys (user_id);

-- Sign-in history of known accounts: when, result, how, from where. Rows older than the retention period are deleted by a job.
CREATE TABLE IF NOT EXISTS scx_sign_ins (
  id      TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ok      BOOLEAN NOT NULL,
  reason  TEXT NOT NULL DEFAULT '',
  method  TEXT NOT NULL DEFAULT '',
  ip      TEXT NOT NULL DEFAULT '',
  device  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS scx_sign_ins_user_idx ON scx_sign_ins (user_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_sign_ins_at_idx ON scx_sign_ins (at);

CREATE TABLE IF NOT EXISTS scx_record_photos (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'pending',
  store_id        TEXT NOT NULL DEFAULT '',
  sha256          TEXT NOT NULL DEFAULT '',
  size            INTEGER NOT NULL DEFAULT 0,
  width           INTEGER NOT NULL DEFAULT 0,
  height          INTEGER NOT NULL DEFAULT 0,
  avatar_store_id TEXT NOT NULL DEFAULT '',
  avatar_sha256   TEXT NOT NULL DEFAULT '',
  avatar_size     INTEGER NOT NULL DEFAULT 0,
  crop            JSONB,
  case_id         TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at      TIMESTAMPTZ,
  decided_by      TEXT NOT NULL DEFAULT ''
);
ALTER TABLE scx_record_photos ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'photo';
CREATE INDEX IF NOT EXISTS scx_record_photos_user_idx ON scx_record_photos (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS scx_record_photos_one_pending ON scx_record_photos (user_id) WHERE status = 'pending';

-- Files attached to requests: forms students send, documents staff issue.
-- Only details are stored here; the file itself is in the upload folder under store_id.
CREATE TABLE IF NOT EXISTS scx_files (
  id         TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES scx_requests (id) ON DELETE CASCADE,
  owner_id   TEXT NOT NULL REFERENCES scx_users (id),
  kind       TEXT NOT NULL CHECK (kind IN ('student', 'issued')),
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INT NOT NULL,
  store_id   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_files_request_idx ON scx_files (request_id);

-- Display name for blank forms staff upload.
ALTER TABLE scx_items ADD COLUMN IF NOT EXISTS file_name TEXT;

-- Fingerprint (SHA-256) of each attached file, checked again before every download.
ALTER TABLE scx_files ADD COLUMN IF NOT EXISTS sha256 TEXT;

-- Profile picture: { storeId, sha256, size, updatedAt } of a WebP in the upload folder, or NULL.
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS avatar JSONB;

-- Accounts: turned off (cannot sign in), staff faculties (NULL = all faculties), new password needed.
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS staff_faculties JSONB;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

-- Teachers asked to sign a request, and their sealed answers (see server/lib/signing.js).
ALTER TABLE scx_requests ADD COLUMN IF NOT EXISTS signers JSONB NOT NULL DEFAULT '[]';
ALTER TABLE scx_requests ADD COLUMN IF NOT EXISTS contact TEXT;
CREATE INDEX IF NOT EXISTS scx_requests_signers_idx ON scx_requests USING gin (signers jsonb_path_ops);

-- Teachers: faculties they teach in, department, courses ({ faculties, department, courses: [{ code, name }] }).
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS teaching JSONB;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'scx_courses' AND column_name = 'term') THEN
    ALTER TABLE scx_enrollments RENAME TO scx_timetable_enrollments;
    ALTER TABLE scx_sections RENAME TO scx_timetable_sections;
    ALTER TABLE scx_courses RENAME TO scx_timetable_courses;
    ALTER INDEX IF EXISTS scx_enrollments_pkey RENAME TO scx_timetable_enrollments_pkey;
    ALTER INDEX IF EXISTS scx_sections_pkey RENAME TO scx_timetable_sections_pkey;
    ALTER INDEX IF EXISTS scx_courses_pkey RENAME TO scx_timetable_courses_pkey;
    ALTER INDEX IF EXISTS scx_sections_term_idx RENAME TO scx_timetable_sections_term_idx;
    ALTER INDEX IF EXISTS scx_enrollments_term_idx RENAME TO scx_timetable_enrollments_term_idx;
  END IF;
END $$;
ALTER TABLE IF EXISTS scx_timetable_terms ADD COLUMN IF NOT EXISTS moved_at TIMESTAMPTZ;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS advisor_id TEXT;

-- Which teachers a document needs: { advisor: bool, course: bool }.
ALTER TABLE scx_items ADD COLUMN IF NOT EXISTS signing JSONB;

-- Two-step sign-in (server/api/twofactor.js): secrets are encrypted with SCX_2FA_KEY.
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS two_factor JSONB;

-- University sign-in (server/api/sso.js): the identity an account is bound to ("<issuer>|<subject>"), and
-- whether the person made the account on the self sign-up page of older versions (such an account is not taken
-- over by a university sign-in).
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS sso_subject TEXT;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS signed_up BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS sso_unlinked BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS scx_users_sso_subject_key ON scx_users (sso_subject) WHERE sso_subject IS NOT NULL;

ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ;

-- A student may cancel a request they no longer need (status "cancelled"); an approver may turn one down with a reason ("rejected").
ALTER TABLE scx_requests DROP CONSTRAINT IF EXISTS scx_requests_status_check;
ALTER TABLE scx_requests ADD CONSTRAINT scx_requests_status_check CHECK (status IN ('submitted', 'processing', 'approved', 'attention', 'cancelled', 'rejected'));
-- Online forms: the questions a form asks (server/lib/form-fields.js); answers live in the request history.
ALTER TABLE scx_items ADD COLUMN IF NOT EXISTS fields JSONB;
-- The university pages (/edu: posts, faculty and unit sites, menus, slides, front page) and their pictures,
-- clips and PDFs. Mirrors web/data/site: the disk copy is rebuilt from here at start-up (server/lib/site-sync.js).
-- JSON content in `data` (readable), files in `bytes`. Paths starting with "@" are settings, not files.
CREATE TABLE IF NOT EXISTS scx_site_files (
  path       TEXT PRIMARY KEY,
  data       JSONB,
  bytes      BYTEA,
  sha256     TEXT NOT NULL,
  size       INT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Messages from the public contact pages: /contact (kind contact), /qa (questions; staff may publish the answer)
-- and /feedback (suggestions, praise, complaints). See server/lib/messages.js. The visitor's address is never
-- stored, only a keyed hash of it (ip_hash) to spot one address sending a flood.
CREATE TABLE IF NOT EXISTS scx_messages (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('contact', 'qa', 'feedback')),
  category    TEXT NOT NULL DEFAULT '',
  name        TEXT NOT NULL DEFAULT '',
  email       TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'answered', 'closed')),
  answer      TEXT NOT NULL DEFAULT '',
  answered_by TEXT NOT NULL DEFAULT '',
  answered_at TIMESTAMPTZ,
  published   BOOLEAN NOT NULL DEFAULT false,
  ip_hash     TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_messages_list_idx ON scx_messages (kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS scx_messages_public_idx ON scx_messages (kind, created_at DESC) WHERE published;

CREATE TABLE IF NOT EXISTS scx_org_units (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('university', 'campus', 'faculty', 'department', 'program')),
  parent_id  TEXT REFERENCES scx_org_units (id),
  code       TEXT NOT NULL,
  name       JSONB NOT NULL,
  subtype    TEXT NOT NULL DEFAULT '',
  site_code  TEXT NOT NULL DEFAULT '',
  active     BOOLEAN NOT NULL DEFAULT true,
  sort       INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_org_units_code_key ON scx_org_units (code);
CREATE UNIQUE INDEX IF NOT EXISTS scx_org_units_one_university ON scx_org_units ((true)) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS scx_org_units_parent_idx ON scx_org_units (parent_id);

CREATE TABLE IF NOT EXISTS scx_roles (
  id                 TEXT PRIMARY KEY,
  name               JSONB NOT NULL,
  permissions        JSONB NOT NULL DEFAULT '[]',
  built_in           BOOLEAN NOT NULL DEFAULT false,
  require_two_factor BOOLEAN NOT NULL DEFAULT false,
  idle_minutes       INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS org_unit_id TEXT REFERENCES scx_org_units (id);
CREATE INDEX IF NOT EXISTS scx_users_org_unit_idx ON scx_users (org_unit_id);

CREATE TABLE IF NOT EXISTS scx_user_roles (
  user_id       TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  role_id       TEXT NOT NULL REFERENCES scx_roles (id),
  scope_unit_id TEXT REFERENCES scx_org_units (id)
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_user_roles_key ON scx_user_roles (user_id, role_id, coalesce(scope_unit_id, ''));
CREATE INDEX IF NOT EXISTS scx_user_roles_role_idx ON scx_user_roles (role_id);
CREATE INDEX IF NOT EXISTS scx_user_roles_scope_idx ON scx_user_roles (scope_unit_id);

CREATE TABLE IF NOT EXISTS scx_workflow_flows (
  type       TEXT PRIMARY KEY,
  steps      JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS scx_cases (
  id              TEXT PRIMARY KEY,
  reference       TEXT NOT NULL DEFAULT '',
  type            TEXT NOT NULL,
  subject_user_id TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  unit_id         TEXT,
  title           JSONB NOT NULL DEFAULT '{}',
  payload         JSONB,
  context         JSONB NOT NULL DEFAULT '{}',
  version         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'cancelled')),
  round           INT NOT NULL DEFAULT 1,
  steps           JSONB NOT NULL DEFAULT '[]',
  history         JSONB NOT NULL DEFAULT '[]',
  participants    JSONB NOT NULL DEFAULT '[]',
  created_at      TIMESTAMPTZ NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS scx_cases_type_status_idx ON scx_cases (type, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS scx_cases_subject_idx ON scx_cases (subject_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS scx_cases_creator_idx ON scx_cases (created_by, updated_at DESC);
CREATE INDEX IF NOT EXISTS scx_cases_reference_idx ON scx_cases (reference);

CREATE TABLE IF NOT EXISTS scx_case_assignees (
  case_id TEXT NOT NULL REFERENCES scx_cases (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  PRIMARY KEY (case_id, user_id, step_id)
);
CREATE INDEX IF NOT EXISTS scx_case_assignees_user_idx ON scx_case_assignees (user_id);

CREATE TABLE IF NOT EXISTS scx_delegations (
  id           TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  to_user_id   TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  starts_at    TIMESTAMPTZ NOT NULL,
  ends_at      TIMESTAMPTZ NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_delegations_to_idx ON scx_delegations (to_user_id, ends_at);
CREATE INDEX IF NOT EXISTS scx_delegations_from_idx ON scx_delegations (from_user_id, ends_at);
CREATE INDEX IF NOT EXISTS scx_delegations_end_idx ON scx_delegations (ends_at);

ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS lang TEXT;

CREATE TABLE IF NOT EXISTS scx_terms (
  id          TEXT PRIMARY KEY,
  year        INT NOT NULL,
  code        TEXT NOT NULL,
  name        JSONB NOT NULL DEFAULT '{}',
  kind        TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'summer')),
  starts_on   TEXT,
  ends_on     TEXT,
  status      TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'registration', 'teaching', 'grading', 'closed')),
  imported_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scx_calendar_events (
  id         TEXT PRIMARY KEY,
  term_id    TEXT NOT NULL REFERENCES scx_terms (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  name       JSONB NOT NULL DEFAULT '{}',
  starts_on  TEXT NOT NULL,
  ends_on    TEXT NOT NULL,
  unit_id    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_calendar_events_term_idx ON scx_calendar_events (term_id, kind);

CREATE TABLE IF NOT EXISTS scx_courses (
  code           TEXT PRIMARY KEY,
  name           JSONB NOT NULL DEFAULT '{}',
  credits        NUMERIC(5, 1) NOT NULL DEFAULT 0,
  credit_pattern TEXT NOT NULL DEFAULT '',
  unit_id        TEXT,
  prerequisites  JSONB NOT NULL DEFAULT '[]',
  description    JSONB NOT NULL DEFAULT '{}',
  active         BOOLEAN NOT NULL DEFAULT true,
  faculty        TEXT NOT NULL DEFAULT '',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_courses_unit_idx ON scx_courses (unit_id);

CREATE TABLE IF NOT EXISTS scx_curricula (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL,
  unit_id       TEXT,
  name          JSONB NOT NULL DEFAULT '{}',
  degree        JSONB NOT NULL DEFAULT '{}',
  year          INT NOT NULL,
  total_credits NUMERIC(6, 1) NOT NULL DEFAULT 0,
  categories    JSONB NOT NULL DEFAULT '[]',
  courses       JSONB NOT NULL DEFAULT '[]',
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_curricula_code_key ON scx_curricula (code);

CREATE TABLE IF NOT EXISTS scx_sections (
  id          TEXT PRIMARY KEY,
  term_id     TEXT NOT NULL REFERENCES scx_terms (id),
  course_code TEXT NOT NULL REFERENCES scx_courses (code),
  section     TEXT NOT NULL,
  teacher_ids JSONB NOT NULL DEFAULT '[]',
  seats       INT,
  schedule    JSONB NOT NULL DEFAULT '[]',
  unit_id     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_sections_term_course_idx ON scx_sections (term_id, course_code, section);
CREATE INDEX IF NOT EXISTS scx_sections_teachers_idx ON scx_sections USING gin (teacher_ids jsonb_path_ops);

CREATE TABLE IF NOT EXISTS scx_enrollments (
  section_id TEXT NOT NULL REFERENCES scx_sections (id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  term_id    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'enrolled' CHECK (status IN ('enrolled', 'waitlisted', 'withdrawn', 'audit')),
  source     TEXT NOT NULL DEFAULT 'staff',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (section_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_enrollments_user_term_idx ON scx_enrollments (user_id, term_id);
CREATE INDEX IF NOT EXISTS scx_enrollments_term_id_idx ON scx_enrollments (term_id);
CREATE TABLE IF NOT EXISTS scx_doc_templates (
  key        TEXT PRIMARY KEY,
  data       JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS scx_issued_documents (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL,
  template_key    TEXT NOT NULL,
  title           JSONB NOT NULL DEFAULT '{}',
  subject_user_id TEXT NOT NULL,
  unit_id         TEXT,
  lang            TEXT NOT NULL,
  fingerprint     TEXT NOT NULL,
  snapshot        TEXT NOT NULL,
  issued_by       TEXT NOT NULL DEFAULT '',
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  source          TEXT NOT NULL DEFAULT '',
  revoked_at      TIMESTAMPTZ,
  revoked_by      TEXT,
  revoke_reason   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_issued_documents_code_key ON scx_issued_documents (code);
CREATE INDEX IF NOT EXISTS scx_issued_documents_subject_idx ON scx_issued_documents (subject_user_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS scx_issued_documents_unit_idx ON scx_issued_documents (unit_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS scx_issued_documents_template_idx ON scx_issued_documents (template_key, issued_at DESC);

-- Account directory sync (server/lib/dirsync): the directory person an account was made from or linked to
-- ("<provider>:<tenant>|<id>"). Only accounts with it are ever turned off by the sync.
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS directory_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS scx_users_directory_id_key ON scx_users (directory_id) WHERE directory_id IS NOT NULL;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS withheld JSONB;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS confirmed JSONB;
ALTER TABLE scx_roles ADD COLUMN IF NOT EXISTS right_ids JSONB;
ALTER TABLE scx_roles ADD COLUMN IF NOT EXISTS grandfathered JSONB;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS advisor_records TEXT;
ALTER TABLE scx_users ADD COLUMN IF NOT EXISTS faculty_en TEXT NOT NULL DEFAULT '';

-- Student records (server/lib/records): the education group in open, every other group sealed with SCX_RECORDS_KEY.
-- Changes wait for approval with their values sealed; history and views keep field names, never values.
CREATE TABLE IF NOT EXISTS scx_student_records (
  user_id    TEXT PRIMARY KEY REFERENCES scx_users (id) ON DELETE CASCADE,
  open       JSONB NOT NULL DEFAULT '{}',
  sealed     TEXT NOT NULL DEFAULT '',
  version    INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scx_record_changes (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES scx_users (id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('change', 'registry', 'import')),
  field_group  TEXT NOT NULL,
  fields       TEXT[] NOT NULL DEFAULT '{}',
  sealed       TEXT NOT NULL DEFAULT '',
  base_version INT NOT NULL DEFAULT 0,
  base_hash    TEXT NOT NULL DEFAULT '',
  case_id      TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'returned', 'withdrawn', 'stale')),
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_record_changes_user_idx ON scx_record_changes (user_id, status);
CREATE INDEX IF NOT EXISTS scx_record_changes_case_idx ON scx_record_changes (case_id);
CREATE UNIQUE INDEX IF NOT EXISTS scx_record_changes_one_pending ON scx_record_changes (user_id, kind, field_group)
  WHERE status = 'pending' AND kind IN ('change', 'registry');

CREATE TABLE IF NOT EXISTS scx_record_history (
  id        TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_id     TEXT NOT NULL DEFAULT '',
  action    TEXT NOT NULL,
  fields    TEXT[] NOT NULL DEFAULT '{}',
  change_id TEXT
);
CREATE INDEX IF NOT EXISTS scx_record_history_user_idx ON scx_record_history (user_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_record_views (
  id             TEXT PRIMARY KEY,
  record_user_id TEXT NOT NULL,
  viewer_id      TEXT NOT NULL,
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  what           TEXT NOT NULL CHECK (what IN ('record', 'photo', 'evidence'))
);
CREATE INDEX IF NOT EXISTS scx_record_views_record_idx ON scx_record_views (record_user_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_protected_holds (
  id       TEXT PRIMARY KEY,
  kind     TEXT NOT NULL DEFAULT 'hold' CHECK (kind IN ('hold', 'lift')),
  user_id  TEXT,
  source   TEXT,
  reason   TEXT NOT NULL DEFAULT '',
  at       TIMESTAMPTZ NOT NULL,
  until_at TIMESTAMPTZ NOT NULL,
  by_id    TEXT NOT NULL DEFAULT '',
  by_name  TEXT NOT NULL DEFAULT '',
  fields   TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS scx_protected_holds_until_idx ON scx_protected_holds (until_at);

CREATE TABLE IF NOT EXISTS scx_vault_checks (
  name        TEXT PRIMARY KEY,
  check_value TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scx_grade_sheets (
  section_id  TEXT PRIMARY KEY,
  term_id     TEXT NOT NULL,
  course_code TEXT NOT NULL,
  unit_id     TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'approved', 'published')),
  version     INT NOT NULL DEFAULT 1,
  case_id     TEXT,
  release_on  TEXT,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_grade_sheets_term_idx ON scx_grade_sheets (term_id, status);
CREATE INDEX IF NOT EXISTS scx_grade_sheets_unit_idx ON scx_grade_sheets (unit_id);

CREATE TABLE IF NOT EXISTS scx_grade_entries (
  section_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  version    INT NOT NULL DEFAULT 1,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (section_id, user_id)
);

CREATE TABLE IF NOT EXISTS scx_grades (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  term_id      TEXT NOT NULL,
  section_id   TEXT,
  course_code  TEXT NOT NULL,
  unit_id      TEXT,
  letter       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'current' CHECK (status IN ('current', 'void')),
  version      INT NOT NULL DEFAULT 1,
  published_at TIMESTAMPTZ,
  data         JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS scx_grades_user_term_idx ON scx_grades (user_id, term_id);
CREATE INDEX IF NOT EXISTS scx_grades_section_idx ON scx_grades (section_id);
CREATE INDEX IF NOT EXISTS scx_grades_term_course_idx ON scx_grades (term_id, course_code);
CREATE INDEX IF NOT EXISTS scx_grades_letter_idx ON scx_grades (letter, status);
CREATE UNIQUE INDEX IF NOT EXISTS scx_grades_one_current ON scx_grades (user_id, term_id, course_code) WHERE status = 'current';

CREATE TABLE IF NOT EXISTS scx_grade_changes (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('change', 'appeal', 'import')),
  section_id TEXT,
  created_by TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'withdrawn', 'stale')),
  case_id    TEXT,
  user_ids   TEXT[] NOT NULL DEFAULT '{}',
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_grade_changes_section_idx ON scx_grade_changes (section_id, status);
CREATE INDEX IF NOT EXISTS scx_grade_changes_case_idx ON scx_grade_changes (case_id);
CREATE INDEX IF NOT EXISTS scx_grade_changes_users_idx ON scx_grade_changes USING GIN (user_ids);
ALTER TABLE scx_grade_changes ADD COLUMN IF NOT EXISTS unit_id TEXT;
CREATE INDEX IF NOT EXISTS scx_grade_changes_unit_idx ON scx_grade_changes (unit_id);

CREATE TABLE IF NOT EXISTS scx_grade_audit (
  id         TEXT PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_id      TEXT NOT NULL DEFAULT 'system',
  section_id TEXT,
  user_id    TEXT,
  what       TEXT NOT NULL CHECK (what IN ('score', 'letter', 'sheet', 'grade', 'component')),
  from_value TEXT,
  to_value   TEXT,
  reason     TEXT NOT NULL DEFAULT '',
  case_id    TEXT
);
CREATE INDEX IF NOT EXISTS scx_grade_audit_section_idx ON scx_grade_audit (section_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_grade_audit_user_idx ON scx_grade_audit (user_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_grade_views (
  id         TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  viewer_id  TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  what       TEXT NOT NULL CHECK (what IN ('grades', 'transcript'))
);
CREATE INDEX IF NOT EXISTS scx_grade_views_student_idx ON scx_grade_views (student_id, at DESC);

-- Step 7 T1: course registration (server/lib/registration)
CREATE TABLE IF NOT EXISTS scx_registration_requests (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  term_id    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'applied', 'partly_applied', 'rejected', 'returned', 'withdrawn', 'stale')),
  case_id    TEXT,
  digest     TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL CHECK (source IN ('student', 'staff', 'import', 'waitlist')),
  created_by TEXT NOT NULL DEFAULT '',
  unit_id    TEXT,
  expires_at TIMESTAMPTZ,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  version    INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_registration_requests_user_term_idx ON scx_registration_requests (user_id, term_id);
CREATE INDEX IF NOT EXISTS scx_registration_requests_case_idx ON scx_registration_requests (case_id);
CREATE INDEX IF NOT EXISTS scx_registration_requests_term_status_idx ON scx_registration_requests (term_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS scx_registration_requests_draft_key ON scx_registration_requests (user_id, term_id) WHERE status = 'draft';

CREATE TABLE IF NOT EXISTS scx_seat_holds (
  section_id TEXT NOT NULL REFERENCES scx_sections (id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL,
  request_id TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (section_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_seat_holds_request_idx ON scx_seat_holds (request_id);

CREATE TABLE IF NOT EXISTS scx_enrollment_history (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  term_id     TEXT NOT NULL,
  section_id  TEXT NOT NULL,
  course_code TEXT NOT NULL DEFAULT '',
  credits     NUMERIC NOT NULL DEFAULT 0,
  action      TEXT NOT NULL CHECK (action IN ('add', 'drop', 'withdraw', 'audit', 'waitlist', 'waitlist_left', 'promoted', 'staff_set', 'staff_removed', 'import')),
  from_status TEXT,
  to_status   TEXT,
  batch_id    TEXT,
  source      TEXT NOT NULL DEFAULT '',
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_id       TEXT NOT NULL DEFAULT 'system'
);
CREATE INDEX IF NOT EXISTS scx_enrollment_history_user_idx ON scx_enrollment_history (user_id, term_id, at);
CREATE INDEX IF NOT EXISTS scx_enrollment_history_section_idx ON scx_enrollment_history (section_id, at);

CREATE TABLE IF NOT EXISTS scx_section_links (
  section_id TEXT PRIMARY KEY,
  class_code TEXT NOT NULL CHECK (class_code ~ '^[A-Za-z0-9-]{4,20}$'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);
-- step 7 T2: exam timetable, special assistance, leave and make-up exams
CREATE TABLE IF NOT EXISTS scx_exam_slots (
  id           TEXT PRIMARY KEY,
  term_id      TEXT NOT NULL,
  section_id   TEXT NOT NULL,
  unit_id      TEXT,
  kind         TEXT NOT NULL CHECK (kind IN ('midterm', 'final', 'makeup')),
  date         TEXT,
  start_min    INT NOT NULL DEFAULT 0,
  end_min      INT NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  batch_id     TEXT,
  for_user_ids JSONB NOT NULL DEFAULT '[]',
  data         JSONB NOT NULL DEFAULT '{}',
  version      INT NOT NULL DEFAULT 1,
  published_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_exam_slots_section_kind_idx ON scx_exam_slots (section_id, kind) WHERE kind <> 'makeup' AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS scx_exam_slots_term_date_idx ON scx_exam_slots (term_id, date);
CREATE INDEX IF NOT EXISTS scx_exam_slots_section_idx ON scx_exam_slots (section_id);
CREATE INDEX IF NOT EXISTS scx_exam_slots_batch_idx ON scx_exam_slots (batch_id);
CREATE INDEX IF NOT EXISTS scx_exam_slots_for_users_idx ON scx_exam_slots USING GIN (for_user_ids);

CREATE TABLE IF NOT EXISTS scx_exam_seats (
  slot_id       TEXT NOT NULL REFERENCES scx_exam_slots (id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,
  room          TEXT,
  seat          INT,
  extra_minutes INT NOT NULL DEFAULT 0,
  separate_room BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (slot_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_exam_seats_user_idx ON scx_exam_seats (user_id);

CREATE TABLE IF NOT EXISTS scx_exam_batches (
  id         TEXT PRIMARY KEY,
  term_id    TEXT NOT NULL,
  unit_id    TEXT,
  slot_ids   JSONB NOT NULL DEFAULT '[]',
  digest     TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'returned', 'rejected', 'withdrawn', 'stale')),
  case_id    TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_exam_batches_term_idx ON scx_exam_batches (term_id, status);
CREATE INDEX IF NOT EXISTS scx_exam_batches_case_idx ON scx_exam_batches (case_id);

CREATE TABLE IF NOT EXISTS scx_assist_requests (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  term_id    TEXT,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'withdrawn', 'ended')),
  case_id    TEXT,
  valid_from TEXT NOT NULL,
  valid_to   TEXT NOT NULL,
  data       JSONB NOT NULL DEFAULT '{}',
  version    INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_assist_requests_user_idx ON scx_assist_requests (user_id, status);
CREATE INDEX IF NOT EXISTS scx_assist_requests_case_idx ON scx_assist_requests (case_id);
CREATE INDEX IF NOT EXISTS scx_assist_requests_status_idx ON scx_assist_requests (status, valid_to);

CREATE TABLE IF NOT EXISTS scx_assist_views (
  id         TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  viewer_id  TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  what       TEXT NOT NULL CHECK (what IN ('request', 'evidence'))
);
CREATE INDEX IF NOT EXISTS scx_assist_views_student_idx ON scx_assist_views (student_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_absence_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('class', 'missed_exam', 'term_leave')),
  term_id     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'partly_approved', 'rejected', 'returned', 'withdrawn')),
  section_ids JSONB NOT NULL DEFAULT '[]',
  case_ids    JSONB NOT NULL DEFAULT '[]',
  data        JSONB NOT NULL DEFAULT '{}',
  version     INT NOT NULL DEFAULT 1,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_absence_requests_user_term_idx ON scx_absence_requests (user_id, term_id);
CREATE INDEX IF NOT EXISTS scx_absence_requests_status_kind_idx ON scx_absence_requests (status, kind);
CREATE INDEX IF NOT EXISTS scx_absence_requests_sections_idx ON scx_absence_requests USING GIN (section_ids);
CREATE INDEX IF NOT EXISTS scx_absence_requests_cases_idx ON scx_absence_requests USING GIN (case_ids jsonb_path_ops);
CREATE TABLE IF NOT EXISTS scx_curriculum_rules (
  curriculum_id TEXT PRIMARY KEY,
  data          JSONB NOT NULL DEFAULT '{}'::jsonb,
  version       INTEGER NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS scx_graduation_applications (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  curriculum_id TEXT NOT NULL,
  term_id       TEXT NOT NULL,
  unit_id       TEXT,
  digest        TEXT NOT NULL DEFAULT '',
  honours       TEXT,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'returned', 'rejected', 'withdrawn')),
  case_id       TEXT,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_graduation_applications_user_idx ON scx_graduation_applications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS scx_graduation_applications_status_idx ON scx_graduation_applications (status, term_id, unit_id);
CREATE INDEX IF NOT EXISTS scx_graduation_applications_case_idx ON scx_graduation_applications (case_id);
CREATE UNIQUE INDEX IF NOT EXISTS scx_graduation_applications_open_idx ON scx_graduation_applications (user_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS scx_academic_standing (
  user_id      TEXT NOT NULL,
  term_id      TEXT NOT NULL,
  unit_id      TEXT,
  status       TEXT NOT NULL CHECK (status IN ('normal', 'probation', 'low_probation', 'retire', 'not_assessed')),
  gpax         NUMERIC(6,3),
  ca           NUMERIC(8,1),
  reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  batch_id     TEXT,
  published    BOOLEAN NOT NULL DEFAULT false,
  version      INTEGER NOT NULL DEFAULT 1,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, term_id)
);
CREATE INDEX IF NOT EXISTS scx_academic_standing_term_idx ON scx_academic_standing (term_id, status);
CREATE INDEX IF NOT EXISTS scx_academic_standing_batch_idx ON scx_academic_standing (batch_id);
CREATE INDEX IF NOT EXISTS scx_academic_standing_unit_idx ON scx_academic_standing (term_id, unit_id);

CREATE TABLE IF NOT EXISTS scx_standing_batches (
  id         TEXT PRIMARY KEY,
  term_id    TEXT NOT NULL,
  unit_id    TEXT,
  counts     JSONB NOT NULL DEFAULT '{}'::jsonb,
  digest     TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'published', 'returned', 'stale')),
  case_id    TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_standing_batches_term_idx ON scx_standing_batches (term_id, unit_id, status);
CREATE INDEX IF NOT EXISTS scx_standing_batches_case_idx ON scx_standing_batches (case_id);

CREATE TABLE IF NOT EXISTS scx_competency_types (
  key        TEXT PRIMARY KEY,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS scx_competency_batches (
  id         TEXT PRIMARY KEY,
  type_key   TEXT NOT NULL,
  unit_id    TEXT,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  status     TEXT NOT NULL CHECK (status IN ('open', 'pending', 'approved', 'returned', 'rejected', 'withdrawn')),
  case_id    TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version    INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS scx_competency_batches_unit_idx ON scx_competency_batches (unit_id, status);
CREATE INDEX IF NOT EXISTS scx_competency_batches_case_idx ON scx_competency_batches (case_id);

CREATE TABLE IF NOT EXISTS scx_competency_results (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  type_key    TEXT NOT NULL,
  taken_on    DATE NOT NULL,
  batch_id    TEXT,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'current', 'void')),
  passed      BOOLEAN,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_competency_results_user_idx ON scx_competency_results (user_id, type_key, taken_on);
CREATE INDEX IF NOT EXISTS scx_competency_results_batch_idx ON scx_competency_results (batch_id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scx_grade_views_what_check' AND pg_get_constraintdef(oid) LIKE '%scholarship%') THEN
    ALTER TABLE scx_grade_views DROP CONSTRAINT IF EXISTS scx_grade_views_what_check;
    ALTER TABLE scx_grade_views ADD CONSTRAINT scx_grade_views_what_check CHECK (what IN ('grades', 'transcript', 'graduation', 'standing', 'transfer')) NOT VALID;
  END IF;
END $$;
-- Step 7 T4: class lists, credit transfer, thesis and projects, academic integrity.
CREATE INDEX IF NOT EXISTS scx_users_unit_student_idx ON scx_users (org_unit_id, student_id);
CREATE INDEX IF NOT EXISTS scx_student_records_curriculum_idx ON scx_student_records ((open->>'curriculumId'));
CREATE INDEX IF NOT EXISTS scx_student_records_admission_year_idx ON scx_student_records ((open->>'admission.year'));
CREATE INDEX IF NOT EXISTS scx_student_records_program_type_idx ON scx_student_records ((open->>'programType'));
CREATE INDEX IF NOT EXISTS scx_student_records_level_idx ON scx_student_records ((open->>'level'));
ALTER TABLE scx_record_views DROP CONSTRAINT IF EXISTS scx_record_views_what_check;
ALTER TABLE scx_record_views ADD CONSTRAINT scx_record_views_what_check CHECK (what IN ('record', 'photo', 'evidence', 'class_list'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scx_grade_views_what_check' AND pg_get_constraintdef(oid) LIKE '%scholarship%') THEN
    ALTER TABLE scx_grade_views DROP CONSTRAINT IF EXISTS scx_grade_views_what_check;
    ALTER TABLE scx_grade_views ADD CONSTRAINT scx_grade_views_what_check CHECK (what IN ('grades', 'transcript', 'graduation', 'standing', 'transfer')) NOT VALID;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS scx_class_list_views (
  id        TEXT PRIMARY KEY,
  viewer_id TEXT NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  filter    JSONB NOT NULL DEFAULT '{}',
  count     INT NOT NULL DEFAULT 0,
  what      TEXT NOT NULL CHECK (what IN ('view', 'export_xlsx', 'export_docx'))
);
CREATE INDEX IF NOT EXISTS scx_class_list_views_viewer_idx ON scx_class_list_views (viewer_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_transfer_requests (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'applied', 'returned', 'rejected', 'withdrawn')),
  case_id    TEXT,
  version    INT NOT NULL DEFAULT 1,
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_transfer_requests_user_idx ON scx_transfer_requests (user_id, status);
CREATE INDEX IF NOT EXISTS scx_transfer_requests_case_idx ON scx_transfer_requests (case_id);
CREATE UNIQUE INDEX IF NOT EXISTS scx_transfer_requests_one_draft ON scx_transfer_requests (user_id) WHERE status = 'draft';

CREATE TABLE IF NOT EXISTS scx_transfer_credits (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  curriculum_id TEXT,
  course_code   TEXT NOT NULL,
  credits       NUMERIC NOT NULL DEFAULT 0,
  request_id    TEXT,
  status        TEXT NOT NULL CHECK (status IN ('current', 'void')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at     TIMESTAMPTZ,
  voided_by     TEXT
);
CREATE INDEX IF NOT EXISTS scx_transfer_credits_user_idx ON scx_transfer_credits (user_id, status);
CREATE INDEX IF NOT EXISTS scx_transfer_credits_request_idx ON scx_transfer_credits (request_id);

CREATE TABLE IF NOT EXISTS scx_theses (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT,
  status     TEXT NOT NULL CHECK (status IN ('proposed', 'topic_approved', 'proposal_passed', 'defended', 'submitted', 'completed', 'withdrawn')),
  people     TEXT[] NOT NULL DEFAULT '{}',
  case_ids   TEXT[] NOT NULL DEFAULT '{}',
  version    INT NOT NULL DEFAULT 1,
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_theses_user_idx ON scx_theses (user_id);
CREATE INDEX IF NOT EXISTS scx_theses_unit_idx ON scx_theses (unit_id, status);
CREATE INDEX IF NOT EXISTS scx_theses_people_idx ON scx_theses USING GIN (people);
CREATE INDEX IF NOT EXISTS scx_theses_cases_idx ON scx_theses USING GIN (case_ids);

CREATE TABLE IF NOT EXISTS scx_thesis_events (
  id         TEXT PRIMARY KEY,
  thesis_id  TEXT NOT NULL,
  date       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('scheduled', 'held', 'cancelled')),
  case_id    TEXT,
  version    INT NOT NULL DEFAULT 1,
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_thesis_events_thesis_idx ON scx_thesis_events (thesis_id);
CREATE INDEX IF NOT EXISTS scx_thesis_events_date_idx ON scx_thesis_events (date);

CREATE TABLE IF NOT EXISTS scx_thesis_submissions (
  id         TEXT PRIMARY KEY,
  thesis_id  TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'returned')),
  case_id    TEXT,
  round      INT NOT NULL DEFAULT 1,
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_thesis_submissions_thesis_idx ON scx_thesis_submissions (thesis_id);
CREATE UNIQUE INDEX IF NOT EXISTS scx_thesis_submissions_one_pending ON scx_thesis_submissions (thesis_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS scx_integrity_cases (
  id            TEXT PRIMARY KEY,
  student_id    TEXT NOT NULL,
  reported_by   TEXT NOT NULL,
  reported_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  status        TEXT NOT NULL CHECK (status IN ('reported', 'investigating', 'awaiting_statement', 'decided', 'dismissed', 'withdrawn')),
  case_id       TEXT,
  statement_due TEXT,
  version       INT NOT NULL DEFAULT 1,
  data          JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_integrity_cases_student_idx ON scx_integrity_cases (student_id);
CREATE INDEX IF NOT EXISTS scx_integrity_cases_status_idx ON scx_integrity_cases (status);
CREATE INDEX IF NOT EXISTS scx_integrity_cases_reporter_idx ON scx_integrity_cases (reported_by);
CREATE INDEX IF NOT EXISTS scx_integrity_cases_case_idx ON scx_integrity_cases (case_id);

CREATE TABLE IF NOT EXISTS scx_integrity_views (
  id           TEXT PRIMARY KEY,
  integrity_id TEXT NOT NULL,
  student_id   TEXT NOT NULL,
  viewer_id    TEXT NOT NULL,
  at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  what         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scx_integrity_views_case_idx ON scx_integrity_views (integrity_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_integrity_views_student_idx ON scx_integrity_views (student_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_attendance_sessions (
  id         TEXT PRIMARY KEY,
  section_id TEXT NOT NULL,
  term_id    TEXT NOT NULL,
  unit_id    TEXT,
  on_date    TEXT NOT NULL,
  mode       TEXT NOT NULL CHECK (mode IN ('qr', 'manual')),
  starts_at  TIMESTAMPTZ NOT NULL,
  late_after TIMESTAMPTZ NOT NULL,
  ends_at    TIMESTAMPTZ NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('open', 'closed', 'cancelled')),
  secret     TEXT NOT NULL,
  opened_by  TEXT NOT NULL,
  closed_at  TIMESTAMPTZ,
  closed_by  TEXT,
  counts     JSONB NOT NULL DEFAULT '{}',
  version    INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_attendance_sessions_one_open ON scx_attendance_sessions (section_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS scx_attendance_sessions_section_idx ON scx_attendance_sessions (section_id, on_date);
CREATE INDEX IF NOT EXISTS scx_attendance_sessions_status_idx ON scx_attendance_sessions (status, ends_at);

CREATE TABLE IF NOT EXISTS scx_attendance_marks (
  session_id  TEXT NOT NULL,
  section_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('present', 'late', 'absent', 'excused')),
  source      TEXT NOT NULL CHECK (source IN ('qr', 'teacher', 'system', 'leave')),
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  device_hash TEXT,
  version     INT NOT NULL DEFAULT 1,
  PRIMARY KEY (session_id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_attendance_marks_device ON scx_attendance_marks (session_id, device_hash) WHERE device_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_attendance_marks_section_user_idx ON scx_attendance_marks (section_id, user_id);
CREATE INDEX IF NOT EXISTS scx_attendance_marks_user_idx ON scx_attendance_marks (user_id);

CREATE TABLE IF NOT EXISTS scx_attendance_changes (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  section_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  by_id       TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_attendance_changes_section_idx ON scx_attendance_changes (section_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_attendance_changes_user_idx ON scx_attendance_changes (user_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_attendance_changes_session_idx ON scx_attendance_changes (session_id);

CREATE TABLE IF NOT EXISTS scx_attendance_plans (
  section_id       TEXT PRIMARY KEY,
  planned_sessions INT NOT NULL CHECK (planned_sessions BETWEEN 1 AND 200),
  updated_by       TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scx_attendance_warnings (
  section_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  level      TEXT NOT NULL CHECK (level IN ('warn', 'limit')),
  term_id    TEXT NOT NULL,
  unit_id    TEXT,
  absences   INT NOT NULL DEFAULT 0,
  planned    INT NOT NULL DEFAULT 0,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (section_id, user_id, level)
);
CREATE INDEX IF NOT EXISTS scx_attendance_warnings_user_idx ON scx_attendance_warnings (user_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_attendance_warnings_term_unit_idx ON scx_attendance_warnings (term_id, unit_id, level);

CREATE TABLE IF NOT EXISTS scx_assignments (
  id                   TEXT PRIMARY KEY,
  section_id           TEXT NOT NULL,
  term_id              TEXT NOT NULL,
  unit_id              TEXT,
  title                TEXT NOT NULL,
  instructions         TEXT NOT NULL DEFAULT '',
  attachment_ids       JSONB NOT NULL DEFAULT '[]',
  opens_at             TIMESTAMPTZ,
  due_at               TIMESTAMPTZ NOT NULL,
  late_until           TIMESTAMPTZ,
  late_penalty_percent INT NOT NULL DEFAULT 0 CHECK (late_penalty_percent BETWEEN 0 AND 100),
  max_score            NUMERIC(7, 2) NOT NULL DEFAULT 0 CHECK (max_score BETWEEN 0 AND 1000),
  max_files            INT NOT NULL DEFAULT 0 CHECK (max_files BETWEEN 0 AND 5),
  allow_text           BOOLEAN NOT NULL DEFAULT FALSE,
  grade_component_id   TEXT,
  scores_released      BOOLEAN NOT NULL DEFAULT FALSE,
  released_at          TIMESTAMPTZ,
  status               TEXT NOT NULL CHECK (status IN ('draft', 'published', 'closed')),
  editors              JSONB NOT NULL DEFAULT '[]',
  created_by           TEXT,
  published_at         TIMESTAMPTZ,
  version              INT NOT NULL DEFAULT 1,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_assignments_section_idx ON scx_assignments (section_id, status);
CREATE INDEX IF NOT EXISTS scx_assignments_term_due_idx ON scx_assignments (term_id, due_at);

CREATE TABLE IF NOT EXISTS scx_submissions (
  assignment_id  TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  section_id     TEXT,
  attempt        INT NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 20),
  file_ids       JSONB NOT NULL DEFAULT '[]',
  body           TEXT NOT NULL DEFAULT '',
  submitted_at   TIMESTAMPTZ,
  late           BOOLEAN NOT NULL DEFAULT FALSE,
  status         TEXT NOT NULL CHECK (status IN ('none', 'submitted', 'returned', 'scored')),
  resubmit_until TIMESTAMPTZ,
  score          NUMERIC(7, 2),
  feedback       TEXT NOT NULL DEFAULT '',
  note           TEXT NOT NULL DEFAULT '',
  scored_by      TEXT,
  scored_at      TIMESTAMPTZ,
  version        INT NOT NULL DEFAULT 1,
  PRIMARY KEY (assignment_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_submissions_user_idx ON scx_submissions (user_id);
CREATE INDEX IF NOT EXISTS scx_submissions_status_idx ON scx_submissions (assignment_id, status);

CREATE TABLE IF NOT EXISTS scx_submission_events (
  id            TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  user_id       TEXT NOT NULL DEFAULT '',
  what          TEXT NOT NULL CHECK (what IN ('submitted', 'resubmitted', 'returned', 'scored', 'score_changed', 'sent_to_grades')),
  late          BOOLEAN NOT NULL DEFAULT FALSE,
  from_value    TEXT,
  to_value      TEXT,
  by_id         TEXT NOT NULL DEFAULT '',
  at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_submission_events_assignment_idx ON scx_submission_events (assignment_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_submission_events_user_idx ON scx_submission_events (user_id, at DESC);

CREATE TABLE IF NOT EXISTS scx_evaluation_forms (
  key        TEXT PRIMARY KEY,
  name       JSONB NOT NULL DEFAULT '{}',
  questions  JSONB NOT NULL DEFAULT '[]',
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  version    INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS scx_evaluation_rounds (
  id                 TEXT PRIMARY KEY,
  term_id            TEXT NOT NULL,
  unit_id            TEXT NOT NULL,
  unit_ids           JSONB NOT NULL DEFAULT '[]',
  form               JSONB NOT NULL DEFAULT '{}',
  opens_on           TEXT NOT NULL,
  closes_on          TEXT NOT NULL,
  opens_at           TIMESTAMPTZ NOT NULL,
  closes_at          TIMESTAMPTZ NOT NULL,
  min_responses      INT NOT NULL DEFAULT 5,
  exempt_section_ids JSONB NOT NULL DEFAULT '[]',
  section_ids        JSONB NOT NULL DEFAULT '[]',
  section_count      INT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'returned', 'rejected', 'withdrawn', 'published', 'closed', 'cancelled')),
  case_id            TEXT,
  digest             TEXT NOT NULL DEFAULT '',
  note               TEXT NOT NULL DEFAULT '',
  editors            JSONB NOT NULL DEFAULT '[]',
  created_by         TEXT NOT NULL,
  version            INT NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at        TIMESTAMPTZ,
  closed_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_evaluation_rounds_term_idx ON scx_evaluation_rounds (term_id, status);

CREATE TABLE IF NOT EXISTS scx_evaluation_tallies (
  round_id    TEXT NOT NULL,
  section_id  TEXT NOT NULL,
  term_id     TEXT NOT NULL,
  unit_id     TEXT,
  course_code TEXT NOT NULL DEFAULT '',
  n           INT NOT NULL DEFAULT 0,
  answers     JSONB NOT NULL DEFAULT '{}',
  comments    JSONB NOT NULL DEFAULT '[]',
  teacher_ids JSONB NOT NULL DEFAULT '[]',
  enrolled    INT NOT NULL DEFAULT 0,
  closed      BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (round_id, section_id)
);
CREATE INDEX IF NOT EXISTS scx_evaluation_tallies_term_idx ON scx_evaluation_tallies (term_id, unit_id);
CREATE INDEX IF NOT EXISTS scx_evaluation_tallies_section_idx ON scx_evaluation_tallies (section_id);

CREATE TABLE IF NOT EXISTS scx_evaluation_done (
  round_id   TEXT NOT NULL,
  section_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  counted    BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (round_id, section_id, user_id)
);
ALTER TABLE scx_evaluation_done DROP COLUMN IF EXISTS at;
CREATE INDEX IF NOT EXISTS scx_evaluation_done_user_idx ON scx_evaluation_done (user_id);

CREATE INDEX IF NOT EXISTS scx_users_advisor_idx ON scx_users (advisor_id, advisor_records);

CREATE TABLE IF NOT EXISTS scx_advisor_appointments (
  id           TEXT PRIMARY KEY,
  advisor_id   TEXT NOT NULL,
  student_id   TEXT,
  on_date      TEXT NOT NULL,
  start_time   TEXT NOT NULL,
  end_time     TEXT NOT NULL,
  starts_at    TIMESTAMPTZ NOT NULL,
  ends_at      TIMESTAMPTZ NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('in_person', 'online')),
  place        TEXT NOT NULL DEFAULT '',
  link         TEXT NOT NULL DEFAULT '',
  topic        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL CHECK (status IN ('open', 'booked', 'held', 'missed', 'cancelled')),
  cancelled_by TEXT CHECK (cancelled_by IN ('advisor', 'student')),
  cancelled_at TIMESTAMPTZ,
  booked_by    TEXT CHECK (booked_by IN ('advisor', 'student')),
  booked_at    TIMESTAMPTZ,
  version      INT NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_advisor_appointments_advisor_idx ON scx_advisor_appointments (advisor_id, starts_at);
CREATE INDEX IF NOT EXISTS scx_advisor_appointments_student_idx ON scx_advisor_appointments (student_id, starts_at);
CREATE INDEX IF NOT EXISTS scx_advisor_appointments_status_idx ON scx_advisor_appointments (status, starts_at);

CREATE TABLE IF NOT EXISTS scx_advisor_notes (
  id             TEXT PRIMARY KEY,
  student_id     TEXT NOT NULL,
  advisor_id     TEXT NOT NULL,
  appointment_id TEXT,
  on_date        TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('meeting', 'note', 'followup')),
  sealed         TEXT NOT NULL DEFAULT '',
  shared         BOOLEAN NOT NULL DEFAULT FALSE,
  version        INT NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_advisor_notes_student_idx ON scx_advisor_notes (student_id, on_date);
CREATE INDEX IF NOT EXISTS scx_advisor_notes_advisor_idx ON scx_advisor_notes (advisor_id, on_date);

CREATE TABLE IF NOT EXISTS scx_advisor_flags (
  user_id    TEXT PRIMARY KEY,
  advisor_id TEXT NOT NULL,
  term_id    TEXT,
  low_gpax   BOOLEAN NOT NULL DEFAULT FALSE,
  absence    TEXT CHECK (absence IN ('warn', 'limit')),
  flagged_at TIMESTAMPTZ,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_advisor_flags_advisor_idx ON scx_advisor_flags (advisor_id, flagged_at);
CREATE INDEX IF NOT EXISTS scx_advisor_flags_flagged_idx ON scx_advisor_flags (flagged_at);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scx_grade_views_what_check' AND pg_get_constraintdef(oid) LIKE '%scholarship%') THEN
    ALTER TABLE scx_grade_views DROP CONSTRAINT IF EXISTS scx_grade_views_what_check;
    ALTER TABLE scx_grade_views ADD CONSTRAINT scx_grade_views_what_check CHECK (what IN ('grades', 'transcript', 'graduation', 'standing', 'transfer', 'advising')) NOT VALID;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS scx_feedback (
  id            TEXT PRIMARY KEY,
  unit_id       TEXT NOT NULL,
  topic         TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL,
  anonymous     BOOLEAN NOT NULL DEFAULT FALSE,
  sender_id     TEXT,
  follow_hash   TEXT,
  created_on    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_review', 'answered', 'closed')),
  closed_reason TEXT CHECK (closed_reason IN ('done', 'spam', 'duplicate')),
  replies       JSONB NOT NULL DEFAULT '[]',
  version       INT NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ,
  closed_on     TEXT,
  CONSTRAINT scx_feedback_anonymous_no_sender CHECK (NOT anonymous OR sender_id IS NULL)
);
CREATE INDEX IF NOT EXISTS scx_feedback_unit_idx ON scx_feedback (unit_id, status, created_on);
CREATE INDEX IF NOT EXISTS scx_feedback_sender_idx ON scx_feedback (sender_id, created_on);
CREATE UNIQUE INDEX IF NOT EXISTS scx_feedback_follow_hash ON scx_feedback (follow_hash) WHERE follow_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS scx_issues (
  id          TEXT PRIMARY KEY,
  ref         TEXT NOT NULL UNIQUE,
  reporter_id TEXT NOT NULL,
  category    TEXT NOT NULL,
  unit_id     TEXT NOT NULL,
  campus_id   TEXT,
  building    TEXT NOT NULL DEFAULT '',
  room        TEXT NOT NULL DEFAULT '',
  place       TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  photo_ids   JSONB NOT NULL DEFAULT '[]',
  priority    TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status      TEXT NOT NULL CHECK (status IN ('new', 'assigned', 'in_progress', 'waiting', 'resolved', 'closed', 'rejected')),
  assignee_id TEXT,
  due_at      TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  closed_at   TIMESTAMPTZ,
  reopened    INT NOT NULL DEFAULT 0,
  rating      INT CHECK (rating BETWEEN 1 AND 5),
  rating_note TEXT NOT NULL DEFAULT '',
  rated_at    TIMESTAMPTZ,
  version     INT NOT NULL DEFAULT 1,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_issues_unit_idx ON scx_issues (unit_id, status, due_at);
CREATE INDEX IF NOT EXISTS scx_issues_reporter_idx ON scx_issues (reporter_id, created_at);
CREATE INDEX IF NOT EXISTS scx_issues_assignee_idx ON scx_issues (assignee_id, status);
CREATE INDEX IF NOT EXISTS scx_issues_resolved_idx ON scx_issues (resolved_at) WHERE status = 'resolved';
CREATE INDEX IF NOT EXISTS scx_issues_photos_idx ON scx_issues USING GIN (photo_ids);

CREATE TABLE IF NOT EXISTS scx_issue_events (
  id         TEXT PRIMARY KEY,
  issue_id   TEXT NOT NULL,
  what       TEXT NOT NULL CHECK (what IN ('created', 'assigned', 'status', 'comment', 'reassigned', 'priority', 'rated', 'reopened')),
  from_value TEXT,
  to_value   TEXT,
  body       TEXT NOT NULL DEFAULT '',
  photo_ids  JSONB NOT NULL DEFAULT '[]',
  internal   BOOLEAN NOT NULL DEFAULT FALSE,
  by_id      TEXT NOT NULL DEFAULT '',
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_issue_events_issue_idx ON scx_issue_events (issue_id, at);
CREATE INDEX IF NOT EXISTS scx_issue_events_photos_idx ON scx_issue_events USING GIN (photo_ids);
CREATE TABLE IF NOT EXISTS scx_booking_resources (
  id                TEXT PRIMARY KEY,
  unit_id           TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('room', 'equipment')),
  code              TEXT NOT NULL,
  name              JSONB NOT NULL DEFAULT '{}',
  description       JSONB NOT NULL DEFAULT '{}',
  campus_id         TEXT,
  building          TEXT NOT NULL DEFAULT '',
  room              TEXT NOT NULL DEFAULT '',
  timetable_room    BOOLEAN NOT NULL DEFAULT FALSE,
  capacity          INT,
  audience          TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'staff')),
  unit_only         BOOLEAN NOT NULL DEFAULT FALSE,
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  manager_ids       JSONB NOT NULL DEFAULT '[]',
  rules             JSONB NOT NULL DEFAULT '{}',
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  editors           JSONB NOT NULL DEFAULT '[]',
  created_by        TEXT NOT NULL DEFAULT '',
  version           INT NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_booking_resources_unit_idx ON scx_booking_resources (unit_id, kind, active);
CREATE UNIQUE INDEX IF NOT EXISTS scx_booking_resources_code_idx ON scx_booking_resources (unit_id, lower(code));
CREATE INDEX IF NOT EXISTS scx_booking_resources_room_idx ON scx_booking_resources (campus_id, lower(room));

CREATE TABLE IF NOT EXISTS scx_bookings (
  id             TEXT PRIMARY KEY,
  resource_id    TEXT NOT NULL,
  unit_id        TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('room', 'equipment')),
  on_date        TEXT,
  start_time     TEXT,
  end_time       TEXT,
  from_date      TEXT,
  to_date        TEXT,
  starts_at      TIMESTAMPTZ NOT NULL,
  ends_at        TIMESTAMPTZ NOT NULL,
  purpose        TEXT NOT NULL DEFAULT '',
  attendees      INT,
  status         TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired', 'checked_out', 'returned')),
  case_id        TEXT,
  note           TEXT NOT NULL DEFAULT '',
  cancelled_by   TEXT CHECK (cancelled_by IN ('booker', 'manager', 'system')),
  version        INT NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at     TIMESTAMPTZ,
  cancelled_at   TIMESTAMPTZ,
  checked_out_at TIMESTAMPTZ,
  returned_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS scx_bookings_resource_idx ON scx_bookings (resource_id, starts_at);
CREATE INDEX IF NOT EXISTS scx_bookings_user_idx ON scx_bookings (user_id, status, starts_at);
CREATE INDEX IF NOT EXISTS scx_bookings_status_idx ON scx_bookings (status, starts_at);
CREATE INDEX IF NOT EXISTS scx_bookings_case_idx ON scx_bookings (case_id);

CREATE TABLE IF NOT EXISTS scx_booking_slots (
  resource_id TEXT NOT NULL,
  slot        TEXT NOT NULL,
  booking_id  TEXT NOT NULL,
  PRIMARY KEY (resource_id, slot)
);
CREATE INDEX IF NOT EXISTS scx_booking_slots_booking_idx ON scx_booking_slots (booking_id);

CREATE TABLE IF NOT EXISTS scx_fee_items (
  id             TEXT PRIMARY KEY,
  unit_id        TEXT NOT NULL,
  code           TEXT NOT NULL,
  name           JSONB NOT NULL DEFAULT '{}',
  kind           TEXT NOT NULL CHECK (kind IN ('tuition', 'registration', 'graduation', 'document', 'other')),
  default_satang BIGINT NOT NULL DEFAULT 0 CHECK (default_satang >= 0 AND default_satang <= 99999999999),
  active         BOOLEAN NOT NULL DEFAULT false,
  version        INT NOT NULL DEFAULT 1,
  created_by     TEXT NOT NULL DEFAULT '',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by     TEXT NOT NULL DEFAULT '',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_items_code_idx ON scx_fee_items (lower(code));

CREATE TABLE IF NOT EXISTS scx_fee_rules (
  id            TEXT PRIMARY KEY,
  term_id       TEXT NOT NULL,
  item_id       TEXT NOT NULL,
  unit_id       TEXT NOT NULL,
  per           TEXT NOT NULL CHECK (per IN ('term', 'credit')),
  amount_satang BIGINT NOT NULL CHECK (amount_satang >= 0 AND amount_satang <= 99999999999),
  study_types   JSONB NOT NULL DEFAULT '[]',
  admit_years   JSONB NOT NULL DEFAULT '[]',
  due_on        TEXT,
  active        BOOLEAN NOT NULL DEFAULT true,
  version       INT NOT NULL DEFAULT 1,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_fee_rules_term_idx ON scx_fee_rules (term_id, active);

CREATE TABLE IF NOT EXISTS scx_fee_invoices (
  id            TEXT PRIMARY KEY,
  number        TEXT NOT NULL,
  student_id    TEXT NOT NULL,
  unit_id       TEXT,
  term_id       TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('term', 'graduation', 'other')),
  status        TEXT NOT NULL CHECK (status IN ('issued', 'cancelled')),
  currency      TEXT NOT NULL,
  total_satang  BIGINT NOT NULL CHECK (total_satang > 0 AND total_satang <= 99999999999),
  due_on        TEXT NOT NULL,
  lines         JSONB NOT NULL,
  source_key    TEXT NOT NULL,
  idem_hash     TEXT NOT NULL DEFAULT '',
  replaces      TEXT,
  replaced_by   TEXT,
  issued_by     TEXT NOT NULL,
  issued_at     TIMESTAMPTZ NOT NULL,
  cancelled_by  TEXT,
  cancelled_at  TIMESTAMPTZ,
  cancel_reason TEXT,
  version       INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_invoices_number_idx ON scx_fee_invoices (number);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_invoices_source_idx ON scx_fee_invoices (source_key);
CREATE INDEX IF NOT EXISTS scx_fee_invoices_student_idx ON scx_fee_invoices (student_id, term_id);
CREATE INDEX IF NOT EXISTS scx_fee_invoices_unit_idx ON scx_fee_invoices (unit_id, status, due_on);
CREATE INDEX IF NOT EXISTS scx_fee_invoices_issued_idx ON scx_fee_invoices (issued_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS scx_fee_entries (
  id            TEXT PRIMARY KEY,
  student_id    TEXT NOT NULL,
  seq           BIGINT NOT NULL CHECK (seq > 0),
  invoice_id    TEXT NOT NULL,
  term_id       TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('charge', 'payment', 'credit', 'reversal')),
  bucket        TEXT NOT NULL CHECK (bucket IN ('charge', 'payment', 'credit')),
  amount_satang BIGINT NOT NULL CHECK (amount_satang <> 0 AND amount_satang >= -99999999999 AND amount_satang <= 99999999999),
  currency      TEXT NOT NULL,
  reverses      TEXT,
  payment_id    TEXT,
  credit_id     TEXT,
  idem_key      TEXT NOT NULL,
  by_user       TEXT NOT NULL,
  at            TIMESTAMPTZ NOT NULL,
  prev_hash     TEXT NOT NULL,
  hash          TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_entries_seq_idx ON scx_fee_entries (student_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_entries_reverses_idx ON scx_fee_entries (reverses) WHERE reverses IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_entries_idem_idx ON scx_fee_entries (idem_key);
CREATE INDEX IF NOT EXISTS scx_fee_entries_invoice_idx ON scx_fee_entries (invoice_id);
CREATE INDEX IF NOT EXISTS scx_fee_entries_payment_idx ON scx_fee_entries (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_fee_entries_credit_idx ON scx_fee_entries (credit_id) WHERE credit_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_fee_payments (
  id            TEXT PRIMARY KEY,
  student_id    TEXT NOT NULL,
  unit_id       TEXT,
  invoice_id    TEXT NOT NULL,
  amount_satang BIGINT NOT NULL CHECK (amount_satang > 0 AND amount_satang <= 99999999999),
  currency      TEXT NOT NULL,
  channel       TEXT NOT NULL,
  paid_on       TEXT NOT NULL,
  reference     TEXT NOT NULL DEFAULT '',
  slip_file_id  TEXT,
  batch_id      TEXT,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected', 'reversed')),
  reason        TEXT,
  case_id       TEXT,
  recorded_by   TEXT NOT NULL,
  recorded_at   TIMESTAMPTZ NOT NULL,
  decided_by    TEXT,
  decided_at    TIMESTAMPTZ,
  receipt_id    TEXT,
  idem_key      TEXT NOT NULL,
  idem_hash     TEXT NOT NULL DEFAULT '',
  version       INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_payments_idem_idx ON scx_fee_payments (idem_key);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_payments_reference_idx ON scx_fee_payments (channel, reference) WHERE reference <> '' AND status IN ('pending', 'confirmed');
CREATE INDEX IF NOT EXISTS scx_fee_payments_invoice_idx ON scx_fee_payments (invoice_id, status);
CREATE INDEX IF NOT EXISTS scx_fee_payments_status_idx ON scx_fee_payments (status, recorded_at);
CREATE INDEX IF NOT EXISTS scx_fee_payments_batch_idx ON scx_fee_payments (batch_id);
CREATE INDEX IF NOT EXISTS scx_fee_payments_case_idx ON scx_fee_payments (case_id);
CREATE INDEX IF NOT EXISTS scx_fee_payments_student_idx ON scx_fee_payments (student_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_payments_slip_idx ON scx_fee_payments (slip_file_id) WHERE slip_file_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_fee_receipts (
  id            TEXT PRIMARY KEY,
  number        TEXT NOT NULL,
  payment_id    TEXT NOT NULL,
  student_id    TEXT NOT NULL,
  unit_id       TEXT,
  invoice_id    TEXT NOT NULL,
  amount_satang BIGINT NOT NULL CHECK (amount_satang > 0 AND amount_satang <= 99999999999),
  currency      TEXT NOT NULL,
  issued_on     TEXT NOT NULL,
  lang          TEXT NOT NULL,
  document_id   TEXT,
  status        TEXT NOT NULL CHECK (status IN ('valid', 'cancelled')),
  cancel_reason TEXT,
  cancelled_by  TEXT,
  cancelled_at  TIMESTAMPTZ,
  replaces      TEXT,
  replaced_by   TEXT,
  created_at    TIMESTAMPTZ NOT NULL,
  by_user       TEXT NOT NULL DEFAULT '',
  version       INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_receipts_number_idx ON scx_fee_receipts (number);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_receipts_valid_idx ON scx_fee_receipts (payment_id) WHERE status = 'valid';
CREATE INDEX IF NOT EXISTS scx_fee_receipts_student_idx ON scx_fee_receipts (student_id, created_at);

CREATE TABLE IF NOT EXISTS scx_fee_credits (
  id             TEXT PRIMARY KEY,
  student_id     TEXT NOT NULL,
  term_id        TEXT NOT NULL,
  invoice_id     TEXT,
  source         TEXT NOT NULL,
  source_ref     TEXT NOT NULL,
  amount_satang  BIGINT NOT NULL CHECK (amount_satang > 0 AND amount_satang <= 99999999999),
  applied_satang BIGINT NOT NULL DEFAULT 0 CHECK (applied_satang >= 0 AND applied_satang <= 99999999999),
  status         TEXT NOT NULL CHECK (status IN ('waiting', 'applied', 'withdrawn')),
  idem_key       TEXT NOT NULL,
  by_user        TEXT NOT NULL,
  at             TIMESTAMPTZ NOT NULL,
  withdrawn_by   TEXT,
  withdrawn_at   TIMESTAMPTZ,
  reason         TEXT,
  version        INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_credits_idem_idx ON scx_fee_credits (idem_key);
CREATE INDEX IF NOT EXISTS scx_fee_credits_student_idx ON scx_fee_credits (student_id, term_id);

CREATE TABLE IF NOT EXISTS scx_fee_plans (
  id         TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  parts      JSONB NOT NULL,
  reason     TEXT,
  status     TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'done')),
  case_id    TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  idem_key   TEXT,
  idem_hash  TEXT NOT NULL DEFAULT '',
  version    INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_plans_active_idx ON scx_fee_plans (invoice_id) WHERE status IN ('pending', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_plans_idem_idx ON scx_fee_plans (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_fee_plans_student_idx ON scx_fee_plans (student_id, status);
CREATE INDEX IF NOT EXISTS scx_fee_plans_case_idx ON scx_fee_plans (case_id);

CREATE TABLE IF NOT EXISTS scx_fee_batches (
  id           TEXT PRIMARY KEY,
  file_sha256  TEXT NOT NULL,
  unit_id      TEXT,
  rows         INT NOT NULL,
  total_satang BIGINT NOT NULL CHECK (total_satang >= 0 AND total_satang <= 99999999999),
  status       TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
  case_id      TEXT,
  by_user      TEXT NOT NULL,
  at           TIMESTAMPTZ NOT NULL,
  decided_by   TEXT,
  decided_at   TIMESTAMPTZ,
  version      INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_batches_file_idx ON scx_fee_batches (file_sha256);

CREATE TABLE IF NOT EXISTS scx_fee_counters (
  kind   TEXT NOT NULL CHECK (kind IN ('invoice', 'receipt')),
  prefix TEXT NOT NULL,
  next   BIGINT NOT NULL,
  PRIMARY KEY (kind, prefix)
);

CREATE TABLE IF NOT EXISTS scx_fee_runs (
  id          TEXT PRIMARY KEY,
  term_id     TEXT NOT NULL,
  unit_id     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  cursor      TEXT NOT NULL DEFAULT '',
  issued      INT NOT NULL DEFAULT 0,
  skipped     INT NOT NULL DEFAULT 0,
  differing   INT NOT NULL DEFAULT 0,
  by_user     TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  version     INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_fee_runs_active_idx ON scx_fee_runs (term_id, unit_id) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS scx_fee_run_diffs (
  run_id          TEXT NOT NULL,
  student_id      TEXT NOT NULL,
  invoice_id      TEXT,
  rule_satang     BIGINT NOT NULL,
  invoiced_satang BIGINT NOT NULL,
  PRIMARY KEY (run_id, student_id)
);
CREATE TABLE IF NOT EXISTS scx_scholarship_calls (
  id            TEXT PRIMARY KEY,
  unit_id       TEXT NOT NULL,
  code          TEXT NOT NULL,
  name          JSONB NOT NULL DEFAULT '{}',
  description   JSONB NOT NULL DEFAULT '{}',
  sponsor       TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL CHECK (kind IN ('tuition', 'grant', 'other')),
  amount_satang BIGINT NOT NULL CHECK (amount_satang > 0 AND amount_satang <= 99999999999),
  currency      TEXT NOT NULL,
  awards        INT NOT NULL CHECK (awards BETWEEN 1 AND 10000),
  opens_on      TEXT NOT NULL,
  closes_on     TEXT NOT NULL,
  term_id       TEXT,
  eligibility   JSONB NOT NULL DEFAULT '{}',
  elig_units    TEXT[] NOT NULL DEFAULT '{}',
  admit_years   INT[] NOT NULL DEFAULT '{}',
  documents     JSONB NOT NULL DEFAULT '[]',
  committee_ids TEXT[] NOT NULL DEFAULT '{}',
  min_reviews   INT NOT NULL DEFAULT 1,
  advisor_step  BOOLEAN NOT NULL DEFAULT FALSE,
  status        TEXT NOT NULL CHECK (status IN ('draft', 'open', 'closed', 'announced', 'cancelled')),
  announced_on  TEXT,
  announced_at  TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  idem_key      TEXT,
  idem_hash     TEXT,
  version       INT NOT NULL DEFAULT 1,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_scholarship_calls_unit_idx ON scx_scholarship_calls (unit_id, status, closes_on);
CREATE INDEX IF NOT EXISTS scx_scholarship_calls_open_idx ON scx_scholarship_calls (status, closes_on);
CREATE UNIQUE INDEX IF NOT EXISTS scx_scholarship_calls_code_idx ON scx_scholarship_calls (lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS scx_scholarship_calls_idem_idx ON scx_scholarship_calls (idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_scholarship_applications (
  id           TEXT PRIMARY KEY,
  call_id      TEXT NOT NULL,
  student_id   TEXT NOT NULL,
  unit_id      TEXT,
  sealed       TEXT NOT NULL DEFAULT '',
  documents    JSONB NOT NULL DEFAULT '[]',
  share_gpax   BOOLEAN NOT NULL DEFAULT FALSE,
  status       TEXT NOT NULL CHECK (status IN ('draft', 'submitted', 'returned', 'awarded', 'not_awarded', 'withdrawn')),
  case_id      TEXT,
  reviews      JSONB NOT NULL DEFAULT '[]',
  award_id     TEXT,
  idem_key     TEXT,
  idem_hash    TEXT,
  version      INT NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  decided_at   TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_scholarship_applications_one_idx ON scx_scholarship_applications (call_id, student_id) WHERE status <> 'withdrawn';
CREATE UNIQUE INDEX IF NOT EXISTS scx_scholarship_applications_idem_idx ON scx_scholarship_applications (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_scholarship_applications_call_idx ON scx_scholarship_applications (call_id, status);
CREATE INDEX IF NOT EXISTS scx_scholarship_applications_student_idx ON scx_scholarship_applications (student_id, created_at);
CREATE INDEX IF NOT EXISTS scx_scholarship_applications_case_idx ON scx_scholarship_applications (case_id);

CREATE TABLE IF NOT EXISTS scx_scholarship_awards (
  id             TEXT PRIMARY KEY,
  call_id        TEXT NOT NULL,
  application_id TEXT NOT NULL,
  student_id     TEXT NOT NULL,
  amount_satang  BIGINT NOT NULL CHECK (amount_satang > 0 AND amount_satang <= 99999999999),
  currency       TEXT NOT NULL,
  term_id        TEXT,
  kind           TEXT NOT NULL CHECK (kind IN ('tuition', 'grant', 'other')),
  payout         TEXT NOT NULL CHECK (payout IN ('fee_credit', 'outside')),
  credit_key     TEXT,
  credit_status  TEXT CHECK (credit_status IN ('waiting', 'applied', 'withdrawn')),
  status         TEXT NOT NULL CHECK (status IN ('active', 'withdrawn', 'declined')),
  reason         TEXT,
  by_id          TEXT NOT NULL DEFAULT '',
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_by       TEXT,
  ended_at       TIMESTAMPTZ,
  version        INT NOT NULL DEFAULT 1
);
DROP INDEX IF EXISTS scx_scholarship_awards_application_idx;
CREATE UNIQUE INDEX IF NOT EXISTS scx_scholarship_awards_active_idx ON scx_scholarship_awards (application_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS scx_scholarship_awards_app_idx ON scx_scholarship_awards (application_id);
CREATE INDEX IF NOT EXISTS scx_scholarship_awards_call_idx ON scx_scholarship_awards (call_id, status);
CREATE INDEX IF NOT EXISTS scx_scholarship_awards_student_idx ON scx_scholarship_awards (student_id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scx_grade_views_what_check' AND pg_get_constraintdef(oid) LIKE '%scholarship%') THEN
    ALTER TABLE scx_grade_views DROP CONSTRAINT IF EXISTS scx_grade_views_what_check;
    ALTER TABLE scx_grade_views ADD CONSTRAINT scx_grade_views_what_check CHECK (what IN ('grades', 'transcript', 'graduation', 'standing', 'transfer', 'advising', 'scholarship'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS scx_activities (
  id               TEXT PRIMARY KEY,
  ref              TEXT NOT NULL,
  unit_id          TEXT NOT NULL,
  category         TEXT NOT NULL,
  name             JSONB NOT NULL DEFAULT '{}',
  description      JSONB NOT NULL DEFAULT '{}',
  campus_id        TEXT,
  place            TEXT NOT NULL DEFAULT '',
  link             TEXT,
  sessions         JSONB NOT NULL DEFAULT '[]',
  first_starts_at  TIMESTAMPTZ NOT NULL,
  last_ends_at     TIMESTAMPTZ NOT NULL,
  audience         TEXT NOT NULL CHECK (audience IN ('students', 'all')),
  unit_ids         JSONB NOT NULL DEFAULT '[]',
  capacity         INT CHECK (capacity IS NULL OR (capacity >= 1 AND capacity <= 20000)),
  waitlist         BOOLEAN NOT NULL DEFAULT FALSE,
  sign_up          TEXT NOT NULL CHECK (sign_up IN ('required', 'open')),
  sign_up_from     TEXT,
  sign_up_to       TEXT,
  staff_ids        JSONB NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL CHECK (status IN ('draft', 'open', 'closed', 'confirmed', 'cancelled')),
  confirmed_by     TEXT,
  confirmed_at     TIMESTAMPTZ,
  idem_key         TEXT,
  idem_hash        TEXT,
  version          INT NOT NULL DEFAULT 1,
  created_by       TEXT NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_activities_ref_idx ON scx_activities (ref);
CREATE UNIQUE INDEX IF NOT EXISTS scx_activities_idem_idx ON scx_activities (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_activities_unit_idx ON scx_activities (unit_id, status, first_starts_at);
CREATE INDEX IF NOT EXISTS scx_activities_status_idx ON scx_activities (status, last_ends_at);

CREATE TABLE IF NOT EXISTS scx_activity_signups (
  activity_id  TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('signed_up', 'waitlisted', 'cancelled')),
  position     INT,
  signed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  cancelled_by TEXT,
  promoted_at  TIMESTAMPTZ,
  version      INT NOT NULL DEFAULT 1,
  PRIMARY KEY (activity_id, user_id)
);
ALTER TABLE scx_activity_signups ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
CREATE INDEX IF NOT EXISTS scx_activity_signups_user_idx ON scx_activity_signups (user_id, signed_at);
CREATE INDEX IF NOT EXISTS scx_activity_signups_status_idx ON scx_activity_signups (activity_id, status, position);
CREATE UNIQUE INDEX IF NOT EXISTS scx_activity_signups_position_idx ON scx_activity_signups (activity_id, position) WHERE status = 'waitlisted';

CREATE TABLE IF NOT EXISTS scx_activity_checkins (
  activity_id TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  method      TEXT NOT NULL CHECK (method IN ('scan', 'staff', 'import')),
  checked_by  TEXT NOT NULL DEFAULT '',
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (activity_id, session_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_activity_checkins_user_idx ON scx_activity_checkins (user_id, checked_at);
CREATE INDEX IF NOT EXISTS scx_activity_checkins_person_idx ON scx_activity_checkins (activity_id, user_id);

CREATE TABLE IF NOT EXISTS scx_activity_hours (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  activity_id TEXT,
  claim_id    TEXT,
  category    TEXT NOT NULL,
  term_id     TEXT,
  on_date     TEXT NOT NULL,
  minutes     INT NOT NULL CHECK (minutes > 0 AND minutes <= 100000),
  status      TEXT NOT NULL CHECK (status IN ('counted', 'revoked')),
  idem_key    TEXT NOT NULL,
  counted_by  TEXT NOT NULL DEFAULT '',
  counted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by  TEXT,
  revoked_at  TIMESTAMPTZ,
  reason      TEXT NOT NULL DEFAULT '',
  version     INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_activity_hours_idem_idx ON scx_activity_hours (idem_key);
CREATE INDEX IF NOT EXISTS scx_activity_hours_user_idx ON scx_activity_hours (user_id, status, on_date);
CREATE INDEX IF NOT EXISTS scx_activity_hours_activity_idx ON scx_activity_hours (activity_id);

CREATE TABLE IF NOT EXISTS scx_activity_claims (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  unit_id    TEXT NOT NULL,
  category   TEXT NOT NULL,
  title      TEXT NOT NULL,
  organiser  TEXT NOT NULL,
  on_date    TEXT NOT NULL,
  minutes    INT NOT NULL CHECK (minutes > 0 AND minutes <= 100000),
  file_ids   JSONB NOT NULL DEFAULT '[]',
  status     TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  case_id    TEXT,
  idem_key   TEXT,
  idem_hash  TEXT,
  version    INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_activity_claims_idem_idx ON scx_activity_claims (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_activity_claims_user_idx ON scx_activity_claims (user_id, created_at);
CREATE INDEX IF NOT EXISTS scx_activity_claims_unit_idx ON scx_activity_claims (unit_id, status);
CREATE INDEX IF NOT EXISTS scx_activity_claims_case_idx ON scx_activity_claims (case_id);
CREATE TABLE IF NOT EXISTS scx_intern_companies (
  id              TEXT PRIMARY KEY,
  name            JSONB NOT NULL DEFAULT '{}',
  registration_no TEXT NOT NULL DEFAULT '',
  country         TEXT NOT NULL,
  address         JSONB NOT NULL DEFAULT '{}',
  website         TEXT,
  contact         JSONB NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL CHECK (status IN ('active', 'proposed', 'inactive')),
  proposed_by     TEXT,
  idem_key        TEXT,
  idem_hash       TEXT,
  version         INT NOT NULL DEFAULT 1,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_intern_companies_status_idx ON scx_intern_companies (status, country);
DROP INDEX IF EXISTS scx_intern_companies_registration_idx;
CREATE UNIQUE INDEX IF NOT EXISTS scx_intern_companies_registration_listed_idx ON scx_intern_companies (country, lower(registration_no)) WHERE registration_no <> '' AND status <> 'proposed';
CREATE UNIQUE INDEX IF NOT EXISTS scx_intern_companies_idem_idx ON scx_intern_companies (idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_intern_placements (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL,
  unit_id     TEXT NOT NULL,
  term_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('internship', 'coop')),
  title       JSONB NOT NULL DEFAULT '{}',
  description JSONB NOT NULL DEFAULT '{}',
  seats       INT NOT NULL CHECK (seats BETWEEN 1 AND 500),
  from_date   TEXT NOT NULL,
  to_date     TEXT NOT NULL,
  apply_from  TEXT NOT NULL,
  apply_to    TEXT NOT NULL,
  unit_ids    JSONB NOT NULL DEFAULT '[]',
  status      TEXT NOT NULL CHECK (status IN ('draft', 'open', 'closed')),
  idem_key    TEXT,
  idem_hash   TEXT,
  version     INT NOT NULL DEFAULT 1,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_intern_placements_unit_idx ON scx_intern_placements (unit_id, term_id, status);
CREATE INDEX IF NOT EXISTS scx_intern_placements_open_idx ON scx_intern_placements (status, apply_to);
CREATE UNIQUE INDEX IF NOT EXISTS scx_intern_placements_idem_idx ON scx_intern_placements (idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_internships (
  id              TEXT PRIMARY KEY,
  student_id      TEXT NOT NULL,
  unit_id         TEXT NOT NULL DEFAULT '',
  placement_id    TEXT,
  company_id      TEXT NOT NULL,
  term_id         TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('internship', 'coop')),
  from_date       TEXT NOT NULL,
  to_date         TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'returned', 'approved', 'rejected', 'withdrawn', 'cancelled', 'done')),
  case_id         TEXT,
  supervisor_id   TEXT,
  mentor          JSONB NOT NULL DEFAULT '{}',
  criteria        JSONB NOT NULL DEFAULT '[]',
  link_hash       TEXT,
  link_expires_at TIMESTAMPTZ,
  link_by         TEXT,
  link_at         TIMESTAMPTZ,
  mentor_eval     JSONB,
  mentor_waived   JSONB,
  supervisor_eval JSONB,
  result          TEXT CHECK (result IN ('pass', 'fail')),
  result_by       TEXT,
  result_at       TIMESTAMPTZ,
  note            TEXT NOT NULL DEFAULT '',
  submitted_at    TIMESTAMPTZ,
  decided_at      TIMESTAMPTZ,
  supervisor_at   TIMESTAMPTZ,
  idem_key        TEXT,
  idem_hash       TEXT,
  version         INT NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_internships_placed_idx ON scx_internships (student_id, term_id) WHERE status IN ('pending', 'returned', 'approved');
CREATE INDEX IF NOT EXISTS scx_internships_unit_idx ON scx_internships (unit_id, term_id, status);
CREATE INDEX IF NOT EXISTS scx_internships_placement_idx ON scx_internships (placement_id, status);
CREATE INDEX IF NOT EXISTS scx_internships_supervisor_idx ON scx_internships (supervisor_id, status);
CREATE INDEX IF NOT EXISTS scx_internships_student_idx ON scx_internships (student_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS scx_internships_link_idx ON scx_internships (link_hash) WHERE link_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS scx_internships_idem_idx ON scx_internships (idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_intern_logs (
  internship_id TEXT NOT NULL,
  week          INT NOT NULL CHECK (week BETWEEN 1 AND 52),
  from_date     TEXT NOT NULL,
  text          TEXT NOT NULL DEFAULT '',
  hours         INT NOT NULL DEFAULT 0 CHECK (hours BETWEEN 0 AND 80),
  status        TEXT NOT NULL CHECK (status IN ('draft', 'submitted', 'reviewed')),
  submitted_at  TIMESTAMPTZ,
  reviewed_by   TEXT,
  reviewed_at   TIMESTAMPTZ,
  comment       TEXT NOT NULL DEFAULT '',
  version       INT NOT NULL DEFAULT 1,
  PRIMARY KEY (internship_id, week)
);
CREATE INDEX IF NOT EXISTS scx_intern_logs_status_idx ON scx_intern_logs (internship_id, status);

CREATE TABLE IF NOT EXISTS scx_data_access (
  id          TEXT PRIMARY KEY,
  subject_id  TEXT NOT NULL,
  viewer_id   TEXT,
  viewer_kind TEXT NOT NULL DEFAULT 'user' CHECK (viewer_kind IN ('user', 'apikey', 'system')),
  viewer_ref  TEXT,
  what        TEXT NOT NULL CHECK (what ~ '^[a-z][a-z0-9_.]{2,39}$'),
  ref         TEXT NOT NULL DEFAULT '' CHECK (length(ref) <= 80),
  unit_id     TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_data_access_subject_idx ON scx_data_access (subject_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_data_access_viewer_idx ON scx_data_access (viewer_id, at DESC);
CREATE INDEX IF NOT EXISTS scx_data_access_at_idx ON scx_data_access (at);
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS unit_id TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS audience JSONB NOT NULL DEFAULT '{"kind": "everyone"}';
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS require_ack BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS ack_by TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS expires_on TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published';
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS fanout TEXT NOT NULL DEFAULT 'none';
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS fanout_after TEXT NOT NULL DEFAULT '';
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS audience_count INT NOT NULL DEFAULT 0;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT '';
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS withdrawn_by TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS withdrawn_at TIMESTAMPTZ;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS idem_key TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS idem_hash TEXT;
ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS scx_announcements_status_idx ON scx_announcements (status, published_at);
CREATE INDEX IF NOT EXISTS scx_announcements_unit_idx ON scx_announcements (unit_id, published_at);
CREATE INDEX IF NOT EXISTS scx_announcements_creator_idx ON scx_announcements (created_by, published_at);
CREATE INDEX IF NOT EXISTS scx_announcements_fanout_idx ON scx_announcements (fanout) WHERE fanout = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS scx_announcements_idem_idx ON scx_announcements (idem_key) WHERE idem_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS scx_announcement_people (
  announcement_id TEXT NOT NULL REFERENCES scx_announcements (id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL,
  recipient       BOOLEAN NOT NULL DEFAULT false,
  read_at         TIMESTAMPTZ,
  ack_at          TIMESTAMPTZ,
  PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_announcement_people_user_idx ON scx_announcement_people (user_id, announcement_id);
CREATE INDEX IF NOT EXISTS scx_announcement_people_ack_idx ON scx_announcement_people (announcement_id, ack_at);
CREATE TABLE IF NOT EXISTS scx_calendar_feeds (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  sources         JSONB NOT NULL DEFAULT '[]',
  lang            TEXT NOT NULL,
  token_hash      TEXT NOT NULL,
  token_hint      TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_reason  TEXT CHECK (revoked_reason IS NULL OR revoked_reason IN ('owner', 'rotated', 'account', 'admin', 'idle')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_fetched_at TIMESTAMPTZ,
  fetches         INT NOT NULL DEFAULT 0,
  revoked_at      TIMESTAMPTZ,
  version         INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_calendar_feeds_token_idx ON scx_calendar_feeds (token_hash);
CREATE INDEX IF NOT EXISTS scx_calendar_feeds_user_idx ON scx_calendar_feeds (user_id, status);
CREATE INDEX IF NOT EXISTS scx_calendar_feeds_status_idx ON scx_calendar_feeds (status) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS scx_quality_ignores (
  id        TEXT PRIMARY KEY,
  check_key TEXT NOT NULL,
  ref       TEXT NOT NULL,
  reason    TEXT NOT NULL CHECK (reason IN ('intended', 'external', 'later')),
  until_on  TEXT NOT NULL,
  unit_id   TEXT,
  by_id     TEXT NOT NULL DEFAULT '',
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  version   INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_quality_ignores_key ON scx_quality_ignores (check_key, ref);
CREATE INDEX IF NOT EXISTS scx_quality_ignores_until_idx ON scx_quality_ignores (check_key, until_on);
CREATE TABLE IF NOT EXISTS scx_metric_snapshots (
  id          TEXT PRIMARY KEY,
  metric      TEXT NOT NULL,
  unit_id     TEXT NOT NULL,
  term_id     TEXT,
  by_key      TEXT NOT NULL DEFAULT '',
  day         DATE NOT NULL,
  rows        JSONB NOT NULL DEFAULT '[]'::jsonb,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_metric_snapshots_key ON scx_metric_snapshots (metric, unit_id, (coalesce(term_id, '')), by_key, day);
CREATE INDEX IF NOT EXISTS scx_metric_snapshots_day_idx ON scx_metric_snapshots (day);
CREATE TABLE IF NOT EXISTS scx_privacy_notices (
  id           TEXT PRIMARY KEY,
  audience     TEXT NOT NULL CHECK (audience IN ('everyone', 'students', 'staff')),
  number       INT,
  title        JSONB NOT NULL DEFAULT '{}'::jsonb,
  blocks       JSONB NOT NULL DEFAULT '[]'::jsonb,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  published_at TIMESTAMPTZ,
  published_by TEXT,
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  version      INT NOT NULL DEFAULT 1
);
ALTER TABLE scx_privacy_notices ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'privacy' CHECK (kind IN ('privacy', 'terms', 'cookies'));
ALTER TABLE scx_privacy_notices ADD COLUMN IF NOT EXISTS template TEXT;
DROP INDEX IF EXISTS scx_privacy_notices_number_key;
DROP INDEX IF EXISTS scx_privacy_notices_published_key;
CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_notices_kind_number_key ON scx_privacy_notices (kind, audience, number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_notices_kind_published_key ON scx_privacy_notices (kind, audience) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS scx_privacy_notices_updated_idx ON scx_privacy_notices (updated_at DESC);
CREATE TABLE IF NOT EXISTS scx_privacy_acks (
  notice_id TEXT NOT NULL,
  user_id   TEXT NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, user_id)
);
CREATE INDEX IF NOT EXISTS scx_privacy_acks_user_idx ON scx_privacy_acks (user_id, at DESC);
CREATE TABLE IF NOT EXISTS scx_consent_purposes (
  key          TEXT PRIMARY KEY,
  source       TEXT NOT NULL DEFAULT 'custom' CHECK (source IN ('system', 'custom')),
  feature      TEXT,
  name         JSONB NOT NULL DEFAULT '{}'::jsonb,
  description  JSONB NOT NULL DEFAULT '{}'::jsonb,
  audience     TEXT NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone', 'students', 'staff')),
  text_version INT NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  version      INT NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS scx_consents (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  purpose_key  TEXT NOT NULL,
  text_version INT NOT NULL DEFAULT 1,
  given        BOOLEAN NOT NULL,
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_consents_user_idx ON scx_consents (user_id, purpose_key, at DESC);
CREATE INDEX IF NOT EXISTS scx_consents_purpose_idx ON scx_consents (purpose_key, at);
CREATE TABLE IF NOT EXISTS scx_privacy_requests (
  id             TEXT PRIMARY KEY,
  ref            TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('access', 'correction', 'erasure', 'restriction', 'objection', 'portability', 'other')),
  sealed         TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'answered', 'refused', 'withdrawn')),
  due_on         TEXT NOT NULL,
  answer_sealed  TEXT NOT NULL DEFAULT '',
  refused_reason TEXT CHECK (refused_reason IS NULL OR refused_reason IN ('legal_duty', 'contract', 'unfounded', 'other')),
  handled_by     TEXT,
  idem_key       TEXT,
  idem_hash      TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at      TIMESTAMPTZ,
  version        INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_requests_ref_key ON scx_privacy_requests (ref);
CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_requests_open_key ON scx_privacy_requests (user_id, kind) WHERE status IN ('open', 'in_progress');
CREATE UNIQUE INDEX IF NOT EXISTS scx_privacy_requests_idem_key ON scx_privacy_requests (user_id, idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS scx_privacy_requests_user_idx ON scx_privacy_requests (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS scx_privacy_requests_status_idx ON scx_privacy_requests (status, due_on);
CREATE TABLE IF NOT EXISTS scx_retention_rules (
  key           TEXT PRIMARY KEY,
  days          INT NOT NULL CHECK (days BETWEEN 1 AND 3650),
  status        TEXT NOT NULL DEFAULT 'off' CHECK (status IN ('off', 'proposed', 'active', 'held')),
  proposed_days INT CHECK (proposed_days IS NULL OR proposed_days BETWEEN 1 AND 3650),
  effective_on  TEXT,
  case_id       TEXT,
  held_reason   TEXT,
  version       INT NOT NULL DEFAULT 1,
  updated_by    TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scx_retention_runs (
  id        TEXT PRIMARY KEY,
  key       TEXT NOT NULL,
  before_at TIMESTAMPTZ NOT NULL,
  removed   INT NOT NULL DEFAULT 0,
  ok        BOOLEAN NOT NULL,
  error     TEXT,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_retention_runs_key_idx ON scx_retention_runs (key, at);
CREATE INDEX IF NOT EXISTS scx_retention_runs_at_idx ON scx_retention_runs (at);
CREATE INDEX IF NOT EXISTS scx_grade_views_at_idx ON scx_grade_views (at);
CREATE INDEX IF NOT EXISTS scx_record_views_at_idx ON scx_record_views (at);
CREATE INDEX IF NOT EXISTS scx_class_list_views_at_idx ON scx_class_list_views (at);
CREATE INDEX IF NOT EXISTS scx_assist_views_at_idx ON scx_assist_views (at);
CREATE INDEX IF NOT EXISTS scx_integrity_views_at_idx ON scx_integrity_views (at);
CREATE INDEX IF NOT EXISTS scx_calendar_feeds_revoked_idx ON scx_calendar_feeds (revoked_at) WHERE status = 'revoked';
CREATE INDEX IF NOT EXISTS scx_issues_closed_idx ON scx_issues (closed_at) WHERE status IN ('closed', 'rejected');
CREATE INDEX IF NOT EXISTS scx_feedback_named_closed_idx ON scx_feedback (closed_on) WHERE status = 'closed' AND NOT anonymous AND sender_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS scx_data_exports (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  prepared_by TEXT,
  status      TEXT NOT NULL CHECK (status IN ('queued', 'building', 'ready', 'failed', 'expired')),
  sections    JSONB NOT NULL DEFAULT '[]'::jsonb,
  file_id     TEXT,
  size        BIGINT NOT NULL DEFAULT 0,
  sha256      TEXT,
  error       TEXT,
  idem_key    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ready_at    TIMESTAMPTZ,
  expires_at  TIMESTAMPTZ,
  downloads   INT NOT NULL DEFAULT 0 CHECK (downloads BETWEEN 0 AND 3),
  version     INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_data_exports_active_idx ON scx_data_exports (user_id) WHERE status IN ('queued', 'building', 'ready');
CREATE INDEX IF NOT EXISTS scx_data_exports_user_idx ON scx_data_exports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS scx_data_exports_queue_idx ON scx_data_exports (created_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS scx_data_exports_expiry_idx ON scx_data_exports (expires_at) WHERE status = 'ready';
CREATE INDEX IF NOT EXISTS scx_data_exports_status_idx ON scx_data_exports (status, updated_at);
CREATE TABLE IF NOT EXISTS scx_stats_templates (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL CONSTRAINT scx_stats_templates_code_key UNIQUE,
  name        JSONB NOT NULL DEFAULT '{}'::jsonb,
  agency      TEXT NOT NULL DEFAULT '',
  description JSONB NOT NULL DEFAULT '{}'::jsonb,
  row_rule    JSONB NOT NULL DEFAULT '{}'::jsonb,
  columns     JSONB NOT NULL DEFAULT '[]'::jsonb,
  params      JSONB NOT NULL DEFAULT '[]'::jsonb,
  header_lang TEXT NOT NULL DEFAULT 'en',
  format      TEXT NOT NULL DEFAULT 'csv' CHECK (format IN ('csv', 'xlsx')),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version     INT NOT NULL DEFAULT 1,
  created_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scx_stats_runs (
  id               TEXT PRIMARY KEY,
  template_id      TEXT NOT NULL,
  template_version INT NOT NULL DEFAULT 0,
  unit_id          TEXT NOT NULL,
  params           JSONB NOT NULL DEFAULT '{}'::jsonb,
  row_count        INT NOT NULL DEFAULT 0,
  cell_count       INT NOT NULL DEFAULT 0,
  sha256           TEXT NOT NULL DEFAULT '',
  by_user          TEXT NOT NULL DEFAULT '',
  at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_stats_runs_unit_idx ON scx_stats_runs (unit_id, at);
CREATE INDEX IF NOT EXISTS scx_stats_runs_by_idx ON scx_stats_runs (by_user, at);
CREATE INDEX IF NOT EXISTS scx_stats_runs_at_idx ON scx_stats_runs (at);
CREATE TABLE IF NOT EXISTS scx_api_keys (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL DEFAULT '',
  note            TEXT NOT NULL DEFAULT '',
  prefix          TEXT NOT NULL CONSTRAINT scx_api_keys_prefix_key UNIQUE,
  secret_hash     TEXT NOT NULL DEFAULT '',
  scopes          JSONB NOT NULL DEFAULT '[]'::jsonb,
  unit_id         TEXT,
  allow_from      JSONB NOT NULL DEFAULT '[]'::jsonb,
  rate_per_minute INT NOT NULL DEFAULT 60 CHECK (rate_per_minute BETWEEN 1 AND 600),
  expires_on      TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked', 'expired')),
  case_id         TEXT,
  reveal_until    TIMESTAMPTZ,
  created_by      TEXT NOT NULL DEFAULT '',
  approved_by     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at    TIMESTAMPTZ,
  version         INT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS scx_api_keys_status_idx ON scx_api_keys (status, created_at);
CREATE TABLE IF NOT EXISTS scx_api_calls (
  id     TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT '',
  route  TEXT NOT NULL DEFAULT '',
  status INT NOT NULL DEFAULT 0,
  ms     INT NOT NULL DEFAULT 0,
  ip     TEXT NOT NULL DEFAULT '',
  rows   INT NOT NULL DEFAULT 0,
  at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_api_calls_key_idx ON scx_api_calls (key_id, at);
CREATE INDEX IF NOT EXISTS scx_api_calls_at_idx ON scx_api_calls (at);
CREATE TABLE IF NOT EXISTS scx_webhooks (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  url           TEXT NOT NULL,
  events        JSONB NOT NULL DEFAULT '[]'::jsonb,
  secret_sealed TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disabled')),
  failures      INT NOT NULL DEFAULT 0,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at   TIMESTAMPTZ,
  version       INT NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS scx_webhook_deliveries (
  id         TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL,
  event_id   TEXT NOT NULL DEFAULT '',
  event      TEXT NOT NULL DEFAULT '',
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dead')),
  attempts   INT NOT NULL DEFAULT 0,
  next_at    TIMESTAMPTZ,
  last_code  INT,
  last_error TEXT,
  last_at    TIMESTAMPTZ,
  resent_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scx_webhook_deliveries_due_idx ON scx_webhook_deliveries (status, next_at);
CREATE INDEX IF NOT EXISTS scx_webhook_deliveries_hook_idx ON scx_webhook_deliveries (webhook_id, created_at);

-- Step 11 T4: applicants enrolled as students. The only link from the main database to the admissions database.
CREATE TABLE IF NOT EXISTS scx_admission_counters (
  key TEXT PRIMARY KEY,
  seq INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scx_admission_enrolments (
  application_id TEXT PRIMARY KEY,
  student_id     TEXT NOT NULL,
  counter_key    TEXT NOT NULL DEFAULT '',
  seq            INT NOT NULL DEFAULT 0,
  user_id        TEXT,
  status         TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'done')),
  by_id          TEXT NOT NULL DEFAULT '',
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at        TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_admission_enrolments_student_idx ON scx_admission_enrolments (lower(student_id));
CREATE UNIQUE INDEX IF NOT EXISTS scx_admission_enrolments_user_idx ON scx_admission_enrolments (user_id) WHERE user_id IS NOT NULL;
-- Account lists are sorted by name (admin accounts page, name searches); without this index each page sorts every account.
CREATE INDEX IF NOT EXISTS scx_users_name_idx ON scx_users (name);
CREATE SEQUENCE IF NOT EXISTS scx_issue_events_seq;
ALTER TABLE scx_issue_events ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_issue_events_seq');
ALTER SEQUENCE scx_issue_events_seq OWNED BY scx_issue_events.seq;
CREATE SEQUENCE IF NOT EXISTS scx_submission_events_seq;
ALTER TABLE scx_submission_events ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_submission_events_seq');
ALTER SEQUENCE scx_submission_events_seq OWNED BY scx_submission_events.seq;
CREATE SEQUENCE IF NOT EXISTS scx_attendance_changes_seq;
ALTER TABLE scx_attendance_changes ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_attendance_changes_seq');
ALTER SEQUENCE scx_attendance_changes_seq OWNED BY scx_attendance_changes.seq;
CREATE SEQUENCE IF NOT EXISTS scx_grade_audit_seq;
ALTER TABLE scx_grade_audit ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_grade_audit_seq');
ALTER SEQUENCE scx_grade_audit_seq OWNED BY scx_grade_audit.seq;
CREATE SEQUENCE IF NOT EXISTS scx_enrollment_history_seq;
ALTER TABLE scx_enrollment_history ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_enrollment_history_seq');
ALTER SEQUENCE scx_enrollment_history_seq OWNED BY scx_enrollment_history.seq;
CREATE SEQUENCE IF NOT EXISTS scx_record_history_seq;
ALTER TABLE scx_record_history ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_record_history_seq');
ALTER SEQUENCE scx_record_history_seq OWNED BY scx_record_history.seq;
CREATE SEQUENCE IF NOT EXISTS scx_consents_seq;
ALTER TABLE scx_consents ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('scx_consents_seq');
ALTER SEQUENCE scx_consents_seq OWNED BY scx_consents.seq;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'scx_name' AND collnamespace = current_schema()::regnamespace) THEN
    BEGIN
      CREATE COLLATION scx_name (provider = icu, locale = 'th-TH');
    EXCEPTION WHEN OTHERS THEN
      CREATE COLLATION scx_name FROM "C";
    END;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'scx_users_name_idx' AND indexdef LIKE '%scx_name%') THEN
    DROP INDEX IF EXISTS scx_users_name_idx;
    CREATE INDEX scx_users_name_idx ON scx_users (name COLLATE scx_name);
  END IF;
END
$$;

ALTER TABLE scx_announcements ADD COLUMN IF NOT EXISTS public_page BOOLEAN NOT NULL DEFAULT false;
-- Scheduled jobs across server processes on one database: one run of a job at a time, and a run that finished well is not repeated by another process before its interval.
CREATE TABLE IF NOT EXISTS scx_job_runs (
  name        TEXT PRIMARY KEY,
  holder      TEXT NOT NULL DEFAULT '',
  lease_until TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at  TIMESTAMPTZ,
  last_ok_at  TIMESTAMPTZ
);
-- Emails a job sends once per thing (a reminder for one section and deadline), so a retry or another process does not send it again.
CREATE TABLE IF NOT EXISTS scx_sent_once (
  key        TEXT PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  keep_until TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS scx_sent_once_keep_idx ON scx_sent_once (keep_until);
-- Sign-in sessions when several server processes share this database (only a SHA-256 of each session token, never the token).
CREATE TABLE IF NOT EXISTS scx_web_sessions (
  key        TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen  TIMESTAMPTZ NOT NULL,
  device     TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS scx_web_sessions_user_idx ON scx_web_sessions (user_id, created_at);
CREATE INDEX IF NOT EXISTS scx_web_sessions_expires_idx ON scx_web_sessions (expires_at);
CREATE TABLE IF NOT EXISTS scx_notice_keys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  session_id   TEXT,
  token_hash   TEXT NOT NULL,
  device       TEXT,
  lang         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS scx_notice_keys_token_idx ON scx_notice_keys (token_hash);
CREATE INDEX IF NOT EXISTS scx_notice_keys_user_idx ON scx_notice_keys (user_id, created_at);
CREATE TABLE IF NOT EXISTS scx_signin_steps (
  key        TEXT NOT NULL,
  kind       TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  taken      BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS scx_signin_steps_user_idx ON scx_signin_steps (user_id, kind);
CREATE INDEX IF NOT EXISTS scx_signin_steps_expires_idx ON scx_signin_steps (expires_at);
CREATE TABLE IF NOT EXISTS scx_attempts (
  key           TEXT PRIMARY KEY,
  grp           TEXT NOT NULL DEFAULT '',
  count         INTEGER NOT NULL DEFAULT 0,
  reset_at      BIGINT NOT NULL DEFAULT 0,
  pending       INTEGER NOT NULL DEFAULT 0,
  pending_until BIGINT NOT NULL DEFAULT 0,
  level         INTEGER NOT NULL DEFAULT 0,
  locked_until  BIGINT NOT NULL DEFAULT 0,
  tripped_at    BIGINT NOT NULL DEFAULT 0,
  keep_until    BIGINT NOT NULL
) WITH (fillfactor = 70);
CREATE INDEX IF NOT EXISTS scx_attempts_grp_idx ON scx_attempts (grp) WHERE grp <> '';
