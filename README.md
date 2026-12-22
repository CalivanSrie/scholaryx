<div align="center">

# 🎓 Scholaryx (SCX) 📜

**Students request documents, send forms and follow every step online. Staff approve, teachers sign.**

[![CI](https://github.com/CalivanSrie/scholaryx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CalivanSrie/scholaryx/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/CalivanSrie/scholaryx?label=release&color=blue)](https://github.com/CalivanSrie/scholaryx/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/node.js-24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![PostgreSQL](https://img.shields.io/badge/database-PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Capacitor 9](https://img.shields.io/badge/mobile-Capacitor%209-119EFF?logo=capacitor&logoColor=white)](https://capacitorjs.com)
[![Languages: English | Thai](https://img.shields.io/badge/languages-English%20%7C%20Thai-orange)](#-for-everyone)

📄 📝 ✍&#xFE0E; ✅ 🏛&#xFE0E; 📅 💳 🎓

**[🌐 Open the live demo](https://edu.arkadianhaus.com)** · **[🚀 Run it on your computer](#-quick-start)**

[What it does](#-what-it-does) · [Features](#-features) · [Quick start](#-quick-start) · [Make it yours](#%EF%B8%8F-make-it-yours) · [Configuration](#%EF%B8%8F-configuration) · [Security](#-security) · [License](#-license)

</div>

**A free, open-source system for universities.** It started as a paperless document system (students request
documents, send forms with their files and follow each request online; staff approve them and teachers sign them)
and now also covers student records, grades, registration, teaching, student services, admissions and the
university website. Each part is a system an admin switches on or off. It works in any web browser and as a mobile
app for Android and iOS, all from one codebase.

The name is pronounced *schol-ar-yx*: **Scholar** + **Matrix**.

| Sign in | Home | Document library | Request forms | Request tracking |
|:-:|:-:|:-:|:-:|:-:|
| <img src="docs/screenshots/1-login.png" width="160" alt="Sign-in screen"> | <img src="docs/screenshots/2-home.png" width="160" alt="Home screen"> | <img src="docs/screenshots/3-hub.png" width="160" alt="Document library"> | <img src="docs/screenshots/4-request.png" width="160" alt="Request forms"> | <img src="docs/screenshots/5-status.png" width="160" alt="Request tracking"> |

> [!WARNING]
> **This is a starting point to adapt, not a finished service.** It starts empty: no accounts, documents or
> announcements, only what you set up. Before real students use it, work through [SECURITY.md](SECURITY.md).
> Whoever installs Scholaryx is fully responsible for their server and their students' data. The software comes
> with no warranty (see [LICENSE](LICENSE)).

## ✨ What it does

Admins switch each optional system on or off in **Admin → Systems** (accounts, sign-in, two-step sign-in, the back
office, approval steps, import and export, and document templates are always on). A system that is off, or not
set up yet, shows nothing at all: no menu, page or button. The systems, by their group on that page:

- **Basics:** accounts, roles and the organisation structure; sign-in by password, passkey (fingerprint or face)
  or the university account (Microsoft 365, Google Workspace or any OpenID Connect system); two-step sign-in; the
  back office; shared approval steps; import and export; document templates with a check code; profile pictures;
  notifications; sign-in history; account directory sync; the mobile app
- **Registry:** academic records (terms, courses, curricula, sections), student records, grades and transcripts,
  course registration, exam timetable, leave and make-up exams, graduation check, academic standing, competency
  tests, class lists, credit transfer, thesis and projects, academic integrity, admissions
- **Teaching:** class timetable, class attendance (QR check-in), assignments, teaching evaluation
- **Services:** document requests, teacher signatures, document check (`/verify`), the download list,
  announcements, special assistance, advisors, feedback, problem reports, room and equipment booking, fees and
  receipts, scholarships, activities, internships
- **Administration and connections:** calendar links, data quality, system health, executive dashboard, personal
  data access log, privacy notice, terms of use and cookie notice, consent, download my data, data retention,
  statistics export, API keys and webhooks, backups
- **Website:** the public front page, the university website (`/edu/`), faculty websites, contact messages,
  translations

The full list with the pages of each system is in [web/README.md](web/README.md#systems).

## 🧩 Features

### 📄 Documents and requests

- **Students** download forms, send them with PDF files or photos, follow each step, fix and resend what staff send
  back, and download the documents the university issues
- **Staff** check, approve or send back requests, only for the faculties they look after
- **Teachers** sign the requests they were asked to sign; each signature is sealed together with the files as they were
- **Approval steps** are shared by every system: hand-over while someone is away, reminders, and late approvals
  passed up to the next level
- **Issued documents** carry a check code that anyone can look up at `/verify`

### 🗂️ Student records and grades

- **Student records** whose changes wait for approval
- **Grade sheets** entered by the teacher, reviewed by the department and approved by the registrar before they are
  published
- **After publication** students can ask for a grade review within a set time, and teachers can request a change
- **Transcripts** as an unofficial PDF at once, or an official copy with a check code
- **Students see** their GPA per term and overall, and can try out grades and a target GPAX

### 🏛️ Registry

- **Course registration** with approval, seat limits, waiting lists and class codes
- **Exam timetable** with rooms, seats and conflict checks, published after a second person approves
- **Graduation check** against the curriculum rules, academic standing and competency tests
- **Leave, credit transfer, thesis and academic integrity cases**, each step with approval

### 🎯 Admissions

- **Rounds** are kept in a database of their own, apart from student data
- **Applicants** apply online and sign in with a code sent by email, with no password
- **A committee** reviews and scores applications; results are announced, seats confirmed and applicants enrolled as
  students
- **Applicants' details and documents** are sealed with a separate key

### 🧑‍🏫 Teaching and student services

- **Attendance** by a check-in code that changes every 15 seconds
- **Assignments** with due dates and file checks; scores can go to the grade sheet
- **Teaching evaluation** is anonymous, and a course's grade is shown after its evaluation is done
- **Fees** with PromptPay QR invoices; payments are confirmed by a second person
- **Advisors, scholarships, activities, internships, bookings, problem reports and feedback**, each with its own pages

### 🏢 Administration and privacy

- **Units and roles** follow the structure of the university, with rights given per unit
- **Accounts** by invitation, by import, or synced from Microsoft 365 or Google Workspace
- **System health** shows disk space, the database, the mail queue and every scheduled job
- **Backups** run on a schedule, can be encrypted, and can be tested by a trial restore
- **Privacy tools** cover the privacy notice, consent, "download my data", retention periods and a log of who opened
  whose data
- **Other university systems** connect with read-only API keys and webhooks

### 🌐 For everyone

- **English and Thai** on every page. English is the default; anyone can switch to Thai, and an admin can make Thai
  the default in **Admin → Systems → Languages**
- **Every screen size** from a 360 px phone to 8K, at browser zoom from 25% to 500%
- **On phones and tablets** the signed-in pages work like a phone app, with a bottom bar and a **More** sheet
- **The mobile app** is a Capacitor shell that shows the same web pages (see [app/README.md](app/README.md))
- **No outside requests** for fonts or scripts: the site serves its own

## 🚀 Quick start

You need **[Node.js](https://nodejs.org) 24 or newer** (26 recommended). To try Scholaryx there is nothing else to
install.

### 📦 Start your own empty installation

1. Download this project: on GitHub, open **[Releases](https://github.com/CalivanSrie/scholaryx/releases)** and
   download **Source code (zip)**, then unzip it. You can also clone the repository with Git.
2. Open a terminal in the project folder, create the first admin account, then start the server:

   ```bash
   cd web
   npm run create-admin      # asks for an ID, email, name and password (at least 12 characters)
   npm start
   ```

3. Open **http://localhost:3000/login** and sign in with that account. The first time, set up two-step sign-in with an
   authenticator app such as Google Authenticator; staff and admins cannot skip it.
4. Open **My account → Administration** and switch on the systems you need, then continue with
   [Make it yours](#%EF%B8%8F-make-it-yours).

> [!TIP]
> Create the admin before you start the server. While the server runs on the built-in json database,
> `npm run create-admin` stops with a message, because the running server would overwrite the new account.

> [!NOTE]
> Use `localhost`, not `127.0.0.1`: browsers allow fingerprint and face sign-in only on a named address.

### 🧪 Look around with made-up data

The [live demo](https://edu.arkadianhaus.com) needs no installation: shared sample data, reset every night.

To look around on your own computer, start the server with the small made-up university that the automated checks and
the demo mode use. If your own server is running, stop it first (Ctrl+C). Then, in the `web` folder, on Linux, macOS
and Windows alike:

```bash
npm run sample
```

Open **http://localhost:3000**. The database, settings, keys, uploads, forms and pages of the sample are all kept in
`web/data/sample/`, apart from your own, and your `.env` is not read. To start over, stop the server and delete that
folder.

| Who | Sign in with | Password |
|---|---|---|
| 🎓 Student | `64000001` | `scholaryx-demo` |
| 🧑‍🏫 Teacher | `teacher-001` | `scholaryx-teacher` |
| 🗂️ Staff | `staff-001` | `scholaryx-staff` |
| 🛠️ Admin | `admin` | `scholaryx-admin` |

> [!CAUTION]
> These passwords are public, and the sample skips two-step sign-in for staff and admins. It therefore answers only on
> your own computer. Never put it, or these accounts, on a live server.

More sample accounts are in [web/README.md](web/README.md#try-it-with-a-sample-university).

### ✅ Run the automated checks

```bash
cd web
npm run check             # on a throwaway copy, never your data
```

## 🛠️ Make it yours

Run every `npm run …` command in the `web` folder: the top folder has no `package.json`.

1. **Settings file.** Copy `.env.example` to `.env` (in the top folder) and fill in what you need: the site
   address, the database, your university's name, colors and logo. `.env` is never uploaded to GitHub.
2. **Logo and colors.** Put your logo in `web/public/assets/` and set `SCX_LOGO`, `SCX_PRIMARY_COLOR` and the
   other color values. More look settings are in `web/config/branding.json`; put the ones you change in
   `scholaryx-private/config/branding.json`, which updates leave alone.
3. **Database.** The built-in json database is for trying it out only. For real use, PostgreSQL:

   ```bash
   cd web
   npm ci                    # brings the PostgreSQL driver (pg), exactly as locked
   # in .env: SCX_DB_ADAPTER=postgres and SCX_DB_URL=postgres://USER:PASSWORD@HOST:5432/DATABASE
   npm run db:postgres       # creates the tables, with no demo accounts
   npm run create-admin      # your first admin account
   ```

   Already set things up with the json file and want to keep them? `npm run db:from-json` copies
   everything (accounts, two-step sign-in, requests, file records, timetable, contact-page messages) into
   PostgreSQL in one go; the university pages follow from `web/data/site/` at the next start.
   New tables and columns are added at each start (`SCX_DB_AUTO_UPGRADE=0` turns that off; then run
   `npm run db:postgres` as the table owner at every update, before you start the server).
   Database on the same computer without TLS: also set `SCX_DB_SSL=off`.
   To look at the data, `npm run db:view` starts a simple read-only table viewer and prints a one-time link to
   http://127.0.0.1:5051 (this computer only, and only the browser that opened that link; needs a read-only
   account in `SCX_DB_VIEWER_URL`; password hashes are never shown).

   To connect your university's existing database instead, write an adapter: see
   [web/server/db/CONTRACT.md](web/server/db/CONTRACT.md).
4. **Admissions (optional).** Applicants are kept in a database of their own, never in the main one. With
   PostgreSQL set `SCX_ADMISSIONS_DB_URL` to a second database; with the json database it is `admissions.json`
   next to the main file (`SCX_ADMISSIONS_JSON_FILE` moves it). Also put `SCX_ADMISSIONS_KEY` (32 random bytes as
   base64url) in the private `secrets.env`: it seals applicants' details and documents and is never made for you.
   Then switch **Admissions** on in Admin → Systems. Without the database or the key the system stays off.
5. **Backups.** `npm run db:backup` backs up the PostgreSQL database (and the admissions database) into `scholaryx-backups/`
   next to the private folder (`SCX_BACKUP_DIR`), keeping the newest 14 (`SCX_BACKUP_KEEP`). The **Backups** page
   (menu Administration) does the same on a schedule, also for the json database, and tests that a backup can be restored. Set
   `SCX_BACKUP_KEY` to encrypt every backup. PostgreSQL backups need its tools `pg_dump` and `pg_restore` on the
   server (`PG_BIN` names their folder; `pg_dump` 16 or newer while `SCX_DB_SSL` is on), and the restore test needs an
   empty database in `SCX_RESTORE_TEST_DB_URL`. Restore with the server stopped:
   `npm run db:restore -- --file <name> --yes-replace-all-data`; the order of the steps is in
   [docs/UPDATING.md](docs/UPDATING.md). Back up these with the database: `web/data/uploads/`, `web/data/files/`
   (forms staff uploaded), `web/data/site/`, `scholaryx-private/` (its keys open the files), `.env`, and your logo in
   `web/public/assets/`.
6. **Email and the bot check (optional).** `SCX_SMTP_URL` and `SCX_MAIL_FROM` turn on email: invitations,
   "forgot password", notices and the sign-in codes of admission applicants. `SCX_TURNSTILE_SITE_KEY` and
   `SCX_TURNSTILE_SECRET_KEY` (Cloudflare Turnstile) add a bot check to the contact forms, "forgot password", the
   applicants' sign-in and the internship mentor's evaluation page. Both can also be set in the back office.
7. **Go live.** Put it behind https and set `SCX_PUBLIC_URL=https://docs.your-university.ac.th`. That one
   setting turns on the https-only protections and gives passkeys their address (changing the domain later ends the
   passkeys made before). Also set `SCX_SITE_MODE_LOCK=real`, so nobody can switch the live site to the demo data,
   and `SCX_PRIVATE_DIR` to a folder outside the project. Then work through every item in [SECURITY.md](SECURITY.md).
8. **The rest from the back office.** Sign in as admin and open **My account → Administration**: systems,
   accounts, roles and the organisation, university-account sign-in, class timetable, networks and limits.
9. **Legal pages.** A real installation never publishes legal text by itself: at each start the current privacy
   notice, terms of use and cookie notice templates are added to the privacy office (`/privacy-office`) as drafts.
   Review them, fill in your institution's details and publish them; `/privacy-notice`, `/terms` and `/cookies`
   appear once published.

Scheduled work (closing rounds, reminders, clean-ups, backups and the like) runs inside the server process; there
is nothing to add to cron. System health (menu Administration) shows each job and when it last ran.

The full technical guide (systems, screens, permissions, uploads, timetable, signatures, limits, developer tools,
folder map) is in [web/README.md](web/README.md).

## ⚙️ Configuration

The settings most installations need, in `.env`. Every setting, with notes, is in [.env.example](.env.example).

| Setting | Default | What it sets |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `HOST` | `127.0.0.1` | Address it listens on; `0.0.0.0` to reach it from other computers |
| `SCX_PUBLIC_URL` | empty | The https address people open; turns on the https-only protections |
| `SCX_TRUST_PROXY` | empty | `true` behind your own proxy, `cloudflare` behind Cloudflare Tunnel (any other route through Cloudflare also needs `server.trustedProxies` in `app.json`); leave empty without a proxy |
| `SCX_DB_ADAPTER` | `json` | `postgres` for real use |
| `SCX_DB_URL` | empty | Address of the PostgreSQL database |
| `SCX_DB_SSL` | `on` | Encryption to the database; `off` only when it runs on the same computer |
| `SCX_UNI_NAME`, `SCX_LOGO`, `SCX_PRIMARY_COLOR` | from `branding.json` | Name, logo and main color of your university |
| `SCX_PRIVATE_DIR` | `scholaryx-private/` | Private folder with the keys and back-office settings; on a live server, put it outside the project folder |
| `SCX_BACKUP_DIR`, `SCX_BACKUP_KEEP` | `scholaryx-backups/`, `14` | Where backups go and how many to keep |
| `SCX_SMTP_URL`, `SCX_MAIL_FROM` | empty | Mail server and sender; empty means no email |
| `SCX_FEATURES_OFF` | empty | Systems kept off whatever the back office says |
| `SCX_SITE_MODE_LOCK` | empty | `real` or `demo` fixes the site mode and hides every switch |

> [!IMPORTANT]
> Settings are read in this order, and the later one wins: the defaults in `web/config/`, your own values in
> `scholaryx-private/config/`, `.env` and the server's environment, then the back office. Secrets set in `.env` or
> the environment, and the locks `SCX_FEATURES_OFF` and `SCX_SITE_MODE_LOCK`, still win over the back office.

## 🎭 Demo or real data

**Admin → Systems → Site mode** switches the whole site to a separate demo data set (its own private folder, json
file or PostgreSQL database `SCX_DEMO_DB_URL`, uploads and history), filled with sample data the first time and
put back to its starting copy every night. In the demo a banner says so on every page, the sign-in page has
try-out buttons, settings, secrets, the public pages and the demo accounts themselves are locked, and email goes
only to `SCX_DEMO_EMAIL_DOMAIN` (none when it is empty). Only someone holding `system.mode` with two-step sign-in
switches to the demo; nobody inside the demo can switch back. Back to the real data on the server:
`npm run site-mode -- real` in the `web` folder (`status`, and `reset` to put the demo data back now). `SCX_SITE_MODE_LOCK=real` (or
`demo`) fixes the mode and hides every switch.

To run a demo site of your own on a Linux server, see [web/deploy/demo/README.md](web/deploy/demo/README.md).

## 🔒 Security

### 🛡️ Built in

- **Two-step sign-in** required for staff and admins, with one-time backup codes; passkeys count as both steps
- **Admins stay under the rules:** they run the systems, but cannot change the code or skip approval steps
- **Protected rights** (such as records and fees) need the confirmation of someone who already holds them, and are paused
  for 24 hours after someone else changes a sign-in of that account
- **Encrypted uploads** on disk (AES-256-GCM), except assignment hand-ins, problem-report photos and final thesis
  files ([which key opens which files](docs/UPDATING.md#what-is-the-system-and-what-is-yours))
- **Change history that shows tampering:** every line is chained to the one before it and sealed
- **Limits** on failed sign-ins, requests, uploads and downloads, and sign-out after 30 idle minutes for staff and admins
- **A strict content security policy** on every answer, with no inline scripts or styles

The full list is in [SECURITY.md](SECURITY.md#what-the-code-already-does).

### 🚦 Before you use it for real students

Read [SECURITY.md](SECURITY.md) for every step. The most important points:

- **Delete all demo accounts**, if you ever added them. Their passwords are public. The server warns at every start
  while any works, and refuses those passwords altogether once the site has an https address.
- **Few admins, with two-step sign-in.** Keep two-step sign-in on for staff and admins, and give admin rights to
  as few people as possible.
- **Keep it updated.** Updates replace only the system; your data stays put and is upgraded at start-up.
  See [docs/UPDATING.md](docs/UPDATING.md).
- **Use PostgreSQL** (or your own adapter), not the json file.
- **https only**, with `SCX_PUBLIC_URL` set, and `SCX_TRUST_PROXY` set to match your proxy
  (`cloudflare` behind Cloudflare Tunnel).
- **Back up the private folder** (`scholaryx-private`) with the database and everything else listed under Backups in
  [Make it yours](#%EF%B8%8F-make-it-yours). It holds the keys; without them, uploaded files, student records and
  signatures cannot be opened or checked. Keep `SCX_ADMISSIONS_KEY` and `SCX_BACKUP_KEY` there too, and a copy of
  them apart from the backups.
- **If a copy of the private folder goes astray,** `npm run keys:rotate` replaces three keys: files, two-step sign-in
  and student records. It does not replace the admissions and backup keys, or the database, mail and sign-in
  passwords kept there; change those yourself (see [SECURITY.md](SECURITY.md)).
- **List your campus addresses** in Admin → Security → Networks and limits. A campus that shares one internet address
  otherwise shares one limit (600 signed-out requests a minute), and you can open the back office only from there.
- **Fix the site mode** with `SCX_SITE_MODE_LOCK=real`, and keep the private folder outside the project folder
  (`SCX_PRIVATE_DIR`).
- **Run it under its own account.** The server closes the private folder, the json database folder and the
  uploads to every other account at start; check the start-up log for `[private]` warnings. It does not close
  `.env`, which holds passwords: do that yourself (`chmod 600 .env`; Windows: see [SECURITY.md](SECURITY.md)).
- **Mobile app:** point it at your https address and set `"cleartext": false` before publishing it.
- **Have it tested** by someone outside your team before real student data goes in.

Found a security problem? Please report it privately:
[SECURITY.md](SECURITY.md#reporting-a-security-problem).

## 🤝 Scope and contribution policy

> [!IMPORTANT]
> **This project keeps the systems listed above.** If you need more, **fork it** and build on it for your own
> institution.
>
> **Pull requests are permanently closed.** A bot closes every pull request automatically, to keep the
> original code free of unreviewed code, hidden bugs and anything harmful.
>
> **Ideas and bug reports by email only: edu@arkadianhaus.com.** Every email is read. Ideas that fit the
> core are rewritten by the maintainer in the project's own style.

See [CONTRIBUTING.md](CONTRIBUTING.md). What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## 🧰 Technology

| Part | Built with |
|---|---|
| 🖥️ Server | [Node.js](https://nodejs.org) 24 or newer (26 recommended), no framework and no build step |
| 🗄️ Database | [PostgreSQL](https://www.postgresql.org) for real use · a built-in json file for trying it out · an adapter for your own database |
| 🎨 Pages | Plain HTML, CSS and JavaScript, one page per screen |
| 📱 Mobile app | [Capacitor](https://capacitorjs.com) 9 for Android and iOS, no screens of its own |
| 🔑 Sign-in | Passwords, [passkeys](https://www.w3.org/TR/webauthn-3/), [OpenID Connect](https://openid.net/developers/how-connect-works/), [TOTP](https://datatracker.ietf.org/doc/html/rfc6238) codes |

The web server uses one outside package, [`pg`](https://node-postgres.com), and only with PostgreSQL.

## 📁 Folders

```
web/        the system itself: Node.js server and the web pages
  config/   look, settings, database choice
  server/   API, permissions, database adapters (contracts: server/db/CONTRACT.md, ADMISSIONS_CONTRACT.md)
  views/    one page per screen
  public/   styles, scripts, English and Thai text
  scripts/  setup, demo data, automated checks and developer tools
  data/     YOUR DATA, not in git: the json database, uploads, forms, the public pages (site/)
app/        mobile app (Capacitor): shows the web pages, no screens of its own
docs/       screenshots, how to update (UPDATING.md), what personal data is kept (DATA-INVENTORY.md)
scholaryx-private/  YOUR DATA, not in git: back-office settings, keys, sessions, jobs, change history
scholaryx-backups/  YOUR DATA, not in git: backups made by npm run db:backup and the Backups page
.env.example  every installation setting, empty
```

## 📜 License

Copyright (c) 2026 Natthaphak Phongsakhot (ArkadianHaus)

[MIT](LICENSE). You may use, change and share it, also commercially, as long as the
copyright and license notice stay with it. It comes with no warranty: the authors are not responsible for any
damage, data loss or break-in. Third-party data, fonts and packages and their licenses are
listed in [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

<div align="center">

**Scholaryx · Powered by ArkadianHaus**

</div>
