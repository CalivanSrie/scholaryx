CREATE TABLE IF NOT EXISTS adm_rounds (
  id           TEXT PRIMARY KEY,
  code         TEXT NOT NULL,
  unit_id      TEXT,
  name         JSONB NOT NULL DEFAULT '{}'::jsonb,
  kind         TEXT NOT NULL DEFAULT 'direct',
  opens_at     TIMESTAMPTZ,
  closes_at    TIMESTAMPTZ,
  announce_at  TIMESTAMPTZ,
  confirm_by   TIMESTAMPTZ,
  status       TEXT NOT NULL DEFAULT 'draft',
  committee_ids TEXT[] NOT NULL DEFAULT '{}',
  score_items  JSONB NOT NULL DEFAULT '[]'::jsonb,
  pass_score   DOUBLE PRECISION,
  idem_key     TEXT,
  idem_hash    TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  version      INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS adm_rounds_code_idx ON adm_rounds (lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS adm_rounds_idem_idx ON adm_rounds (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS adm_rounds_unit_idx ON adm_rounds (unit_id, status);
CREATE INDEX IF NOT EXISTS adm_rounds_opens_idx ON adm_rounds (opens_at DESC, code);

CREATE TABLE IF NOT EXISTS adm_programmes (
  id                TEXT PRIMARY KEY,
  round_id          TEXT NOT NULL REFERENCES adm_rounds (id) ON DELETE CASCADE,
  curriculum_id     TEXT,
  major_id          TEXT,
  level             TEXT,
  program_type      TEXT,
  seats             INTEGER NOT NULL DEFAULT 0,
  waitlist          INTEGER NOT NULL DEFAULT 0,
  min_qualification TEXT,
  sort              INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  version           INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS adm_programmes_round_idx ON adm_programmes (round_id, sort);

CREATE TABLE IF NOT EXISTS adm_documents (
  round_id  TEXT NOT NULL REFERENCES adm_rounds (id) ON DELETE CASCADE,
  key       TEXT NOT NULL,
  name      JSONB NOT NULL DEFAULT '{}'::jsonb,
  required  BOOLEAN NOT NULL DEFAULT false,
  purpose   TEXT NOT NULL DEFAULT 'student',
  sort      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (round_id, key)
);

CREATE TABLE IF NOT EXISTS adm_applicants (
  id              TEXT PRIMARY KEY,
  email_hash      TEXT NOT NULL,
  email_sealed    TEXT NOT NULL DEFAULT '',
  sealed          TEXT NOT NULL DEFAULT '',
  lang            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sign_in_at TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  version         INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS adm_applicants_email_idx ON adm_applicants (email_hash);

CREATE TABLE IF NOT EXISTS adm_codes (
  id           TEXT PRIMARY KEY,
  applicant_id TEXT NOT NULL REFERENCES adm_applicants (id) ON DELETE CASCADE,
  code_hash    TEXT NOT NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  tries        INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS adm_codes_applicant_idx ON adm_codes (applicant_id, expires_at);

CREATE TABLE IF NOT EXISTS adm_applications (
  id            TEXT PRIMARY KEY,
  number        TEXT,
  round_id      TEXT NOT NULL REFERENCES adm_rounds (id),
  programme_ids TEXT[] NOT NULL DEFAULT '{}',
  applicant_id  TEXT NOT NULL REFERENCES adm_applicants (id),
  status        TEXT NOT NULL DEFAULT 'draft',
  sent_at       TIMESTAMPTZ,
  case_id       TEXT,
  idem_key      TEXT,
  idem_hash     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  version       INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS adm_applications_one_idx ON adm_applications (applicant_id, round_id);
CREATE UNIQUE INDEX IF NOT EXISTS adm_applications_number_idx ON adm_applications (number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS adm_applications_idem_idx ON adm_applications (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS adm_applications_round_idx ON adm_applications (round_id, status);
CREATE INDEX IF NOT EXISTS adm_applications_programmes_idx ON adm_applications USING GIN (programme_ids);

CREATE TABLE IF NOT EXISTS adm_files (
  id             TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES adm_applications (id) ON DELETE CASCADE,
  doc_key        TEXT NOT NULL DEFAULT '',
  size           BIGINT NOT NULL DEFAULT 0,
  sha256         TEXT NOT NULL DEFAULT '',
  at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS adm_files_application_idx ON adm_files (application_id, at);

CREATE TABLE IF NOT EXISTS adm_scores (
  application_id TEXT NOT NULL REFERENCES adm_applications (id) ON DELETE CASCADE,
  reviewer_id    TEXT NOT NULL,
  items          JSONB NOT NULL DEFAULT '{}'::jsonb,
  total          DOUBLE PRECISION NOT NULL DEFAULT 0,
  note_sealed    TEXT NOT NULL DEFAULT '',
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, reviewer_id)
);

CREATE TABLE IF NOT EXISTS adm_results (
  application_id TEXT PRIMARY KEY REFERENCES adm_applications (id) ON DELETE CASCADE,
  round_id       TEXT NOT NULL REFERENCES adm_rounds (id),
  programme_id   TEXT,
  rank           INTEGER,
  outcome        TEXT NOT NULL,
  published_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS adm_results_round_idx ON adm_results (round_id, programme_id, rank);

CREATE TABLE IF NOT EXISTS adm_counters (
  round_id TEXT PRIMARY KEY,
  seq      BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS adm_audit (
  id             TEXT PRIMARY KEY,
  at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  action         TEXT NOT NULL,
  round_id       TEXT,
  application_id TEXT,
  by_id          TEXT,
  detail         JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS adm_audit_at_idx ON adm_audit (at DESC, id);
CREATE INDEX IF NOT EXISTS adm_audit_round_idx ON adm_audit (round_id, at DESC);

CREATE OR REPLACE FUNCTION adm_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'adm_audit is append-only';
END;
$$ LANGUAGE plpgsql;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'adm_audit_no_change') THEN
    CREATE TRIGGER adm_audit_no_change BEFORE UPDATE OR DELETE ON adm_audit FOR EACH ROW EXECUTE FUNCTION adm_audit_append_only();
  END IF;
END;
$$;

ALTER TABLE adm_rounds ADD COLUMN IF NOT EXISTS privacy_notice JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE adm_rounds ADD COLUMN IF NOT EXISTS academic_year INTEGER;
CREATE INDEX IF NOT EXISTS adm_rounds_status_closes_idx ON adm_rounds (status, closes_at);
CREATE INDEX IF NOT EXISTS adm_applications_round_numbered_idx ON adm_applications (round_id) WHERE number IS NOT NULL;
CREATE TABLE IF NOT EXISTS adm_sessions (
  id           TEXT PRIMARY KEY,
  applicant_id TEXT NOT NULL REFERENCES adm_applicants (id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS adm_sessions_applicant_idx ON adm_sessions (applicant_id);
CREATE INDEX IF NOT EXISTS adm_sessions_seen_idx ON adm_sessions (last_seen_at);
CREATE INDEX IF NOT EXISTS adm_sessions_expires_idx ON adm_sessions (expires_at);
CREATE INDEX IF NOT EXISTS adm_codes_expires_idx ON adm_codes (expires_at);
CREATE INDEX IF NOT EXISTS adm_files_doc_idx ON adm_files (application_id, doc_key, at);
CREATE INDEX IF NOT EXISTS adm_files_at_idx ON adm_files (at);
CREATE INDEX IF NOT EXISTS adm_applicants_idle_idx ON adm_applicants (created_at) WHERE last_sign_in_at IS NULL;
ALTER TABLE adm_results ADD COLUMN IF NOT EXISTS total DOUBLE PRECISION;
ALTER TABLE adm_results ADD COLUMN IF NOT EXISTS confirm_by TIMESTAMPTZ;
ALTER TABLE adm_results ADD COLUMN IF NOT EXISTS offer_key TEXT;
ALTER TABLE adm_results ADD COLUMN IF NOT EXISTS offered_at TIMESTAMPTZ;
ALTER TABLE adm_results ADD COLUMN IF NOT EXISTS case_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS adm_results_offer_idx ON adm_results (offer_key) WHERE offer_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS adm_results_publish_idx ON adm_results (round_id, outcome, confirm_by) WHERE published_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS adm_scores_reviewer_idx ON adm_scores (reviewer_id, application_id);

CREATE TABLE IF NOT EXISTS adm_rankings (
  round_id    TEXT PRIMARY KEY REFERENCES adm_rounds (id) ON DELETE CASCADE,
  case_id     TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  digest      TEXT NOT NULL DEFAULT '',
  counts      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  version     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS adm_round_counts (
  round_id  TEXT PRIMARY KEY REFERENCES adm_rounds (id),
  counts    JSONB NOT NULL DEFAULT '{}'::jsonb,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  purged_at TIMESTAMPTZ
);

CREATE SEQUENCE IF NOT EXISTS adm_audit_seq;
ALTER TABLE adm_audit ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('adm_audit_seq');
ALTER SEQUENCE adm_audit_seq OWNED BY adm_audit.seq;
