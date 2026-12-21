<div align="center">

# 🎓 Scholaryx 📜

**A free, paperless document and student services system for universities. Web and mobile, one codebase.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](#-license)
[![Node.js 24+](https://img.shields.io/badge/node.js-24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![PostgreSQL](https://img.shields.io/badge/database-PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Capacitor 9](https://img.shields.io/badge/mobile-Capacitor%209-119EFF?logo=capacitor&logoColor=white)](https://capacitorjs.com)
[![Languages: English | Thai](https://img.shields.io/badge/languages-English%20%7C%20Thai-orange)](#-for-everyone)
[![Status: release preparation](https://img.shields.io/badge/status-release%20preparation-yellow)](#-roadmap)

📄 📝 ✍&#xFE0E; ✅ 🏛&#xFE0E; 📅 💳 🎓

**Students request documents, send forms and follow every step online. Staff approve, teachers sign.**

**[🌐 Live demo: edu.arkadianhaus.com](https://edu.arkadianhaus.com)**

[Features](#-features) · [Security](#-security) · [Technology](#-technology) · [Roadmap](#-roadmap) · [Source code](#-source-code) · [Contact](#-contact)

</div>

> [!NOTE]
> **The source code is not public yet.** Every planned system is built and has passed the final review, and a live demo with shared sample data is open (reset every night). The release is being prepared. This page describes the whole project; the code will be published here under the MIT license.

The name is pronounced *schol-ar-yx*: **Scholar** + **Matrix**.

| Sign in | Home | Document library | Request forms | Request tracking |
|:-:|:-:|:-:|:-:|:-:|
| <img src="docs/screenshots/1-login.png" width="160" alt="Sign-in screen"> | <img src="docs/screenshots/2-home.png" width="160" alt="Home screen"> | <img src="docs/screenshots/3-hub.png" width="160" alt="Document library"> | <img src="docs/screenshots/4-request.png" width="160" alt="Request forms"> | <img src="docs/screenshots/5-status.png" width="160" alt="Request tracking"> |

## ✨ Features

### 📄 Documents and requests

- **Five main screens:** sign in · home · document library · request forms · request tracking
- **Students** download forms, send them with PDF files or photos, follow each step, fix and resend what staff send back, and download the documents the university issues
- **Staff** check, approve or send back requests, only for the faculties and units they handle, and attach the issued document
- **Teachers** sign the requests they were asked to sign; each signature is sealed to the files as they were
- **Approval chains** shared by every system: steps, delegation, escalation, reasons for every refusal, and one person can never approve two steps of the same request

### 🗂️ Student records and grades

- **Student record** with 65 fields; changes go through approval, with evidence attached, and can be rolled back
- **Grades:** grade sets an admin can edit (A–F, S/U/I/W/AU), credit-weighted GPA, repeat rules, teacher entry with keyboard-only tables, department review, registrar approval and publication on calendar dates
- **After publication:** grade change requests, grade appeals within a set period, automatic I → F, import of past grades
- **Transcripts:** unofficial copy on demand; official copy through approval, with a verification code
- **Student view:** grades per term, semester and cumulative summary, trend chart, what-if grades and target GPAX calculator

### 🏛️ Registry

- **Course registration** and registration results
- **Exam timetable**, special assistance, leave and make-up exams
- **Graduation check**, academic standing and competency tests
- **Class lists**, credit transfer
- **Theses and projects**, academic integrity cases

### 🎯 Admissions

- **Admission rounds** published by staff, kept in a database of their own, apart from student data
- **Applicants** apply online and sign in with a code sent by email; their details and documents are sealed
- **Committees** score applications; ranked results are approved by a second person before they are announced
- **Seats:** applicants confirm or decline, and the waiting list moves on by itself
- **Enrolment:** confirmed applicants become students with new student IDs

### 🧑‍🏫 Teaching

- **Attendance**
- **Assignments** and submissions
- **Teaching evaluation**, with grades held back until the student has evaluated the course

### 🤝 Student services

- **Advisors** and advising records
- **Feedback**, including anonymous feedback
- **Problem reports**
- **Room and equipment booking**
- **Fees**, invoices and receipts
- **Scholarships**
- **Activities**
- **Internships**

### 🏢 Administration

- **Units and roles:** faculties, departments and offices, with rights given per unit and checked in the database
- **Accounts:** invitations, imports, people search by full student number or by the start of a first and a last name
- **Class timetable** (CSV import) and teaching timetable
- **Account sync** from Microsoft 365 or Google Workspace
- **University website** pages (`/edu`) in two languages
- **Demo mode and live mode** for the same installation
- **Targeted announcements**, calendar links (iCal) and an **executive dashboard**
- **Data quality** checks and a **system health** page that shows every scheduled job
- **Statistics export** to Excel, with small counts kept hidden
- **Read-only API keys** and signed **webhooks** for other university systems
- **Backups** on a schedule, encrypted if you choose, with test restores

### 🛡️ Privacy

- **Privacy notice, terms of use and cookie notice** as public pages, kept up to date with each new edition; people are asked to read a new privacy notice in a pop-up
- **Consent** and requests about personal data
- **Download my data** for every user
- **Data retention periods**, with old data cleared on time
- **Personal data access log:** who looked at whose data

### 🌐 For everyone

- **English and Thai** on every screen, in plain words: English by default, Thai one tap away; Buddhist and Gregorian dates follow the language
- **Mobile app** for Android and iOS (Capacitor) that shows the same pages
- **Phone layout like an app:** a bottom bar with each role's main pages and a **More** sheet; on computers, a short side menu of categories
- **International data formats:** phone numbers with country codes, addresses that start with the country
- Pages that work from a 360 px phone to an 8K screen, at any browser zoom
- **Accessible:** pages checked against [WCAG 2.2](https://www.w3.org/TR/WCAG22/) AA for contrast, focus, keyboard use and dialogs

## 🔒 Security

- **Sign in** with a student number or email and a password, with fingerprint or face (**[passkeys](https://www.w3.org/TR/webauthn-3/)**), or with the university account (Microsoft 365, Google Workspace or any **[OpenID Connect](https://openid.net/developers/how-connect-works/)** system)
- **Two-step sign-in** ([TOTP](https://datatracker.ietf.org/doc/html/rfc6238)) required for staff and admins, with one-time backup codes
- **Protected rights:** sensitive rights (grades, records) must be confirmed by a current holder, and are paused for 24 hours after a password or two-step reset
- **Admins stay under the rules:** the back office runs the existing systems only; it cannot change the structure, skip a rule or break the system
- **Uploaded files are encrypted** on disk (AES-256-GCM), with deep file checks on every upload
- **Tamper-evident change history:** each line carries a hash of itself and of the line before it
- **File access record:** who opened which file, and from where
- **Rate limits**, allowed networks for the back office, and sign-out when not used
- **Sign out everywhere:** an admin can end every session of one person
- **Key rotation:** the data encryption keys can be replaced without losing access to stored files
- **No outside requests:** fonts and scripts are served by the site itself, under a strict content security policy
- **Password or two-step check** before every important action: approvals, grade changes, answers to personal data requests

> [!IMPORTANT]
> Scholaryx is a starting point that each university installs and runs itself. Whoever installs it is fully responsible for their server and their students' data.

## 🧰 Technology

| Part | Built with |
|---|---|
| 🖥️ Server | [Node.js](https://nodejs.org) 24 or newer (26 recommended), no framework and no build step |
| 🗄️ Database | Built-in JSON file for trying it out · [PostgreSQL](https://www.postgresql.org) for real use · adapter contract for an existing university database |
| 🎨 Pages | Plain HTML, CSS and JavaScript, one page per screen |
| 📱 Mobile | [Capacitor](https://capacitorjs.com) 9 shell for Android and iOS, no screens of its own |
| 🔑 Sign-in | Passwords, WebAuthn passkeys, OpenID Connect, TOTP |
| 🧪 Checks | End-to-end checks on both databases, and an API fuzzer on every route |

The server has a single outside package, [`pg`](https://node-postgres.com), used only with PostgreSQL.

## 🗺️ Roadmap

| Stage | Work | Status |
|---|---|---|
| 1–6 | Languages, university website, base system, student records, grades | ✅ Done |
| 7 | Registry: 11 systems | ✅ Done |
| 8 | Teaching: attendance, assignments, evaluation | ✅ Done |
| 9 | Student services: 8 systems | ✅ Done |
| 10 | Management and connections: targeted announcements, calendar feeds (iCal), data quality, system health, executive dashboard, data access log, privacy requests, "download my data", data retention, statistics export, API and webhooks, backup and restore tests | ✅ Done |
| 11 | Admissions | ✅ Done |
| 12 | Final review: every screen size and zoom, end-to-end, load, accessibility (WCAG), whole-system bug hunt, then a second bug hunt and a page-by-page UI review | ✅ Done |
| 13 | Live demo site, security and speed review, legal pages, phone layout, and a check of every page and button for every role | ✅ Done |
| — | Open-source release (v1.0.0) | 🔄 In preparation |

> [!TIP]
> Want to know when the code is published? **Watch** this repository and choose **Releases only**.

## 📦 Source code

Stages 12 and 13 are done and the code will be released here as **Scholaryx v1.0.0** once the release is ready. It will include:

- the web system and the mobile app shell
- a blank starting kit: no accounts, no data and no sample data set, only what you set up
- both **demo mode** and **live mode**, which you set up yourself with the guide to suit your university
- `SECURITY.md` with the full list of steps before real students use it

> [!NOTE]
> The live demo's sample data belongs to the demo site only and is not part of the release.

> [!WARNING]
> Pull requests will not be accepted, to keep the original code free of unreviewed changes. Ideas and bug reports are welcome by email.

## 📬 Contact

Ideas, questions and bug reports: **edu@arkadianhaus.com**

## 📜 License

Copyright (c) 2026 Natthaphak Phongsakhot (ArkadianHaus)

The code will be published under the [MIT License](https://opensource.org/license/mit).

---

<div align="center">

**Scholaryx · Powered by ArkadianHaus**

</div>
