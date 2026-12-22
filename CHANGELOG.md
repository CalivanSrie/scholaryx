# Changelog

All notable changes to Scholaryx are listed in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-22

Updating from 1.0.0: back up first, then run `npm run uploads:organize` once. Version 1.0.0 cannot open the files
this version encrypts. The steps are in [docs/UPDATING.md](docs/UPDATING.md#changes-since-v100).

### Added

- `npm run security:check` says whether an installation is ready for real students: it looks at the settings, folder
  rights, demo and admin accounts and backups, says how to fix each point, and changes nothing.
- A page for decision makers in English and Thai ([docs/FOR-DECISION-MAKERS.md](docs/FOR-DECISION-MAKERS.md)), and
  pages of their own for the features and the set-up. The README is shorter and says first who Scholaryx is for.

### Changed

- Assignment hand-ins, problem-report photos and final thesis files are encrypted on disk like every other upload,
  with their original names. Older files still open; run `npm run uploads:organize` once to encrypt them
  ([docs/UPDATING.md](docs/UPDATING.md#changes-since-v100)).

## [1.0.0] - 2026-12-22

The first public release. It contains everything below. How to back up and update an
installation is in [docs/UPDATING.md](docs/UPDATING.md).

### Added

- A web server for Node.js 24 or later (26 recommended) with no framework. Data is kept in PostgreSQL for real use, or in a single
  json file for trying it out. The only package it installs is `pg`, the PostgreSQL driver.
- Every optional system can be switched on or off in **Admin → Systems**. A system that is off, or not set up yet, shows
  no menu, page or button.
- Every page in Thai and English, with Buddhist-era or Common-era dates to match the language.
- Basics: accounts, roles over the units of the organisation (university, campus, faculty, department, programme),
  sign-in by password, passkey or the university account (Microsoft 365, Google Workspace or OpenID Connect),
  two-step sign-in, invitations by email, account directory sync, sign-in history, notifications, import and
  export files, document templates with a check code, and one shared set of approval steps for every kind of case.
- Registry: academic records, student records with changes that go through approval, grades and transcripts,
  course registration, exam timetable, leave and make-up exams, graduation check, academic standing, competency
  tests, class lists, credit transfer, thesis and projects, academic integrity, and admissions in a database of
  their own.
- Teaching: class timetable, class attendance with QR check-in, assignments, and teaching evaluation with a grade
  lock.
- Services: document requests with teacher signatures and a public document check (`/verify`), announcements to
  everyone or to chosen groups, special assistance, advisors, feedback, problem reports, room and equipment
  booking, fees and receipts, scholarships, activities and internships.
- Administration and connections: calendar links (iCal), data quality, system health, an executive dashboard, a
  log of who opened personal data, the privacy notice, terms of use and cookie notice, consent, privacy requests,
  download my data, data retention, statistics export, API keys and webhooks, and backups with a test restore.
- Website: a public front page, the university website (`/edu/`), faculty and unit websites, contact pages, a
  site map page, and translations with an optional AI draft for public content.
- A demo mode with sample data, put back to its starting copy every night, and a real mode for live data.
- A mobile app for Android and iOS (Capacitor) that shows the same signed-in pages.
- On phones and tablets the signed-in pages work like a phone app, with a bottom bar and a **More** sheet.
- Automated checks: `npm run check` for the json database and `npm run check:postgres` for PostgreSQL.

### Security

- Sign-in and sessions were reviewed against OWASP ASVS level 2 and NIST SP 800-63B: common passwords are
  refused, sign-in attempts are rate-limited, two-step sign-in stays on for staff and admins, a person can sign
  out everywhere, and important actions ask for the password or the second step again.
- Admins work inside the rules: they cannot change the code, give themselves rights they do not hold, or skip an
  approval. Protected rights need a confirmation from their holder.
- Sealed data and most uploaded files are encrypted with keys kept outside git ([docs/UPDATING.md](docs/UPDATING.md)
  names the exceptions); `npm run keys:rotate` replaces the data keys.
- The server refuses to start in real mode with unsafe settings, sends a strict Content Security Policy, and
  serves its fonts itself.
- Pages were checked against WCAG 2.2 level AA and work from 25% to 500% zoom and on screens from 360 px wide.
- See [SECURITY.md](SECURITY.md) for what to set up before real students use it and how to report a problem.
