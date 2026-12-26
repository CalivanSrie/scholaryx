# Admissions database contract

Applicants are people outside the university. Their data lives in a database of its own, never in the main one:
applicants, applications, files, sign-in codes and sessions are stored only through this adapter.
`createAdmissionsDb(config, { mode })` in `server/db/admissions/index.js` opens it:

- json: `admissions.json` next to the main json file, or `SCX_ADMISSIONS_JSON_FILE` (`admissions-json.js`).
- PostgreSQL: `SCX_ADMISSIONS_DB_URL` (`admissions-postgres.js`, tables `adm_*` from
  `schema.admissions.postgres.sql`, run at start unless `SCX_DB_AUTO_UPGRADE=0`). Without the address it
  returns `null`, and so does any other main adapter.
- With `mode: 'demo'` the name gets `_demo` (`admissions_demo.json`, `<name>_demo`), so it never points at the real
  data. The server itself keeps admissions off in the demo data set and does not open this database, so no demo
  admissions database is needed to run a site.
- It refuses (`SiteModeError` `admissions_db_same`) a database that is the main, the demo or the other data set's
  admissions database. The server then logs a warning, keeps `ctx.admissionsDb` at `null` and admissions stay off.

Every adapter must have all of `REQUIRED_METHODS`; with one missing, the system is not ready (every route 404).
`close()` is one of them: the server closes the admissions database with the main one and on a switch of data set.
Both adapters must behave the same; `scripts/checks/admissions-base.js` runs the same checks on both.

## Shared rules

- Ids: rounds `ar_<uuid>`, programmes `ap_<uuid>`, applicants `ac_<uuid>`, applications `aa_<uuid>`, files
  `ad_<32 hex>`, audit `al_<uuid>`. Times are ISO strings; `null` when absent.
- Conflicts throw `ConflictError(field)` from `server/db` (`code: 'SCX_CONFLICT'`, `field`). A value outside a
  fixed list (round `kind`/`status`, application `status`) or a missing required field throws `TypeError`.
- Versions apply only to the methods whose signature has `{ expectedVersion }` (`saveRound`, `saveProgramme`,
  `saveApplicant`, `saveApplication`, `saveRanking`). `expectedVersion` 0 (default) creates; an existing id gives
  `version`. Otherwise the stored version must equal it (`version` conflict if not, or if the row is missing).
  Every such save adds 1 to `version` and sets `updatedAt`. Fields left `undefined` keep their stored value.
  `id`, `createdAt`, `createdBy`, `idemKey` and `idemHash` never change after creation. Methods without
  `{ expectedVersion }` (`saveRoundDocuments`, `saveApplyCode`, `saveScore`) replace without a version check.
- Idempotency: a create with an `idemKey` that was used before returns the first row when `idemHash` is the same,
  and throws `idempotency_mismatch` when it differs. Nothing new is made either way. The key is looked up over the
  whole table, so `idemHash` must include the caller: the services hash the applicant id with the round for
  applications (`lib/admissions/apply.js`) and prefix the creator's id for rounds (`lib/admissions/rounds.js`).
  A create never returns another person's row: the services answer `idempotency_mismatch` when the returned row's
  `applicantId` or `idemHash` is not the caller's.
- Lists take `limit` (default 50, at most 5000) and `offset`; filters given as a single value or an array.
- Nothing here holds a name, an email, a phone or a document name in plain text: applicant fields arrive already
  sealed by `server/lib/admissions` (`seal`/`sealJson`, `SCX_ADMISSIONS_KEY`). An email is kept twice: as
  `emailHash` (a hash, used to find the applicant) and as `emailSealed` (sealed, used to send mail).

## Rounds

- `getRound(id)`, `getRoundByCode(code)` (case-insensitive) → round or `null`.
- `listRounds({ ids, unitIds, status, kind, code, openAt, limit, offset })`, `countRounds(filter)`. `openAt`: rounds
  with `opensAt <= openAt < closesAt`. Order: `opensAt` newest first (none last), then `code`, then `id`.
- `saveRound(round, { expectedVersion })`: `{ id, code, unitId, name {en,th}, kind (quota|portfolio|exam|direct),
  opensAt, closesAt, announceAt, confirmBy, status (draft|open|closed|reviewing|announced|done), committeeIds,
  scoreItems [{ key, name, max, weight }], passScore, idemKey, idemHash, createdBy }`. A code used by another round
  (any case) → `code`.
- `academicYear` (CE whole number or `null`; PostgreSQL column `adm_rounds.academic_year`, added to an existing
  database by the schema upgrade): the academic year the applicants of the round start in. It gives the year of the
  student ID and `admission.year` at enrolment; `null` = the year of the day of enrolment. A save without the field
  keeps it.
- `deleteRound(id, { expectedVersion })` → `true`: removes a `draft` round with its programmes and documents in one
  step. Another version → `version`, another status → `status`, any application of the round → `applications`; on a
  refusal nothing changes. Required (listed in `REQUIRED_METHODS`).

## Programmes and documents of a round

- `listProgrammes(roundId)` → ordered by `sort`, `createdAt`, `id`.
- `saveProgramme(p, { expectedVersion })`: `{ id, roundId, curriculumId, majorId, level, programType, seats,
  waitlist, minQualification, sort }`. `roundId` never changes; an unknown round → `round`.
- `listRoundDocuments(roundId)` → `[{ roundId, key, name, required, purpose, sort }]` by `sort`.
- `saveRoundDocuments(roundId, docs)` replaces the whole list in one step (`sort` = position). A key twice → `key`,
  an unknown round → `round`; on a refusal nothing changes.

## Round editor

- Rounds also keep `privacyNotice: { en, th }` (each at most 20,000 characters; PostgreSQL column
  `adm_rounds.privacy_notice`). A save without the field keeps the current notice.
- `replaceProgrammes(roundId, list)` replaces the programmes of a round in one step and returns the new list
  (`sort` = position). An entry with `id` updates that programme (version + 1), one without gets a new id. An
  unknown round → `round`; an id of another round or given twice → `programme`; removing a programme that any
  application chose → `programme_used`. On a refusal nothing changes. Required (listed in `REQUIRED_METHODS`).

## Applicants

- `getApplicant(id)`, `getApplicantByEmailHash(hash)`.
- `saveApplicant(a, { expectedVersion })`: `{ id, emailHash, emailSealed, sealed, lang, lastSignInAt }`. One applicant
  per `emailHash` (`email`).

## Applications

- `getApplication(id)`, `getApplicationByNumber(number)`.
- `listApplications({ ids, roundId | roundIds, applicantId, status, programmeId, numbered, limit, offset })`,
  `countApplications(filter)`. Order: `number` (none last), `createdAt`, `id`.
- `saveApplication(app, { expectedVersion, assignNumber })`: `{ id, roundId, applicantId, programmeIds, status
  (draft|sent|withdrawn|reviewing|passed|waitlist|failed|confirmed|declined|enrolled), sentAt, caseId, idemKey,
  idemHash }`. `roundId`, `applicantId` and `number` never change through a save. One application per applicant
  and round (`applied`); unknown round → `round`, unknown applicant → `applicant`. With `assignNumber: true` and
  no number yet, the next number of the round is given in the same step as the save, so a refused save uses none.
- `nextApplicationNumber(roundId)` → `<round code>-<5 digits>` (`R1-00001`, `R1-00002`, ...): per round, from 1,
  no gaps and no repeats under any number of calls at once (json: one process holds the file; PostgreSQL: a row
  per round in `adm_counters` updated in the transaction). Unknown round → `round`.

## Files

- `addApplicationFile({ id?, applicationId, docKey, size, sha256, at? })` → row (id made when absent; an id used
  before → `id`; unknown application → `application`). The bytes live under `<uploads>/admissions/<applicantId>/`,
  sealed, written by `server/lib/admissions` (`writeFile`), never by the adapter.
- `listApplicationFiles(applicationId)` by `at`, `id`. `deleteApplicationFile(id)` → the removed row or `null`.

## Audit

- `addAdmissionsAudit({ action, roundId, applicationId, by, detail, at? })`: `action` matches
  `^[a-z][a-z0-9_.]{1,59}$`; `detail` keeps at most 20 keys with numbers, booleans or strings (cut to 120
  characters): ids, counts and codes only, never personal data. PostgreSQL refuses any change to a written line
  (trigger `adm_audit_no_change`).
- `listAdmissionsAudit({ roundId, applicationId, limit, offset })`, newest first; entries with the same time newest written first (PostgreSQL keeps the order in `adm_audit.seq`).

## Applicant sign-in and applying

All required (`server/db/admissions/apply-rows.js` lists them).

- `saveApplyCode({ applicantId, codeHash, expiresAt })` → row `{ id, applicantId, codeHash, tries: 0, expiresAt,
  createdAt }`; replaces every earlier code of the applicant in the same step. Unknown applicant → `applicant`.
  `codeHash` is a keyed hash made by `server/lib/admissions/codes.js`; the code itself is never stored.
- `getApplyCode(applicantId)` → the newest row or `null`.
- `spendApplyCodeTry(id, { maxTries = 5, now })` → the row with `tries` raised by one, or `null` when the code is gone,
  expired or out of tries. Atomic: under any number of calls at once at most `maxTries` succeed.
- `deleteApplyCode(id)` → the removed row or `null`; of two calls at once only one gets the row (single use).
- `createApplySession({ id, applicantId, createdAt, expiresAt })` → row with `lastSeenAt = createdAt`. `id` is the
  sha256 (hex) of the cookie value; an id used before → `id`, unknown applicant → `applicant`.
  `getApplySession(id)`, `touchApplySession(id, at)` (sets `lastSeenAt`), `deleteApplySession(id)` → row or `null`,
  `deleteApplySessionsOf(applicantId)` → count.
- `purgeApplyAccess({ now, idleBefore })` removes sessions past `expiresAt` or last seen at or before `idleBefore`
  and codes past `expiresAt` → `{ sessions, codes }`.
- `listApplicantFiles(applicantId)` → every file of the applicant's applications with `roundId`, `applicantId` and
  `used`: a file is used when it is the newest file of its application and `docKey` and that key is still in the
  round's document list.
- `listUnusedApplicationFiles({ before, limit })` → files that are not used (as above) and older than `before`, with
  `applicantId`, oldest first (limit at most 1,000).
- `purgeIdleApplicants({ before, limit })` removes applicants who have no application, no live code and no live
  session (`expiresAt` after now) and whose last activity (`lastSignInAt`, or `createdAt` when they never signed
  in) is before `before`, oldest activity first, at most `limit`, with their codes and sessions → count. This
  covers people who signed in and never applied as well as those who never signed in. The daily cleanup job
  passes `before` = 24 hours ago.

PostgreSQL: table `adm_sessions` and indexes `adm_sessions_*`, `adm_codes_expires_idx`, `adm_files_doc_idx`,
`adm_files_at_idx`, `adm_applicants_idle_idx` (appended to `schema.admissions.postgres.sql`, `IF NOT EXISTS`).

Personal details are kept on the applicant (`sealed`, JSON of the listed record fields) and shared by all of the
applicant's applications; the approval case `admissions.application` is opened on sending only when that type is
registered and an opener was registered with `useCaseOpener(fn)` in `server/lib/admissions/apply.js`
(`fn(ctx, { application, round })` → case id). A failed opener leaves the application sent with its number.
Review (`server/api/admissions-review.js`) registers `openApplicationCase` as that opener at start-up and
`closeApplicationCase` with `useCaseCloser(fn)` (`fn(ctx, { application })`), which a withdrawal calls for an application
with a case. `mailResults` is registered with `results.onPublished`: when a round's results are published every
applicant with a published result gets one mail with the application number and the link `/apply/result/<id>`, never
the outcome. `/api/apply/me` and `/api/apply/applications/:id` carry review's `resultOf` (published results only) as
`result`, and the applicant routes of review take the applicant from the same `scx_apply` session as every apply
route (2 h idle, 8 h at most).

## Enrolment, exports and retention

Optional: without these methods the Enrol tab, exports and the retention job are absent. PostgreSQL
`adm_round_counts (round_id, counts JSONB, at, purged_at)`, json `roundCounts`. The audit (`adm_audit`) is never
changed or deleted by any of them.

- `admissionsRoundCounts(roundId)` → `{ applications, byStatus: { status: n }, byChoice: [{ programmeId, status, n }],
  byOutcome: [{ programmeId, outcome, n }], files }`, from the live rows (first choice = `programmeIds[0]`; outcomes from
  the results). No names or ids of applicants.
- `keepAdmissionsRoundCounts(roundId, counts)` → the kept row `{ roundId, counts, at, purgedAt }`; written once, a
  later call returns the first row unchanged. `getAdmissionsRoundCounts(roundId)` → that row or `null`.
- `markAdmissionsRoundPurged(roundId, at)` → the row with `purgedAt` set once; `null` without a kept row.
- `listAdmissionsRoundsToPurge({ before, limit ≤ 50 })` → rounds with status `done`, not purged, whose end
  (`confirmBy`, else `closesAt`, else `updatedAt`) is before `before`, oldest first.
- `admissionsPlacements(applicationIds)` → `Map(applicationId → { programmeId, outcome, rank })` from the results.
- `admissionsApplicantsByIds(ids)` → `Map(id → applicant)`, same shape as `getApplicant`.
- `purgeAdmissionsApplication(id, { keep })` → `{ files, removed }`: deletes the application's file rows, scores and
  result in one step, and the application itself unless `keep` (an enrolled application stays as the link). The
  caller removes the files on disk first.
- `deleteAdmissionsApplicantIfUnused(id)` → `true` when the applicant had no application left and was deleted with
  their sign-in codes and sessions.
- Retention (`server/lib/admissions/retention.js`): once every round an applicant applied in has been cleared, an
  applicant kept only as the link of an enrolled application is anonymised with the methods above: `emailHash`
  becomes `forgotten:<id>`, `emailSealed` and `sealed` empty, `lang` and `lastSignInAt` null, and their sessions and
  codes are deleted.

## Optional

- `snapshotTo(file)` (json, as in `CONTRACT.md` "Optional: backups"): used by backups to write
  `scholaryx-backups/admissions/scholaryx-admissions-<stamp>.json`. PostgreSQL is dumped with `pg_dump`.

## Review, ranking and seats

Both adapters (`admissions-json-review.js`, `admissions-postgres-review.js`, rows in `review-rows.js`). When any of
these is missing, `server/lib/admissions/review.js` treats review as off: its routes answer 404 and its jobs do nothing.

- `saveScore({ applicationId, reviewerId, items, total, noteSealed, at })`: one row per application and reviewer,
  replaced on a new save. `items` keys match `^[A-Za-z0-9_-]{1,40}$` with finite numbers; `noteSealed` is sealed
  by the service, never plain. Reviewer `import` holds scores imported from a file. Unknown application →
  `application`. `getScore(applicationId, reviewerId)`, `listScores({ applicationId | applicationIds, reviewerId
  (one or a list), limit, offset })`.
- `scoreCounts({ roundId, reviewerIds, status })` → `{ applications, scores }` and `scoreTotals({ roundId,
  reviewerIds, status, limit, offset })` → `[{ applicationId, number, sentAt, programmeIds, status, applicantId,
  n, sum }]` in application order: one query each, for any number of applications.
- `getRanking(roundId)`, `saveRanking({ roundId, caseId, status (pending|approved|rejected|cancelled|published),
  digest, counts, createdBy }, { expectedVersion })`: one row per round (`adm_rankings`); a second row without
  the version → `version`.
- `writeResults(roundId, rows, { caseId })` with rows `{ applicationId, programmeId, rank, outcome
  (passed|waitlist|failed), total }` → `{ written, again }`. Replaces all of the round's results with `rows` in one
  step: a result that is not in `rows` is removed. When `caseId` is given and every stored result of the round already
  has it, nothing changes (`again: true`, `written` = the number stored). An unknown round → `round`; once published → `published`; an
  application outside the round or listed twice → `application`. On a refusal nothing changes.
- `getResult(applicationId)`, `listResults` / `countResults({ roundId, programmeId, outcome, applicationIds,
  published })`. Order: programme, outcome, rank, application.
- `publishResults(roundId, { at, confirmBy })` → count: sets `publishedAt`, gives passed rows `confirmBy`, and
  moves `sent`/`reviewing` applications to their outcome. A second call → 0.
- `confirmSeat(applicationId, { at })`: only a published `passed` application before its `confirmBy`; the seats
  held (`confirmed` + `enrolled`) never pass the programme's seats, under any number of calls at once (PostgreSQL:
  `FOR UPDATE` on the programme row). Refusals: `status`, `deadline`, `seats`.
- `declineSeat(applicationId, { at, lapse })`: a `passed` or `confirmed` application becomes `declined`.
- `offerSeats({ programmeId, at, confirmBy })` → `[{ applicationId, offerKey }]`, under the same programme lock as
  `confirmSeat` (PostgreSQL: `FOR UPDATE` on the programme row and on the chosen applications). Free seats are the
  programme's seats less its results whose application is `passed`, `confirmed` or `enrolled`. They go, by rank
  then application id, only to `waitlist` results that are published (`publishedAt` set) and whose application is
  still `waitlist`; a withdrawn or unpublished one is never offered. Each offer sets the result and the application
  to `passed` with `confirmBy` and stores the key `wl|<programmeId>|<n>` (unique index) on the result. `<n>` numbers
  the programme's waitlist offers: 1 for the first, counting on across later runs (the next one is the number of the
  programme's results that already have a key, plus 1). If that key is already in use, that applicant is passed over in
  this run. Because an offered application leaves `waitlist` under the same lock, a second run offers nothing twice.
  Unknown programme → `programme`.
- `lapseSeats({ roundId, at })` → `[{ applicationId }]`: passed applications past their `confirmBy` are declined.
