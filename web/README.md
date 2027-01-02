# Scholaryx — web

Scholaryx (SCX) is a free, open-source system for universities: document requests and forms, student records,
grades, registration, teaching, student services, admissions and the university website, each a system an admin
switches on or off (see [Systems](#systems)).
**This web app is the base.** The mobile app in `../app` shows these same pages and adds what a phone needs, such as
saving files and notifications.

No build step: Node.js 24 or newer (26 recommended) is all you need. The one package, `pg`, is only used with PostgreSQL.

## Run it

A new installation starts empty: no accounts, documents or announcements, only the document categories
(`data/seed.json`). Create the first admin before you start the server (with the json database the command refuses
while the server runs), then add the rest in the back office:

```bash
npm run create-admin
npm start            # http://localhost:3000
npm run check        # every automated check, on a throwaway copy (never your data)
```

Open **http://localhost:3000** rather than 127.0.0.1. Browsers only allow fingerprint and
face sign-in on a named address.

Installation settings (site address, database, name, colors, logo) go in `.env`: copy `../.env.example`
to `../.env` (or `web/.env`). Only `SCX_*`, `PORT`, `HOST` and `PG_BIN` are read, and real environment variables win.

Put your university's name, contact address, faculties and menu in `branding.json` and `app.json` in the private
folder (`../scholaryx-private/config/`). They hold only the values you change and are laid over the defaults in
`config/` (see [Make it yours](#make-it-yours)).
Blank forms go in `data/files/` (or `SCX_FORMS_DIR`); staff can also upload them in `/staff`.

### Try it with a sample university

`scripts/fixtures/` holds a made-up university with demo accounts, documents, requests and forms (the
automated checks use it). To look around with it, stop your own server if it runs on the same port, then:

```bash
npm run sample
```

Everything of the sample is kept in `data/sample/`: the json databases, the private folder with its settings and keys,
uploads, forms, site pages and backups. `.env` and `SCX_*` variables are not used (`PORT` is, when it is set in the
terminal), so your own installation is untouched. The sample listens on 127.0.0.1 only. To start over, stop it and
delete `data/sample/`.

| Who | Student number / email | Password |
|---|---|---|
| Student | `64000001` / `jirayu.j@example.edu` | `scholaryx-demo` |
| Staff, all faculties | `staff-001` / `somsri.t@example.edu` | `scholaryx-staff` |
| Staff, Faculty of Engineering only | `staff-002` / `manee.k@example.edu` | `scholaryx-staff2` |
| Teacher, Faculty of Engineering | `teacher-001` / `prasert.w@example.edu` | `scholaryx-teacher` |
| Teacher, Faculty of Business | `teacher-002` / `suda.b@example.edu` | `scholaryx-teacher2` |
| Teacher, Faculty of Engineering (similar name to teacher-001) | `teacher-003` / `prasert.j@example.edu` | `scholaryx-teacher3` |
| Admin | `admin` / `admin@example.edu` | `scholaryx-admin` |

These passwords are public. On a live site (an https address, or `NODE_ENV=production`) the server refuses
them, whatever account they are tried on.

The sample skips two-step sign-in. In your own installation, admin, staff and teacher accounts must set it up (an
authenticator app) the first time they sign in, before they can use anything else. To skip that while developing on
your own computer, start with `SCX_TWO_FACTOR_ROLES=` (empty). In PowerShell, set `$env:SCX_TWO_FACTOR_ROLES=' '` (one space: some versions
remove a variable set to `''`) before `npm start`. Never do that on a live server.

### A demo site that stays up to date

A demo site ([demo or real data](../docs/SETUP.md#-demo-or-real-data)) makes its sample data for the current date and
puts that copy back every night at 3 am in Bangkok. In the night to Monday it makes the data again, so the sample
accounts are in the term of the day. A demo with `SCX_DEMO_RESET_ON_START=1` also does so when it starts in a new week,
or after an update changed the sample. The site answers 503 for a minute or two while this happens. If the data of the
new week cannot be made, last week's comes back and the next night tries again. The dates and terms need no upkeep.

The try buttons of a demo site sign a visitor in as a random sample person who holds the position they pick, or as anyone.
The people have the public password of their position.

Everyone shares these accounts, so a demo protects its visitors: a banner on every page and a note beside the try
buttons ask them not to enter real data, the text and files they send are replaced with samples before they are saved,
and the sample admin can look at the back office but changes nothing. A shared link to the front page says that it is a
demo. The full list is in [SECURITY.md, section 8](../SECURITY.md#8-demo-data-set-site-mode).

### Try "sign in with the university account" without Microsoft or Google

```bash
npm run sample -- university   # pretend university sign-in page on http://127.0.0.1:3100
```

Then, in another terminal, start the [sample university](#try-it-with-a-sample-university) with `npm run sample`
(restart it once if it was already running).

The first run points the sample at the demo university by writing to the sample's private folder. Its accounts
use the password `demo-university`: `jirayu.j@`, `somsri.t@`, `admin@` and `piya.m@example.edu`. The last one has no
Scholaryx account, which shows the "not in the system yet" case. To switch back, turn university sign-in off in the
sample's back office.

`npm run demo:university` does the same to **your own** installation (it writes to your private folder; another email
domain: `SCX_DEMO_EMAIL_DOMAIN` in `.env`). `npm run reset-demo` deletes **your own** json database file with every
account in it, so it is rebuilt from the starting data on the next start; it does not touch the sample.

## Commands

All run in `web/`. Scripts that change data refuse while the server runs where that matters (they say so).
Options of an `npm run` command go after `--` (`npm run forms -- --force`): without it npm keeps them for itself,
and several scripts that change data then refuse to run.

| Command | What it does |
|---|---|
| `npm start` · `npm run dev` | start the server (`dev` restarts it when a file changes) |
| `npm run check` | every automated check on a throwaway copy; `SCX_FUZZ=1 npm run check` (PowerShell: `$env:SCX_FUZZ='1'; npm run check`) adds thousands of odd requests to every API route |
| `npm run check:postgres` | the same checks on PostgreSQL: needs `SCX_DB_TEST_URL` (a database whose name ends in `_test`) and, to test admissions, `SCX_ADMISSIONS_DB_TEST_URL` (ends in `_admissions_test`); both are emptied each run. Never run two at once |
| `npm run create-admin` | create an admin account (asks for ID, email, name and password) |
| `npm run db:postgres` | create or upgrade the PostgreSQL tables (`-- --demo` adds sample data, never on a live system) |
| `npm run db:from-json` | copy a json database into PostgreSQL |
| `npm run db:backup` · `npm run db:restore` | back up PostgreSQL (and the admissions database); restore a listed backup with the server stopped: `-- --file <name> --yes-replace-all-data` |
| `npm run db:view` | read-only table viewer on 127.0.0.1 (`SCX_DB_VIEWER_URL`) |
| `npm run security:check` | is this installation ready for real students? Looks at the settings, folder rights, demo and admin accounts and backups, says how to fix each point, and changes nothing. Run it as the account that runs the server; it ends with 1 while something is left to fix |
| `npm run site-mode -- status\|real\|reset` | which data set the site uses, and when a demo was last put back and is put back next; go back to the real data; put the demo data back now |
| `npm run grant:confirm -- list` · `-- confirm <reference>` | protected rights waiting for a confirmation that nobody in the system can give any more |
| `npm run account-holds -- <command>` | the 24-hour pauses of protected rights: `status` (the default), `lift <ID or email>`, `lift-source <source>`, `lift-all`; add `--demo` for the demo data set, as in `npm run account-holds -- status --demo`. Stop the server before lifting |
| `npm run traffic -- status\|people\|list` | the record of visits, when `SCX_TRAFFIC_LOG_DAYS` is set: `status` (the default) says what is kept and whether anyone changed it; `people` lists visitors with the accounts and roles each browser used; `list` shows every request. `--from`, `--to`, `--ip`, `--account` and `--visitor` narrow it down, `--out <file.csv>` saves it for Excel. It changes nothing |
| `npm run uploads:organize` | move and encrypt files uploaded by older versions |
| `npm run keys:rotate -- status\|start\|run\|finish` | replace `SCX_FILES_KEY`, `SCX_2FA_KEY`, `SCX_RECORDS_KEY`, `SCX_ADMISSIONS_KEY` and `SCX_FORM_KEY` (`--kind files,2fa,records,admissions,form`, `--dry-run`, `--limit N`): `start` makes new keys and keeps the old ones as `*_PREVIOUS`, `run` seals everything again (stop and run again any time; the server may run in between), `finish` checks nothing needs the old keys and retires them to `retired-keys.txt` in the private folder. Stop the server for each step and back up the private folder after `start` and `finish`. `start --kind signing,audit` replaces `SCX_SIGNING_KEY` and `SCX_AUDIT_KEY` in one step, for good ([SECURITY.md](../SECURITY.md), section 5) |
| `npm run migrate:org-rbac` | move accounts of older versions to units and roles (`-- --dry-run` first) |
| `npm run forms` | write placeholder PDFs into `data/files/` (or `SCX_FORMS_DIR`) for the forms listed in the starting data (`data/seed.json` or `SCX_SEED_FILE`). The shipped `data/seed.json` lists none, so on a new installation it writes nothing. A file already there is kept; `npm run forms -- --force` writes it again |
| `npm run sample` · `npm run sample -- university` | the made-up sample university, kept apart in `data/sample/`; its pretend sign-in page |
| `npm run reset-demo` | delete your own json database file, with every account in it, so it is rebuilt from the starting data |
| `npm run demo:university` · `npm run sample:contacts` | for your own installation: a pretend university sign-in page; made-up faculty contacts |

`node scripts/demo-<system>.js [--dry]` adds sample data for one system to your database (start the server once
first so its tables exist; `--dry` lists it first, except in `demo-docgen.js`, which has no dry run). Never on a live
site.

### Developer tools

Not part of `npm run check`. The browser tools need a headless Chromium that is not a Scholaryx dependency: put
`playwright-core` and `@sparticuz/chromium` (and `axe-core` for the accessibility pass) in the `node_modules` of
any folder and name that folder in `SCX_PW_DIR`. Each tool starts its own server with the sample university.
The table sets `SCX_PW_DIR` the Unix way; in PowerShell run `$env:SCX_PW_DIR='<folder>'` first, then the
`node …` part.

| Tool | What it checks |
|---|---|
| `SCX_PW_DIR=<folder> node scripts/check-viewports.mjs` | every page at widths from 360 px to 8K and zoom from 25 % to 500 %: sideways scrolling, content past the window edge, cut-off text, fixed bars over the page, a landing page taller than one screen (`--help` lists the options, such as `--roles`, `--pages`, `--lang`, `--serve`) |
| `SCX_PW_DIR=<folder> node scripts/check-a11y.mjs` | axe-core on every page for every demo role and tab, a Tab walk for unreachable controls and traps, arrow keys on tabs and the keyboard in dialogs (`--role`, `--page`, `--lang th\|en`, `--json <file>`) |
| `SCX_PW_DIR=<folder> node scripts/e2e-browser.mjs [role …]` | signs each role in through the real sign-in form (two-step code included), opens every menu page and reports script errors and failed requests |
| `SCX_PW_DIR=<folder> node scripts/check-web-vitals.mjs` | LCP and CLS of every app page (with a sign-in that opens it) and the public pages, in Thai and English, on a slow phone (1.6 Mbps, 150 ms, processor 4 times slower) and a computer, with time to first byte, requests and bytes; fails above CLS 0.1 or on a word missing from a page's word list (`--page /a,/b`, `--main`, `--roles`, `--all-roles`, `--lang th\|en`, `--screen phone\|computer`, `--runs`, `--fast`, `--repeat`, `--json <file>`) |
| `SCX_PW_DIR=<folder> node scripts/readme-screenshots.js` | the README pictures again, from a test server with the data of the demo mode (`--out <folder>`, `--lang en\|th`, English unless `--lang th`; `SCX_PW_BROWSER` names a Chromium of your own) |
| `node scripts/checks/api-fuzz.js [--port <port>] [--seed <n>] [--deep]` | thousands of odd requests on every API route; reports any 5xx |
| `node scripts/load-test.js --help` | load test on PostgreSQL with a university-size data set, on databases of its own whose names contain `load` (`seed` empties them) |

## Systems

Admins switch systems on or off in **Admin → Systems**. A system that is off, or not set up yet, shows nothing
(no menu, page or button) and its addresses answer 404. `SCX_FEATURES_OFF` in `.env` keeps chosen systems off
whatever the back office says. "Needs" are systems that must be on first.

| Group | Key | System | Needs | Pages | What it does |
|---|---|---|---|---|---|
| Basics | `accounts` | Accounts (always on) |  | `/console#users`, `#org`, `#roles` | Accounts, roles, the organisation and profiles. |
| Basics | `signin` | Sign-in (always on) |  | `/login`, `/forgot`, `/reset`, `/invite` | Signing in with a password, invitations and "forgot password". |
| Basics | `admin` | Back office (always on) |  | `/console` | Settings, network limits, secrets and the change history. |
| Basics | `twoFactor` | Two-step sign-in (always on) |  | `/profile` | Codes from an authenticator app. |
| Basics | `workflow` | Approval steps (always on) |  | `/inbox`, `/console#flows` | The shared approval steps other systems use. |
| Basics | `imports` | Import and export (always on) |  | office pages | Spreadsheet import and export shared by other systems. |
| Basics | `passkey` | Passkeys |  | `/profile` | Signing in with a fingerprint or face. |
| Basics | `sso` | University account sign-in (off at first) |  | `/console#security` | Microsoft 365, Google Workspace or another OpenID Connect provider. |
| Basics | `avatars` | Profile pictures |  | `/profile` | People add their own picture. |
| Basics | `notifications` | Notifications |  | bell | The bell with what is new for each person. |
| Basics | `app` | Mobile app |  | — | Using the system from the Scholaryx mobile app. |
| Basics | `docgen` | Document templates (always on) |  | `/certificates`, `/console#templates` | Certificates and letters made from templates as PDF, with a code anyone can check. |
| Basics | `signInStats` | Sign-in history |  | `/sign-ins` | Each person sees when, how and from where their account was signed in to. |
| Basics | `dirSync` | Account directory sync (off at first) |  | `/console#dirsync` | Makes, updates and turns off accounts from chosen Microsoft 365 groups or Google Workspace groups and organisational units. |
| Registry | `academics` | Academic records |  | `/academics`, `/class-timetable`, `/teaching-timetables` | Terms and the academic calendar, courses, curricula, sections and who is enrolled in them. |
| Registry | `studentRecords` | Student records | `academics`, `workflow` | `/record` | Each student's record and photo; changes wait for approval. |
| Registry | `grades` | Grades | `academics`, `workflow` | `/grades`, `/grade-entry`, `/grade-office` | Scores, grade sheets with approval, GPA and transcripts. |
| Registry | `registration` | Course registration | `academics`, `workflow` | `/registration`, `/registration-office` | Students register, add, drop and withdraw courses with approval, seats, waitlists and class codes. |
| Registry | `examTimetable` | Exam timetable | `academics`, `workflow` | `/exam-office` | Midterm, final and make-up exam slots with rooms, seats and conflict checks, published after a second person approves. |
| Registry | `absences` | Leave and make-up exams | `academics`, `workflow` | `/absences` | Class leave acknowledged by the teachers, missed exams with make-up exams, and leave of absence for a term. |
| Registry | `graduation` | Graduation check | `grades`, `workflow` | `/graduation` | Curriculum rules, the graduation check of each student and graduation applications with approval. |
| Registry | `academicStanding` | Academic standing | `grades`, `workflow`, `graduation` | `/standing` | Probation, retirement and honours worked out each term and published after approval. |
| Registry | `competency` | Competency tests | `academics`, `workflow` | `/competency` | Test types, results entered or imported and published after approval, and result reports. |
| Registry | `classLists` | Class lists | `studentRecords` | `/class-lists` | Lists of students by campus, level, faculty, curriculum and year of admission, with spreadsheet and Word exports for staff. |
| Registry | `creditTransfer` | Credit transfer | `academics`, `workflow` | `/credit-transfer` | Students ask to transfer credits from courses taken elsewhere; accepted courses count in the graduation check after approval. |
| Registry | `thesis` | Thesis and projects | `academics`, `workflow` | `/thesis` | Topics, advisors and committees, examinations with their results, and the final file, each step with approval. |
| Registry | `integrity` | Academic integrity | `academics`, `workflow`, `studentRecords` | `/integrity` | Reports of cheating and plagiarism, the statement of the student, investigation and decision, seen only by those who must know. |
| Registry | `admissions` | Admissions (off at first) | `academics`, `workflow`, `studentRecords` | `/admissions-office`, `/apply/…` | Admission rounds, online applications from people outside the university, review by a committee, results, seat confirmation and enrolment as students. |
| Teaching | `timetable` | Class timetable | `academics` | `/console#timetable`, `/teacher#teaching` | Imported sections, enrolments and advisors; who teaches what. |
| Teaching | `attendance` | Class attendance | `academics` | `/attendance`, `/attend` | Students check in with a code that changes every 15 seconds; teachers correct marks and see who passes the absence limit. |
| Teaching | `assignments` | Assignments | `academics` | `/assignments` | Assignments with due dates, file submissions with safety checks, late work and scores that can go to the grade sheet. |
| Teaching | `evaluation` | Teaching evaluation | `academics`, `workflow` | `/evaluation`, `/evaluation-office` | Anonymous teaching evaluation near the end of term; a course's grade is shown after its evaluation is done. |
| Services | `requests` | Requests |  | `/request`, `/status`, `/staff` | Students ask for documents and send forms; staff handle them. |
| Services | `signatures` | Teacher signatures | `requests` | `/sign`, `/teacher` | Asking teachers to sign requests. |
| Services | `verify` | Document check | `requests` | `/verify` | Anyone checks a document the university issued. |
| Services | `documents` | Download list |  | `/hub`, `/staff` | The list of documents and forms to download. |
| Services | `announcements` | Announcements |  | `/announcements` | Announcements to everyone or to chosen groups, with read status and acknowledgement. |
| Services | `assistance` | Special assistance | `workflow`, `studentRecords` | `/assistance` | Students ask for exam and class arrangements such as extra time or a separate room; only the people who need to know see them. |
| Services | `advisors` | Advisors | `academics`, `studentRecords` | `/advisor`, `/advisees` | Advisors see their advisees, keep meeting notes, offer appointment times and get warnings about students at risk. |
| Services | `feedback` | Feedback |  | `/feedback-send`, `/feedback-office` | Students and staff send suggestions, with or without their name; the office answers and closes them. |
| Services | `issues` | Problem reports |  | `/issues`, `/issues-office` | Report building and IT problems with photos; the responsible unit takes them on, tracks them and closes them. |
| Services | `bookings` | Room and equipment booking | `workflow` | `/bookings`, `/bookings-office` | Book rooms and borrow equipment without double bookings, with approval by the person in charge when needed. |
| Services | `fees` | Fees and receipts | `academics`, `workflow` | `/fees`, `/fees-office` | Term invoices with PromptPay QR, payments recorded or imported by finance and confirmed by a second person, receipts with a check code, and the outstanding debt hold on registration. |
| Services | `scholarships` | Scholarships | `academics`, `workflow` | `/scholarships`, `/scholarships-office` | Scholarship calls, applications with documents, review by the advisor, a committee and finance, and awards that can reduce term fees. |
| Services | `activities` | Activities | `academics` | `/activities`, `/activities-office` | Activity listings, sign-up, check-in by scanning, activity hours and the activity transcript. |
| Services | `internships` | Internships | `academics`, `workflow` | `/internships`, `/internships-office`, `/intern-evaluate` | Companies and placements, applications with approval, weekly logs, and evaluation by the supervisor and the company mentor through a one-time link. |
| Administration and connections | `calendarFeeds` | Calendar links | `academics` | `/calendar-links` | Private links that put your classes, exams and dates into Google, Outlook or Apple calendars; you can stop a link at any time. |
| Administration and connections | `dataQuality` | Data quality |  | `/data-quality` | Lists what is missing or inconsistent — students without an advisor, sections without a teacher, terms without dates, content without English — with a link to fix each one. |
| Administration and connections | `systemHealth` | System health |  | `/system-health` | Disk space, the database, the mail queue, scheduled jobs and connections at a glance, with warnings. |
| Administration and connections | `execDashboard` | Executive dashboard | `academics` | `/dashboard` | Student numbers, grade distribution, retention and pending work for each unit, as totals only. |
| Administration and connections | `accessLog` | Personal data access log |  | `/access-log` | Records who opened whose personal data and when; everyone can see who viewed their own data. |
| Administration and connections | `privacy` | Privacy notice and consent | `workflow` | `/privacy`, `/privacy-office`, `/privacy-notice`, `/terms`, `/cookies` | The privacy notice people acknowledge, the terms of use and the cookie notice, optional consents they can give or withdraw, and privacy requests to the institution. |
| Administration and connections | `dataExport` | Download my data |  | `/privacy` | Everyone can download a copy of the data the system holds about them. |
| Administration and connections | `retention` | Data retention | `workflow` | `/privacy-office` | How long each kind of log and temporary data is kept, then deleted or made anonymous automatically, after a second person agrees. |
| Administration and connections | `statsExport` | Statistics export | `execDashboard` | `/stats-export` | Totals for central agencies from templates you set up, as CSV or Excel. |
| Administration and connections | `integrations` | Connections: API keys and webhooks (off at first) |  | `/integrations` | Other systems read chosen data with their own key and are told when things change. |
| Administration and connections | `backups` | Backups |  | `/backups` | Back up the database on a schedule and test that a backup can be restored, in a separate place. |
| Website | `website` | University website |  | `/edu/…`, `/site` | The university pages, news and units. |
| Website | `facultySites` | Faculty websites | `website` | `/edu/…` | Each faculty and unit with pages of its own. |
| Website | `messages` | Contact messages | `website` | `/contact`, `/qa`, `/feedback` | Contact, questions and answers, and feedback forms. |
| Website | `landing` | Front page |  | `/` | The public front page at /. |
| Website | `translator` | Translations (off at first) |  | `/console#translations` | Lists public content missing a language; with an AI key, drafts English for an admin to check. |

Each system that keeps data has optional database methods ("Optional: …" in `server/db/CONTRACT.md`); a custom
adapter without them simply has that system off. Admissions use their own adapter and database
(`server/db/ADMISSIONS_CONTRACT.md`).

Scheduled work (closing rounds and sessions, reminders, clean-ups, backups, the demo reset at night) runs inside
the server process, only while its system is on; nothing goes in cron. Each job's last run is kept in `jobs.json`
in the private folder and shown on System health.

## Site map and search engines

`/sitemap` is a page for visitors that lists the public pages that are on right now, in four groups: main
pages (the front page, the university home, `/news`, `/programs`, `/units`), contact (`/contact`, `/qa`,
`/feedback`), online services (`/privacy-notice`, `/terms` and `/cookies` once each is published for everyone,
`/apply` while admissions are on, listed publicly and a round is open, `/verify` while document checks are on)
and the published faculty and unit websites with their published pages. News posts are reached through `/news`.
It is there while the front page or the university pages are on, and opens at its address (no footer links to
it); with both off it is not found. Nothing behind sign-in is listed (not `/login`, `/console` or any app page).

`/sitemap.xml` (for search engines) lists the same public pages in every language, plus the university's posts
and `/login`, but leaves out pages that ask search engines not to index them (`/apply`). `/robots.txt` has an
`Allow:` line for each of them that is on, and never names the back office.

## The five main screens

| Code | Address | What it does |
|---|---|---|
| LGN | `/login` | Sign in with a student or staff ID, or email, or one button for fingerprint or face. A university-account button is there when that sign-in is on |
| HME | `/home` | Documents waiting for approval, announcements, up to four shortcuts |
| HUB | `/hub` | Document library: search, categories, most used, request button |
| REQ | `/request` | Forms: filter, download, submit with the filled-in file attached, usage count |
| STS | `/status` | Progress: sent → in progress → approved, needs-your-fix alert with the staff message, "fixed it, send again", attach more files, download issued documents |
| — | `/staff` | Staff work (staff and admin): review every request, start / approve / send back or reject with a message, attach the issued document; publish announcements; manage the document list and upload the real blank forms |
| — | `/console` | Admin back office (see below) |

The codes are for developers only. On screen, every label is written in plain words.
English (the default) and Thai are included. To add a language, copy `public/i18n/en.json`
to `public/i18n/<code>.json`, translate it, and add the language to `LANGUAGES` in `server/lib/languages.js` and to
`BUILT_IN` in `public/js/core/i18n.js`.

Menus: on windows 960 px wide or more the side menu is a short list of categories (the role's home page and
announcements as direct links, every other category opening its own list with a Back button). Narrower windows
(phones and tablets) show the signed-in pages as a phone app: an app bar with the page title and the bell, a
bottom bar with four main places of the person's role and **More**, a sheet with the rest of the menu, the
back-office sections, the language switch and the published policies. Menu items and their categories are in
`public/js/core/menus.js`; the shared layout rules are in [docs/UI_STANDARD.md](../docs/UI_STANDARD.md).

## Accounts

There is no self sign-up. The university issues accounts, the same way it issues email addresses and
passwords: import them in **Admin → Users** (CSV or Excel), keep them in step with Microsoft 365 or Google
Workspace groups (**Admin → Directory sync**), connect your existing user table through a database adapter, or
add them one by one in the back office. The university sign-in (SSO) only opens accounts that already exist and are
turned on; anyone else is told to contact an administrator.

Admins manage accounts in **Admin → Users**: add an account (with email set up, the person
gets an invitation email with a single-use link to set their own password, valid for 7 days, and "Resend
invitation" sends a new one while no password is set, ending the old link at once; without email, or with
the invitation switched off, a temporary password is shown once and must be changed at first sign-in), change name, email, faculty and role, choose which
faculties a staff member handles, turn an account off or on, reset a password (with email set up the person
gets a single-use link, valid for 24 hours, and the administrator sees no password; without email a temporary password is shown once and works
for 7 days),
and **Sign out everywhere** (after entering their own password again) to end every session of that person.
Everyone can change their own password in **My account**. Passwords need at least 10 characters (12 for the admin made
with `npm run create-admin`), may not be a common one, and may not contain the student number or email name.

### Who may do what

All rules live in one file, `server/lib/access.js`; every page and API call is checked there. The table below is
the document request system. Every other system has its own rights, listed in **Admin → Roles**: a role is a set
of rights, given to a person over a unit of the organisation (university > campus > faculty > department >
program) and checked by `can()`. Some rights are protected: they need a confirmation by someone who already holds
them (see SECURITY.md).

| | Student | Teacher | Staff (chosen faculties) | Staff (all faculties) | Admin |
|---|:-:|:-:|:-:|:-:|:-:|
| Ask for student documents (categories academic records, registration, graduation, fees and scholarships) | ✔ | – | – | – | – |
| Send general requests, follow **own** requests, download blank forms | ✔ | ✔ | ✔ | ✔ | ✔ |
| Sign requests they were asked to sign (and see only those) | – | ✔ | – | – | – |
| See and handle students' requests and files | – | – | only their faculties | ✔ | – |
| Handle **their own** request | – | – | – | – | – |
| Announcements and the document list | – | – | – | ✔ | – |
| Settings, accounts, secrets, change history | – | – | – | – | ✔ |

- Admins do not do staff work, so the person who changes settings and accounts is not the person
  who approves documents. To allow it anyway, set `roles.adminCanHandleRequests: true` in your own `app.json`
  (see [Make it yours](#make-it-yours)) and restart.
- Requests outside a staff member's faculties answer "not found", as if they did not exist.
- Nobody can change their own role or turn themselves off, and the last working admin cannot be removed.
- Turning an account off, changing its role or faculties, or setting a new password signs that person
  out everywhere at once. Turned-off accounts cannot sign in by password, university account or fingerprint.
- Every account change, and every refused attempt at a staff or admin action, is in the change history.

## Request lifecycle and attached files

```
student submits (+ filled-in form) ─► staff: start ─► staff: attach issued document ─► staff: approve ─► student downloads
                      ▲                    │
                      └─ student fixes it ◄┴─ staff: send back with a message
```

Staff can also reject a request with a message, and a student can cancel one.

Each kind of upload accepts only what it needs. Anything else is refused:

| Upload | Accepted | Limit |
|---|---|---|
| Student's filled-in form or supporting document | PDF, or a photo (sent as WebP) | 10 MB, 5 files per request |
| Document the university issues (staff) | PDF | 10 MB, 5 files per request |
| Blank form for students to download (staff) | PDF or Word (.docx) | 10 MB |
| Profile picture | Photo, cropped square and sent as WebP | 512 × 512 sent, 2 MB, at most 1024 × 1024 |

A student may attach at most 200 MB in 24 hours to requests that are not approved yet (`SCX_UPLOAD_QUOTA_MB`,
`SCX_UPLOAD_QUOTA_HOURS`). What one person keeps in all places together (requests, credit transfer, theses,
integrity cases, assignments and the others) is limited to 5 GB (`SCX_UPLOAD_TOTAL_MB`) and 5,000 files (`SCX_UPLOAD_TOTAL_FILES`).

Photos (JPEG, PNG, WebP, iPhone HEIC) are converted to WebP **in the browser** before sending. Drawing the
photo again keeps only the pixels, so location, camera details and anything hidden in the file are left
behind, and the original photo never reaches the server. The server accepts pictures only as WebP.

The server checks every file by its content, never its name (`server/lib/file-checks/`):

- **WebP:** one still picture only. Animation, colour profiles, EXIF/XMP data, unknown parts and anything
  glued after the picture are refused.
- **PDF:** scripts, launching programs, files hidden inside, media, XFA forms, sending data elsewhere,
  password locks and anything glued after the end are refused. Packed object streams are unpacked and checked.
  Stream data is recognised only after a complete object, so the word `stream` in a comment or a text does
  not switch the checks off; a stream whose object is unclear is refused.
- **Word:** macros, embedded objects, ActiveX, links that fetch from the internet or another computer
  (remote templates, `\server` paths), DDE and INCLUDE field codes, DOCTYPE, zip bombs, odd paths and
  anything glued before or after the zip are refused. Every XML part must be valid UTF-8 or UTF-16 and may
  not declare another encoding (the sheets of an imported Excel file too).

These checks do not look for known viruses. To add that, run ClamAV and set `SCX_CLAMAV`
([SECURITY.md, section 3](../SECURITY.md#3-uploaded-files)).

Files are stored outside `public/`, in one folder per person (their account number), under random
names, with a SHA-256 fingerprint:

```
data/uploads/
  64000001/
    profile/<random>.webp                 the profile picture (only ever the current one)
    record-photo/<random>.webp            the photo of the student record
    requests/SCX-1A2B3C4D/<random>.pdf    files of one request: sent by the student, issued by staff
```

Changing or removing the profile picture deletes the old file at once, and the profile folder is then
emptied of anything else. Files uploaded before this layout are moved with `npm run uploads:organize`
(stop the server first; the server warns at start while any are left).
A file that changed on disk after upload is not sent. Downloads are attachments with a sandbox policy,
`nosniff` and `Cross-Origin-Resource-Policy: same-origin`. Blank forms are checked the same way before
they are first sent and again whenever they change on disk.
When a student cancels a request, the files they sent to it are deleted from the folder; the records stay, so
the upload limit still counts them, and downloading one gives "not found". Files of requests cancelled before
this rule are deleted at the next start (and by `npm run uploads:organize`).
The files of a request can be downloaded by the student who made it, by staff who handle requests of that
student's faculty, and by a teacher asked to sign it (only the student's own files, not the issued documents).
Anyone else gets "not found". Folders:
`data/uploads` for attachments and profile pictures (`SCX_UPLOAD_DIR`) and `data/files` for blank forms (`SCX_FORMS_DIR`).

PNG and JPEG files attached before this rule stay downloadable; new ones are refused.

## Class timetable

Admins import the timetable from the registration system in **Admin → Timetable**,
as CSV files (UTF-8; samples at `/templates/*.csv`):

| File | Columns |
|---|---|
| Courses and sections (per term) | `course_code,course_name,faculty,section,teacher_ids,day,start,end,room` (one line per class meeting; `teacher_ids` are account numbers separated by `;`; day `Mon`–`Sun`, 1–7, or the one- or two-letter Thai day abbreviations) |
| Enrollments (per term) | `student_id,course_code,section` |
| Advisors | `student_id,advisor_id` |

A file with any wrong line imports nothing and lists each line with the problem (unknown teacher or
student, wrong time or day, a section listed with different teachers, a student in two sections of
one course…). A file of sections or enrollments replaces the whole term: the page shows what would be
added and removed, and saves after you confirm. A section with records of its own, such as exams or
attendance, cannot be taken away. Class time clashes are imported but listed as warnings. The latest imported term is used
unless the admin picks one. Students see their classes and advisor in **My account**; teachers see the
sections they teach. A university can also provide this data directly from its own database through
the adapter (see `server/db/CONTRACT.md`).

Teacher accounts keep the faculties they teach in and their department; the courses they teach come
from the timetable, so nothing is typed twice. Adding a teacher with the same name as another
(titles such as Lecturer, Dr. or Asst. Prof., in English or as Thai abbreviations, ignored) asks the admin to confirm it is a different person.

## Asking a teacher to sign

A student can ask a teacher to sign a request, when submitting the form or later on the tracking page,
but **only a related teacher**: their advisor, or a teacher of a section they are enrolled in this term
(the pop-up lists exactly these, grouped by course). Staff of that faculty can ask the same teachers, or
any other teacher with a written reason that is kept on record. Up to 5 teachers per request.

- The link is checked again when the teacher signs: a teacher who is no longer the advisor or no longer
  teaches that section cannot sign (they can still decline).
- In the document list, staff can mark a document as needing the **advisor** and/or a **course teacher**.
  Staff cannot approve such a request until a teacher with that link has signed.

- **Only the teacher asked sees it.** Teachers have the **Documents to sign** page (`/sign`,
  also from the teacher home page). Any other teacher gets "not found", even for the files.
- The teacher presses **Agree and sign** or **Do not agree** (a reason is required). The answer records
  the name, the time and the SHA-256 fingerprints of the student's files at that moment, and is sealed
  with a key kept in the private secrets (`SCX_SIGNING_KEY`, made on first start). Back it up with the
  other secrets: without it, older signatures show as not valid.
- **Staff cannot approve** until every teacher asked has signed the files as they are now. If the student
  changes files afterwards, or the record was edited, the screens say so and the teacher must sign again.
- Answers are never deleted. Asking the same teacher again adds a new entry; the latest one counts.
- This is an approval record inside Scholaryx, not a signature stamped into the PDF.

## Notifications on the phone and Add to my calendar

- **Notifications (Android app).** Each person turns them on under **My account → Notifications on this phone**. The app
  then asks your server for new notices about every 15 minutes, without Firebase or any other service. It needs the
  Mobile app and Notifications systems and app 1.3.0 or newer, and a demo site does not offer it. Details:
  [app/README.md](../app/README.md#notifications-on-the-phone-android).
- **Add to my calendar.** With Calendar links on, this button puts dates into the calendar of the phone or computer
  once, as a file: classes and exams from the timetable on **My account** and on the teacher page, or the parts chosen
  on the Calendar links page. It does not change later; a calendar link on the same page stays up to date.

## Rate limits

Defaults in `config/app.json` → `security.rateLimits`. The numbers can be changed in **Admin back office →
Security → Networks and limits** and apply at once; the time windows need a restart. Over a limit the server
answers 429 with `Retry-After`, and the screen says how long to wait.

**Time between steps.** A step that sends something for good (a registration, a booking, a payment, a request with an
approval, a grade sheet, a decision) starts at the earliest half a second after the last request of the same person in the
same system. Nobody is refused for being quick: the server waits for the rest of the time. A program that sends many of
them at once gets them done one after the other, and 429 when more than three are waiting. Change it with
`security.minStepMs` (0 = off). Each server process counts for itself.

**Allowed networks.** On the same page, list your campus addresses (one address such as `198.51.100.7`, or a
range such as `203.0.113.0/24`; IPv6 too). Listed addresses get their own per-address limits, because a whole
campus may reach the internet through one address. The switch **Administration only from listed
addresses** makes every `/api/admin/` call, and every other call by an admin account (university pages,
faculty sites, adding a passkey…), answer 403 from anywhere else (logged in the change history); an admin there
can still sign out. Staff, teachers and students are not affected. It
cannot be turned on unless your own address is listed. If you lock yourself out, set
`network.adminOnlyFromAllowlist` to `false` in the private `settings.json` and restart.

**Behind a proxy** (`server.trustProxy`, or `SCX_TRUST_PROXY` in `.env`), so a visitor cannot pretend to be
on the list or share one address with everyone:

| Setting | The visitor's address |
|---|---|
| `false` (default) | the computer that connects; headers are never read |
| `true` | the entry `trustProxyHops` (`SCX_TRUST_PROXY_HOPS`, default 1) from the end of `X-Forwarded-For`: 1 = the last, the one your proxy added; 2 when two of your proxies each add one |
| `"cloudflare"` | `CF-Connecting-IP` (Cloudflare Tunnel → web server → Scholaryx), believed only when the connection comes from this computer or from `server.trustedProxies` |

Use `cloudflare` behind Cloudflare Tunnel: with `true` the last entry is often the web server on this computer
(`127.0.0.1`), so every visitor would share one address and one person could block everyone's sign-in.

| Limit | Default | Counted per |
|---|---|---|
| Any API call, signed in | 300 a minute | account |
| Any API call, signed out | 600 a minute | address (raise it if a whole campus shares one address) |
| File uploads | 60 in 10 minutes | account |
| File downloads | 300 in 10 minutes | account |
| Profile picture changes | 20 an hour | account |
| "Forgot password" requests | 10 an hour, for any account (an account gets at most 3 emails an hour asked for from one address, 6 in all) | address |
| Messages from `/contact`, `/qa` and `/feedback` | 5 in 10 minutes | address |
| Wrong passwords | 10 per account, 100 per address in 15 minutes | account and address |
| Wrong passwords for one account, from all addresses | 20 in 15 minutes, then a wait of 5 minutes that doubles each time (up to 60) | account |
| Invitation emails | 3 an hour to one account, 100 an hour from one admin | account and admin |

IPv6 addresses count per /64 (one home line owns a whole /64); the allowlist and the change history keep the
exact address. While an account waits (`security.loginAccountLock`), only addresses that signed in to it
before may try its password, so a stranger cannot shut the student out; passkeys and the university sign-in
still work, and each lock is in the change history. When email is on, the owner gets one email when the
account first starts waiting (not again while the waits keep doubling), and one when someone with the right
password enters many wrong two-step codes; never for a name that is not an account.

The wait of each account and the addresses it signed in from are saved in `login-locks.json` in the private
folder, so a restart does not end them. With PostgreSQL they are kept in the database instead (`scx_attempts`),
with the other counts of wrong passwords, two-step codes and admissions codes, and every server process shares
them and the sign-ins under way (`scx_signin_steps`). The remaining limits are kept in memory: they reset when the server restarts and each process counts its
own. Behind a proxy, set `server.trustProxy` (above)
so addresses are real.

## Admin back office (`/console`)

Admins open it from **My account → Administration**. Everything there applies at once, with no code
changes and no restart:

The tabs: Overview, Users, Organization, Roles, Approval flows, Timetable, Front page, Translations, Document
templates, Security, Systems, Directory sync, Record lists and History. Each shows only for the rights it needs.

- **Site address:** the public https address. It is used for the return address and security checks.
- **University account sign-in:** pick Microsoft 365, Google Workspace or another OpenID Connect system,
  then paste the values from the university IT team. **Test connection** checks them, and the page
  shows the exact *Redirect URI* to give back to IT.
- **Other sign-in options:** fingerprint/face on or off.
- **Secrets (environment):** mail, the university sign-in secret, the bot check and the translation key. Values are
  write-only; database addresses and keys go in `secrets.env` or `.env` by hand.
- **Networks and limits:** campus addresses with their own limits, the back-office lock, and every
  limit number (see Rate limits).
- **Change history:** who changed what and when. Secret values are never written there.

### Where settings and secrets live

Outside the website, in a private folder next to `web/`:

```
scholaryx-private/        (move it with the SCX_PRIVATE_DIR environment variable)
  secrets.env             secrets loaded at start-up: mail, the university sign-in secret, the bot check,
                          the server's keys and database addresses (other names are ignored with a warning;
                          switches such as SCX_TRUST_PROXY go in .env)
  config/                 your own app.json, branding.json and database.json (only the values you change)
  settings.json           what the back office changed, layered over app.json
  admin-audit.log         change history (hash chain sealed with SCX_AUDIT_KEY: edited or removed lines are detected;
                          at 20 MB it becomes admin-audit.<time>.log and a new file carries the chain on)
  admin-audit.head        sealed note of the history's last line, so a cut end shows too
  sessions.json           open sessions, as hashes of the tokens
  login-locks.json        each account's wrong-password count and wait, and the addresses it signed in from
                          (json database only; PostgreSQL keeps them in scx_attempts)
  jobs.json               when each scheduled job last ran
  traffic/, traffic.key   the record of visits, one file a day with every line sealed, and the key that seals it
                          (only with SCX_TRAFFIC_LOG_DAYS; site mode and the reset of a demo leave both alone)
  site-mode.json          which data set the site uses (real or demo)
  demo/                   the demo data set's own private folder (only once site mode was used)
  …                       other notes the server keeps, such as mail not sent yet and password-reset links
```

`secrets.env` also holds the keys the server makes at the first start: `SCX_FILES_KEY` (uploaded files),
`SCX_2FA_KEY` (authenticator secrets), `SCX_SIGNING_KEY` (teacher signatures), `SCX_AUDIT_KEY` (seals
the change history, with `admin-audit.head`), `SCX_RECORDS_KEY` (student records, advisor notes and other systems'
files) and `SCX_FORM_KEY` (contact forms, made when first used). Two keys are never made for you and go there by
hand: `SCX_ADMISSIONS_KEY` and `SCX_BACKUP_KEY`. **Back up this folder
together with the database, `data/uploads`, `data/files` and `data/site`** (or the folders named in
`SCX_UPLOAD_DIR`, `SCX_FORMS_DIR` and `SCX_SITE_DIR`), `.env` and your logo in `public/assets/`. Without these keys, the files and signatures cannot be
read or checked.

It is never served (only `public/` is). By default it is `scholaryx-private/` at the top of the checkout, next
to `web/`: git ignores it, so it is never committed, but deleting the checkout deletes it too. In production set
`SCX_PRIVATE_DIR` to a folder outside the checkout. A secret set in the environment or in `.env` always wins
over `secrets.env`, and the back office shows it as "set on the server".

At every start the server makes this folder, the folder of the json database (`data`, while you use it) and the
upload folder (`data/uploads` or `SCX_UPLOAD_DIR`) readable by its own account only: on Windows an access list
for that account, SYSTEM and Administrators (icacls), on Linux 0700 folders and 0600 files. Only the top folder
is checked each time, so starting stays quick; an open one is closed once, with everything in it, and what is
saved there later stays closed. If that fails, a `[private]` warning is printed and the server starts anyway:
then set the rights yourself (SECURITY.md, "Folder rights").

## Sign in with the university account

Standard OpenID Connect (authorization code + PKCE). It works with Microsoft Entra ID (Microsoft 365),
Google Workspace, Keycloak and others. Nothing to install. The server checks the token signature, issuer,
audience, expiry and a one-time nonce, and binds each sign-in to the browser that started it.
People are matched to existing accounts by email or student number. Matching by student number joins only
student accounts by itself: a teacher, staff or admin account is joined when its owner, signed in with its
password, then signs in with the university account. An account holding any admin right is joined only that
way, also when it is found by email.

When an account that was used before is joined by itself, its pages with personal data stay closed for 24 hours, in
case someone else did it. Every page says until when. There is no pause when the person first signs in as before
and presses **Link university account** under **My account**, nor for an account that never had a password.

What to ask the IT team for: **Tenant ID** (Microsoft only), **Client ID**, **Client Secret**, and to
register the **Redirect URI** shown in the back office. `scripts/lib/mock-oidc.js` is a fake provider
used by the tests.

## Sign in with fingerprint or face

Passkeys (WebAuthn), built in with no extra packages:

1. The student signs in with a password, opens **My account**, and presses **Enable on this device**.
2. From then on, one button on the sign-in screen does it. The device picks fingerprint, face or its unlock PIN.

Only the public key is stored, so the server never sees a fingerprint or face. Every sign-in is checked
for the right website, a fresh one-time challenge, a real fingerprint/face check and a valid signature.
For live use, `SCX_PUBLIC_URL` is all it needs: the domain and the allowed address are taken from it. Set
`auth.passkey.rpId` and `auth.passkey.origins` in your `app.json` only to use others, for example the parent domain.
Changing the domain (or `rpId`) later stops existing passkeys from working.

## Two-step sign-in

A 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator and others;
standard TOTP, RFC 6238), with no extra packages:

1. Open **My account → Two-step verification**, press **Set up**, and scan the QR code (or type the key shown).
2. Type the first code from the app. The page then shows 10 backup codes once. Each works one time only,
   for when the phone is not at hand.
3. From then on, signing in with a password (or the university account) asks for a code. Signing in with
   fingerprint or face does not, because that already proves two things.

- **Required for admins, staff and teachers** (`security.twoFactor.requiredRoles` in `app.json`), and by default for the
  roles with protected rights, such as registrar, finance, dean and head of department (**Admin → Roles**). Until it is
  set up, those accounts can only open the account page, where they are led to set it up. A list you set in the `app.json`
  of the private folder is kept as it is.
- **Students choose**, unless **Admin → Security → Every account must use two-step verification** is on.
- A code works once only, 5 wrong codes start the sign-in again from the password, and wrong codes are
  written to the change history with the address.
- Lost phone: an admin presses **Reset two-step verification** on the account in **Admin → Users**. The person is
  signed out everywhere and sets it up again at the next sign-in. Nobody can clear their own.
- `security.twoFactor.trustSso: true` skips the code after the university sign-in, only when the university's answer says that a
  second step was used there: `amr` holds `mfa`, or `amr`, `acr` or `acrs` holds a value listed in `ssoTwoStepValues`. When the
  answer says nothing, the university sign-in counts as one step and the code is asked for.

### Other protections for staff and admins

- **Sign out when not used:** after 30 minutes without use for admins and staff and 60 for teachers (`session.idleMinutes`), the next action goes
  back to the sign-in page, which says why.
- **Sign out of all other devices:** a button on **My account** ends every other session of that account.
- **File access record:** each time someone opens a file that is not their own (staff, teachers), the
  change history records who, which file and from which address.
- **Change history that shows tampering:** each line carries a hash of itself and of the line before it.
  The admin page checks the whole history and says whether it is complete or which line was changed.
- **Uploaded files are encrypted** on disk (AES-256-GCM). The keys `SCX_FILES_KEY` and `SCX_RECORDS_KEY` are made at
  the first start and kept in the private folder, not next to the files
  ([which key opens which files](../docs/UPDATING.md#what-is-the-system-and-what-is-yours)). Files stored before encryption still open;
  `npm run uploads:organize` encrypts them in place.

## Make it yours

The files in `config/` are the defaults and come with each update, so leave them as they are. Your own values go in
these places, each one winning over those before it:

1. `config/` in the private folder (`../scholaryx-private/config/app.json`, `branding.json`, `database.json`):
   the same keys as in `config/`, only the values you change. Objects are merged key by key; a list replaces the
   default list. Restart after editing.
2. `../.env` (or `web/.env`) and real environment variables, for the settings named in `../.env.example`. They win
   over both `config/` folders.
3. The admin back office (`/console`), which saves to `settings.json` in the private folder and applies at once.
   A secret set in the environment or `.env`, and the locks `SCX_FEATURES_OFF` and `SCX_SITE_MODE_LOCK`, still
   win over it.

| What | Where |
|---|---|
| Name, logo, colors, support email | `../.env` (`SCX_APP_NAME`, `SCX_LOGO`, `SCX_PRIMARY_COLOR` …); the rest of the look in your `branding.json` |
| Site address, port | `../.env` (`SCX_PUBLIC_URL`, `PORT`) |
| University sign-in, accounts, networks and limits | the admin back office (`/console`) |
| Session length, two-step roles, staff work by admins and other details | your `app.json`; restart after editing |
| Database | `../.env` (`SCX_DB_ADAPTER`, `SCX_DB_URL`); your own adapter: `server/db/CONTRACT.md` |
| Your real forms | Staff upload them in `/staff` (document list). They are kept in `data/files/` (or `SCX_FORMS_DIR`), which is empty in a new installation |

The private folder and `.env` are not touched by updates (see `../docs/UPDATING.md`).

Colors become CSS variables through `/brand.css`, so no stylesheet needs editing.

## Connect your own database

The server never talks to a database directly. It calls one adapter.

- `json`: built in and needs no setup. One server process, small data. Good for trying it out.
- `postgres`: `npm ci` (brings the `pg` driver), set `SCX_DB_ADAPTER=postgres` and `SCX_DB_URL` in
  `.env`, run `npm run db:postgres` (add `-- --demo` for sample data, never on a live system), then
  `npm run create-admin`. Every check also runs against PostgreSQL with `npm run check:postgres`, on a
  separate database whose name ends in `_test` (`SCX_DB_TEST_URL`; it is wiped each run), and admissions on one
  ending in `_admissions_test` (`SCX_ADMISSIONS_DB_TEST_URL`).
- Admissions: a second database in `SCX_ADMISSIONS_DB_URL` (PostgreSQL; never the main or the demo database) or
  `admissions.json` next to the main json file (`SCX_ADMISSIONS_JSON_FILE`), plus `SCX_ADMISSIONS_KEY`. Its tables
  are `server/db/schema.admissions.postgres.sql`, made at start like the main ones.
- Your own: set `SCX_DB_ADAPTER=./adapters/my-university.js` (a path from `web/`). The methods it must
  have are listed in `server/db/CONTRACT.md`. The server checks they all exist at startup.

## Folder map

```
config/          default settings (branding, app, database); your own values go elsewhere (see Make it yours)
server/          Node HTTP server, no framework
  api/           one file per area or system
  db/            adapter loader, json + postgres adapters, contract, SQL schema
  lib/           sessions, passwords, permissions, security headers, jobs, one folder per system
views/           one HTML file per screen
public/
  assets/        logo, icons, fonts
  templates/     sample CSV files of the class timetable
  css/base/      reset, tokens, app frame
  css/components buttons, fields, chips, cards, toasts
  css/pages/     one stylesheet per screen
  js/core/       api, language, branding, menu, start-up
  js/components/ document card, request button, language switch
  js/pages/      one script per screen
  i18n/          th.json, en.json
data/            seed data, Thai addresses (geo/), blank forms (empty at first), uploads, site pages (db.json is created at first start)
scripts/         setup, PostgreSQL tools (db:*), create-admin, demo data, developer tools
  checks/        the automated checks, one file per area
  fixtures/      the made-up sample university
```

Each screen loads only the styles and scripts it needs.

## Not built yet

- Fingerprint or face sign-in, Google sign-in and phone notifications inside the iOS app, which has not been built or run
  on a device yet (see [app/README.md](../app/README.md)). The Android app has all three (both ways to sign in once
  `SCX_ANDROID_APP` is set), and the web browser has both ways to sign in
- Signatures stamped into the PDF (teacher signatures are approval records inside Scholaryx)
- A payment gateway (fees are paid outside Scholaryx, then recorded or imported by finance)
- SMS messages when a request changes (email notices work once email is set up, and the Android app has its own
  notifications)

## Before going live

Read [SECURITY.md](../SECURITY.md). Whoever installs Scholaryx is fully
responsible for the security of their server and data.

What the system keeps about people, where and for how long is listed in
[docs/DATA-INVENTORY.md](../docs/DATA-INVENTORY.md). A request to see one's own data, sent on `/privacy`, is due within
30 days whatever the privacy office sets.

## Contributing

The public project does not accept pull requests at the moment. Send ideas and bug reports by email.
See [CONTRIBUTING.md](../CONTRIBUTING.md).
