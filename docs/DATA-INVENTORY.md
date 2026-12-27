# Personal data inventory

What personal data Scholaryx keeps, where, how it is protected, how long it stays and who else receives it.
It is the technical part of a record of processing activities (GDPR Art. 30, Thailand PDPA section 39) and
the data classification that OWASP ASVS 5.0 V14.1 asks for. The institution adds what only it can decide:
its name as controller, its data protection officer, the legal basis of each purpose and the periods it sets.

Each optional feature can be switched off in the back office (Systems); a feature that is off collects nothing new.
Always on: `accounts`, `signin`, `admin`, `twoFactor`, `workflow`, `imports` and `docgen`.

## 1. Protection levels

| Level | What | How the code protects it |
|---|---|---|
| Secret | Passwords, two-factor secrets, passkey keys, session and calendar-link tokens, API keys, webhook secrets, sign-in codes | Never shown again after they are made. Passwords: scrypt hashes. Tokens and codes: stored as hashes. Two-factor and webhook secrets: encrypted (`SCX_2FA_KEY`, `SCX_FILES_KEY`). Never written to logs, exports or the change history |
| Sensitive | Religion, blood group, disability (PDPA section 26 / GDPR Art. 9), family income, health-related leave and assistance requests, academic integrity cases, advisor notes | Encrypted at rest (AES-256-GCM, `SCX_RECORDS_KEY` or `SCX_FILES_KEY`). Seen only with their own right (`records.sensitive`, case rights). Sensitive record fields only with the student's consent, which records when and the version of the wording shown. Every opening by staff is written to the personal data access log |
| Personal | Names, student numbers, contact details, addresses, family details, study records, grades, requests, bookings, fees, sign-in history | Encrypted at rest where the record holds more than the directory (student record details, request contact details, issued documents, uploads: some older files are the exception, see below). Applicants' email, details and documents: encrypted with a key of their own (`SCX_ADMISSIONS_KEY`). Access by role and unit scope, checked on the server. Lists show only what the page needs. Openings of records and grades by staff are logged |
| Internal | Settings, course catalogue, timetables, organisation chart, statistics without names | Role checks; statistics hide groups too small to be anonymous |
| Public | Pages, news and programmes the institution publishes | Shown to everyone on purpose |

Every personal file in the upload folder is stored encrypted ([UPDATING.md](UPDATING.md) lists which key opens which
files). Three kinds of files stored by version 1.0.0 stay **not encrypted** until `npm run uploads:organize` has run
once: assignment hand-ins, photos of problem reports and final thesis files. They are sent only through routes that
check the right. Protect the upload folder and its backups with disk or backup encryption too.

Every signed-in page, every API answer, every export and every private file is sent with
`Cache-Control: no-store`, so personal data stays out of shared caches and the browser cache (calendar links are
`private, max-age=900`, for calendar apps). Signing out sends `Clear-Site-Data: "storage"`. The browser keeps no personal data
in its storage. Pages load no third-party scripts, fonts or trackers (Content Security Policy: `'self'` only;
the bot check and an optional map are the only exceptions and only on the pages that use them).

## 2. Processing activities

"Rule `name` (n days)" in the last column is a data retention rule of the privacy office with the period it
suggests. Every rule starts switched off and **deletes nothing** until someone proposes it, a second
`privacy.manage` holder approves it and 7 more days have passed; until then the data stays. What the system
removes without a rule is listed [below the table](#removed-without-a-rule).

| Activity (feature) | People | Data | Where | Kept |
|---|---|---|---|---|
| Accounts and sign-in (`accounts`, `signin`, `twoFactor`, `passkey`, `sso`, `avatars`) | Students, staff, teachers | Name, student or staff number, email, faculty and unit, roles, language, profile picture, password hash, two-factor and passkey data, 24-hour pauses of important rights after a reset | `scx_users`, `scx_user_roles`, `scx_passkeys`, `scx_web_sessions`, `scx_signin_steps` (sign-ins under way, up to 10 minutes; links and notes on temporary passwords until they end), `scx_attempts` (hashes of account and address, up to 90 days), `scx_protected_holds`; upload folder: profile pictures (encrypted) | While the account exists; sessions end at their time limit and are removed |
| Notifications on a phone (`notifications`, `app`) | Everyone who turns them on in the mobile app | Token hash, device label, language, last check | `scx_notice_keys` | Until turned off, sign-out on that phone, a new password or 30 days without a check; at most 10 phones per person |
| Sign-in history (`signInStats`) | Everyone who signs in | Time, result, method, IP address, device | `scx_sign_ins` | 180 days, removed without a rule; the rule `signIns`, once in force, replaces this period |
| Student record (`studentRecords`) | Students, their parents or guardian | Education, results, contact, family, income, sensitive fields, photo, consent | `scx_student_records` (encrypted), `scx_record_photos`, `scx_record_changes`, `scx_record_history`; upload folder: photos and evidence (encrypted) | While the student record exists; changes that wait keep their evidence until decided |
| Requests and documents (`requests`, `signatures`, `documents`, `docgen`, `verify`) | Students, staff, teachers who sign | Request contents, uploaded files, contact details, decisions, issued documents | `scx_requests`, `scx_files`, `scx_issued_documents`, upload folder (encrypted) | While the institution keeps the request; the files a student attached to a cancelled request are deleted at the next start; documents can be revoked |
| Approvals (`workflow`) | Students, staff | Case, steps, decisions, comments; who decides in whose place, and when | `scx_cases`, `scx_case_assignees`, `scx_delegations` | With the case; a stand-in until it is removed |
| Study (`academics`, `registration`, `grades`, `examTimetable`, `attendance`, `assignments`, `academicStanding`, `graduation`, `creditTransfer`, `thesis`, `competency`, `dataQuality`) | Students, teachers | Courses taken, study results and the history of changes | `scx_enrollments`, `scx_enrollment_history`, `scx_registration_requests`, `scx_grades`, `scx_grade_*`, `scx_exam_*`, `scx_attendance_*`, `scx_submissions`, `scx_academic_standing`, `scx_graduation_applications`, `scx_transfer_*`, `scx_theses`, `scx_thesis_*`, `scx_competency_*`; upload folder: assignment hand-ins, final thesis files and credit transfer evidence (encrypted) | Academic records: as long as the institution must keep them |
| Teaching evaluation (`evaluation`) | Students, teachers | That a student answered for a class, never what; the answers added up and the comments, with no name; the teachers of the class | `scx_evaluation_done`, `scx_evaluation_tallies` | With the round |
| Who viewed grades, records and cases (`grades`, `studentRecords`, `classLists`, `assistance`, `integrity`, `accessLog`) | Students; staff who looked | Viewer, subject, time; for a class list, the filter and the number of people | `scx_grade_views`, `scx_record_views`, `scx_data_access`, `scx_class_list_views`, `scx_assist_views`, `scx_integrity_views` | Until a rule is in force: rules `gradeViews`, `recordViews`, `dataAccess` (730 days each); the last three have no rule and stay |
| Advising (`advisors`) | Students, advisors | Appointments, notes (encrypted), flags | `scx_advisor_*` | With the student record |
| Leave, assistance, integrity (`absences`, `assistance`, `integrity`) | Students | Requests that may hold health or disciplinary details, evidence files (encrypted) | `scx_absence_requests`, `scx_assist_requests`, `scx_integrity_cases` | With the case |
| Services (`bookings`, `fees`, `scholarships`, `activities`, `internships`, `issues`, `feedback`) | Students, staff, companies' contacts | Bookings, invoices and payments, applications, hours, placements, problem reports with photos, feedback | Their `scx_*` tables; upload folder: problem photos, payment slips, scholarship and activity documents (encrypted) | Photos of closed problem reports: rule `issuePhotos` (365 days); named feedback that is closed: rule `feedbackNamed` (1,825 days, made anonymous); rejected payment slips: 90 days, removed without a rule; others with the institution's records |
| Announcements (`announcements`) | Everyone | Who read and acknowledged | `scx_announcement_people` | Until a rule is in force: rule `announcementPeople` (365 days, for announcements that ended) |
| Privacy (`privacy`, `dataExport`, `retention`) | Everyone | Notices acknowledged, consents given and withdrawn (with text version), privacy requests, exports | `scx_privacy_*`, `scx_consents`, `scx_data_exports` | Consents: append-only history; closed request texts: rule `privacyRequestsClosed` (1,825 days, never under 1,095, as the Thai rules on access of B.E. 2569 want a record kept for at least two years); export files (encrypted, in the private folder): 7 days, removed without a rule |
| Public pages' messages (`messages`) | Members of the public | Name, email, phone, message, a keyed hash of the IP address | `scx_messages` | Until a rule is in force: rule `siteMessages` (365 days) removes the sender's details of answered or closed messages |
| Admissions (`admissions`) | Applicants | Email, details and documents (encrypted with `SCX_ADMISSIONS_KEY`), a keyed hash of the email, applications, scores, results, sign-in codes (as hashes) and sessions | A database of its own, never the main one (`SCX_ADMISSIONS_DB_URL`, tables `adm_*`, or `admissions.json`); upload folder, `admissions/` | Removed without a rule: 365 days after a round ends (admissions setting, 90 to 1,825 days), and after 24 hours for people who signed in or asked for a code and never applied. Details [below](#removed-without-a-rule) |
| Calendar links (`calendarFeeds`) | Everyone who makes one | Link name, token hash, last use | `scx_calendar_feeds` | Stopped links, until a rule is in force: rule `calendarFeedsRevoked` (90 days). The file of "Add to my calendar" is made when a person asks for it and is not kept |
| Integrations (`integrations`) | Accounts read by a connected system | API call log, webhook deliveries (identifiers only) | `scx_api_calls`, `scx_webhook_deliveries` | Until a rule is in force: rules `apiCalls` (90 days), `webhookDeliveries` (30 days) |
| Change history and security log | Staff who change settings; addresses refused access | Who, what, when, IP address of refused requests | `admin-audit.log` in the private folder (hash chained) | Rotated at 20 MB, the newest 25 files kept |
| Record of visits (`SCX_TRAFFIC_LOG_DAYS`, off at first) | Everyone who opens the site | Time, IP address, browser and system, account, role and a mark of the session, the page or function opened (never typed text, keys or the values after `?`), the answer, and a keyed hash of address and browser that links the visits of one browser | `traffic/` in the private folder, each line sealed; read only on the server | The number of days that is set, 90 to 730, then the file of that day is deleted |
| Backups (`backups`) | Everyone | A full copy of the main database and one of the admissions database, encrypted when a backup key is set | `scholaryx-backups`; admissions in its `admissions/` folder | The newest 14 of each by default (setting `keep`), and the newest main backup that passed a test restore, however old it is |
| Mail queue | People who get a security notice | Address, notice | Private folder | At most 3 days |

A person with an account can download a copy of their own data from `/privacy` while `dataExport` is on (one zip
with JSON and CSV files): what they see about themselves on their own pages. It leaves out passwords and other
secrets, the contents of uploaded files (they are listed with name, size and date), reviewers' names and scores,
internal staff notes, the change history, the record of visits, the mail queue and backups. Applicants and people who wrote through the
public pages have no account for it: the institution answers their requests itself.

Privacy requests sent on `/privacy` get a date to answer. A request to see the data held about a person is due within
30 days, whatever the privacy office sets; the others follow its setting (15 to 90 days, 30 at first).

### Removed without a rule

These need no approval. Each happens only while its system is on, unless noted.

- **Sign-in history:** after 180 days, until the rule `signIns` is in force. While that rule is on hold, nothing is
  removed.
- **Admissions, people who never applied:** a daily job removes applicants with no application, no valid code or
  session and no activity for 24 hours.
- **Admissions, rounds that ended:** when a finished round is older than the period set in the admissions office
  (365 days by default), a daily job deletes its documents, scores and results, and the applications of people
  who did not enrol. An applicant with no application left is deleted. The application of an enrolled person
  stays as the link to the student account, and that applicant is made anonymous (email, details, sessions and
  codes removed) only once **every round they applied to** has been cleared.
- **Uploads never used:** assignment, problem report, payment slip, scholarship, activity and admissions files that
  were uploaded but not attached to anything, after 24 hours (daily job).
- **Rejected payment slips:** 90 days after the decision.
- **Files a student attached to a request that was cancelled:** at the next start of the server, whatever is on.
- **Download copies:** 7 days after they are ready. **Previews of imported files** (encrypted, in the private
  folder): valid for one hour, deleted when the next import file is checked.
- **Keys of phones with notifications:** after 30 days without a check.
- **Record of visits:** the file of a day, once it is older than the days in `SCX_TRAFFIC_LOG_DAYS`. An official may order
  a longer time for one case: raise the number first.
- **Sessions** at their time limit, the **mail queue**, the **change history** and **backups** as in the table.

## 3. Who else receives data

| Recipient | When | What | Set by |
|---|---|---|---|
| The institution's mail server (SMTP) | Mail is on | Recipient address, name, the notice | `SCX_SMTP_URL` |
| The institution's sign-in provider (OIDC) | `sso` is on | The provider sends name, email and a subject id at sign-in | Back office, Sign-in |
| Google Workspace or Microsoft 365 directory | `dirSync` is on | The system reads accounts from the directory | Back office, Directory sync |
| Connected systems (API keys, webhooks) | `integrations` is on | API: the fields the key may read, each read logged. Webhooks: event names and identifiers only | Back office, Integrations |
| Cloudflare Turnstile | Bot check is set up | The visitor's browser talks to Cloudflare on the contact forms, "forgot password", the applicants' sign-in and the internship mentor's evaluation page | `SCX_TURNSTILE_*` |
| Google Maps | A contact page shows a map | The visitor's browser loads the map from Google on that page only | Site settings |
| Anthropic (translation) | `translator` is on, a key is set and an admin asks for a draft | The original text of the public content being translated, nothing else | Back office, Security → Secrets (`SCX_ANTHROPIC_API_KEY`) |
| Cloudflare Tunnel | The usual installation | All traffic passes the tunnel (TLS) | Operator |

No data goes to advertising or analytics services. Fonts are served by the site itself. The mobile app connects only
to the system whose address is set or typed in it, and its notifications use no push service of another company.
