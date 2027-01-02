<div align="center">

# 🎓 Scholaryx (SCX) 📜

**A building kit for university IT teams: paperless document requests first, the rest of the campus when you are ready.**

[![CI](https://github.com/CalivanSrie/scholaryx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CalivanSrie/scholaryx/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/CalivanSrie/scholaryx?label=release&color=blue)](https://github.com/CalivanSrie/scholaryx/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/node.js-24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![PostgreSQL](https://img.shields.io/badge/database-PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Capacitor 9](https://img.shields.io/badge/mobile-Capacitor%209-119EFF?logo=capacitor&logoColor=white)](https://capacitorjs.com)
[![Languages: English | Thai](https://img.shields.io/badge/languages-English%20%7C%20Thai-orange)](docs/FEATURES.md#-for-everyone)

📄 📝 ✍&#xFE0E; ✅ 🏛&#xFE0E; 📅 💳 🎓

**[🌐 Open the live demo](https://edu.arkadianhaus.com)** · **[🚀 Run it on your computer](#-quick-start)**

[Is it for you?](#-is-it-for-you) · [Pictures](#-what-it-looks-like) · [What it does](#-what-it-does) · [Quick start](#-quick-start) · [Set it up](docs/SETUP.md) · [Security](#-security) · [For decision makers](docs/FOR-DECISION-MAKERS.md) · [License](#-license)

</div>

Students send a request with their files from a phone or computer. Staff check it, the teacher signs it, and the
student downloads the finished document, with a code anyone can check. Everyone sees which step a request is at.

It is free, open source, and runs on your own server. The name is pronounced *schol-ar-yx*: **Scholar** + **Matrix**.

<p align="center">
  <img src="docs/screenshots/web-home.webp" width="66%" alt="The home page of a student on a computer: pending requests, announcements and shortcuts">
  <img src="docs/screenshots/app-home.webp" width="19%" alt="The same home page on a phone, with a bar of buttons at the bottom">
</p>

## 🧭 Is it for you?

**Yes, if you have an IT team that will adapt it and look after it.** This is a starting point, not a ready-made
service: it starts empty, and it is not for someone who has never run a server. Your team should be able to:

- run a server with https and keep it updated
- look after a PostgreSQL database, make backups and restore them
- read [SECURITY.md](SECURITY.md) and do what it says before real students use the system

What you get in return:

- **Start small.** Keep document requests and switch the rest off. A system that is off shows no menu, page or button.
- **Keep the database you have.** Connect your university's own through an [adapter](web/server/db/CONTRACT.md) you
  write, or use PostgreSQL.
- **Change anything.** Plain Node.js, HTML, CSS and JavaScript with no build step, under the MIT license.

> [!WARNING]
> Whoever installs Scholaryx is fully responsible for their server and their students' data. The software comes with
> no warranty (see [LICENSE](LICENSE)).

## 👀 What it looks like

Every page works on a phone, a tablet and a computer, in English and Thai. The university, its people and all data in
these pictures are made up, and the photos were made with AI. You can press every button yourself in the
[live demo](https://edu.arkadianhaus.com), or watch one request go from the student to the finished document on YouTube:

- **On a computer, about a minute:** [English](https://youtu.be/gPQpE9_3BPE) · [Thai](https://youtu.be/H6QnTxwGN9o)
- **On a phone, 45 seconds:** [English](https://www.youtube.com/shorts/sWqWhMbVcB4) ·
  [Thai](https://www.youtube.com/shorts/FTlyu0cYmag)

The voice in these films was made with AI.

### 🖥️ On a computer

| 📄 Document library | 📅 Class and exam timetable |
|:-:|:-:|
| <img src="docs/screenshots/web-documents.webp" alt="The document library with categories, search and the most used forms"> | <img src="docs/screenshots/web-timetable.webp" alt="The timetable of a student for the week, with the exams below it"> |
| Students find a form, fill it in and send it | Classes, rooms and exams of the term on one page |

| 🎓 Grades | ✅ Approvals inbox |
|:-:|:-:|
| <img src="docs/screenshots/web-grades.webp" alt="The grades of a student with the grade point average over the semesters"> | <img src="docs/screenshots/web-approvals.webp" alt="The inbox of an approver with cases of every kind and their time limits"> |
| Results by semester, and the average over time | Every kind of request in one list, the longest waiting first |

| ✍️ Home page of a teacher | 📊 Executive dashboard |
|:-:|:-:|
| <img src="docs/screenshots/web-teacher.webp" alt="The home page of a teacher with documents to sign, shortcuts and the teaching timetable"> | <img src="docs/screenshots/web-dashboard.webp" alt="The executive dashboard with students, pending work, requests and fees as totals"> |
| What waits for a signature, and the classes of the term | Totals only: small groups are never shown as a number |

### 🌐 The university website

It is optional, like every system. Each faculty can have its own pages, colors and pattern.

| 🏛️ University home page | 🛠️ Website of a faculty |
|:-:|:-:|
| <img src="docs/screenshots/web-university.webp" alt="The home page of a made-up university with a menu, a search and a large slide"> | <img src="docs/screenshots/web-faculty.webp" alt="The website of a made-up engineering faculty in dark red with its own menu"> |

The website content in these two pictures belongs to the live demo and is not part of the download. You start with
empty pages and fill them in the site editor.

### 📱 On a phone and in the Android app

| Choose your university | Timetable | Track a request | Grades | Sign as a teacher |
|:-:|:-:|:-:|:-:|:-:|
| <img src="docs/screenshots/app-start.webp" width="170" alt="The first page of the Android app, where people type the address of their university or open the demo"> | <img src="docs/screenshots/app-timetable.webp" width="170" alt="The timetable as cards on a phone"> | <img src="docs/screenshots/app-status.webp" width="170" alt="A request with its steps: submitted, in progress and approved"> | <img src="docs/screenshots/app-grades.webp" width="170" alt="The grades of a student on a phone"> | <img src="docs/screenshots/app-sign.webp" width="170" alt="The documents a teacher was asked to sign"> |

## ✨ What it does

Admins switch each optional system on or off in **Admin → Systems**. By their group on that page:

- **Basics:** accounts and roles, sign-in by password, passkey or university account, approval steps, the mobile app
- **Registry:** student records, grades, course registration, exams, graduation check, admissions
- **Teaching:** class timetable, attendance, assignments, teaching evaluation
- **Services:** document requests and teacher signatures, announcements, bookings, fees, scholarships, internships
- **Administration and connections:** backups, system health, privacy tools, API keys and webhooks
- **Website:** the public front page, the university website and faculty websites

Every system and feature: [docs/FEATURES.md](docs/FEATURES.md). It works in any web browser, in English and Thai, and
as a mobile app for Android. The iOS project is included but has not been built or run yet.

**The Android app** (`.apk`) is with each release under **[Releases](https://github.com/CalivanSrie/scholaryx/releases)**.
It opens with a page where people type the https address of their university's system, or try the demo. To give your
university an app with its own name and icon, or an iPhone a button on its home screen, see
[docs/APP-STORES.md](docs/APP-STORES.md).

- **Notifications on the phone** (Android app): each person turns them on under **My account**. The app then checks
  your server about every 15 minutes, without Firebase. There are none on iPhone.
- **Add to my calendar** puts classes, exams and other dates into the calendar of the phone or computer as a file, with
  no calendar permission.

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
4. Open **My account → Administration** and choose your systems: most are on at first, so switch off what you do not
   need. Then continue with [docs/SETUP.md](docs/SETUP.md).

> [!TIP]
> Create the admin before you start the server. While the server runs on the built-in json database,
> `npm run create-admin` stops with a message, because the running server would overwrite the new account.

> [!NOTE]
> Use `localhost`, not `127.0.0.1`: browsers allow fingerprint and face sign-in only on a named address.

### 🧪 Look around with made-up data

The [live demo](https://edu.arkadianhaus.com) needs no installation: shared sample data, reset every night. Do not
enter real personal data there. What you type or attach is saved as a sample and deleted every night. A record of visits
stays for 90 days, as its [privacy notice](https://edu.arkadianhaus.com/privacy-notice) says.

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

## 🛠️ Set it up

[docs/SETUP.md](docs/SETUP.md) takes your team from the first settings to a live site: name and logo, PostgreSQL,
backups, email, going live, the common settings and the demo mode. The technical guide is
[web/README.md](web/README.md), and [docs/UPDATING.md](docs/UPDATING.md) covers updates and restoring a backup.

## 🔒 Security

### 🛡️ Built in

- **Two-step sign-in** required for admins, staff and teachers, with one-time backup codes; passkeys count as both steps
- **Admins stay under the rules:** they run the systems, but cannot change the code or skip approval steps
- **Protected rights** (such as records and fees) need the confirmation of someone who already holds them, and are paused
  for 24 hours after someone else changes a sign-in of that account
- **Encrypted uploads** on disk (AES-256-GCM), with keys kept apart from the files
  ([which key opens which files](docs/UPDATING.md#what-is-the-system-and-what-is-yours))
- **Change history that shows tampering:** every line is chained to the one before it and sealed
- **Limits** on failed sign-ins, requests, uploads and downloads, and sign-out after 30 idle minutes for staff and admins
- **A strict content security policy** on every answer, with no inline scripts or styles

The full list is in [SECURITY.md](SECURITY.md#what-the-code-already-does).

### 🚦 Before you use it for real students

[SECURITY.md](SECURITY.md#before-going-live-the-short-list) has the whole list, and
`npm run security:check` in the `web` folder shows what is still open. Do every item; these five matter most:

- **PostgreSQL and https**, not the json file and a plain address.
- **Two-step sign-in and few admins.** Delete the demo accounts if you ever added them: their passwords are public.
- **Back up the private folder with the database.** It holds the keys. Without them, encrypted files, student records
  and signatures cannot be opened or checked. Test a restore.
- **Keep it updated.** See [docs/UPDATING.md](docs/UPDATING.md).
- **Have it tested** by someone outside your team before real student data goes in. The project itself has not had an
  outside penetration test.

The privacy notice, terms of use and cookie notice come as drafts made from templates. They are not legal advice: have
your institution check them before you publish them ([docs/SETUP.md](docs/SETUP.md)).

Found a security problem? Please report it privately:
[SECURITY.md](SECURITY.md#reporting-a-security-problem).

## 🤝 Scope and contribution policy

> [!IMPORTANT]
> **This project keeps the systems it has.** If you need more, **fork it** and build on it for your own
> institution.
>
> **The public project does not accept pull requests at the moment.** This keeps the original code free of
> unreviewed code, hidden bugs and anything harmful.
>
> **Bug reports:** [on GitHub](https://github.com/CalivanSrie/scholaryx/issues/new/choose), without personal data, or by
> email to edu@arkadianhaus.com. **Ideas by email only.** Those that fit the core are rewritten by the maintainer in the
> project's own style. Security problems: [privately](SECURITY.md#reporting-a-security-problem), please.

One person looks after this project in their own time. What you can and cannot count on is in
[CONTRIBUTING.md](CONTRIBUTING.md#how-this-project-is-looked-after).

Scholaryx is developed and tested in a private repository and published here one version at a time, so the history here
shows releases, not every step. [CHANGELOG.md](CHANGELOG.md) lists what changed.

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
docs/       features, set-up, updates and restoring, what personal data is kept, a page for decision makers
scholaryx-private/  YOUR DATA, not in git: back-office settings, keys, sessions, jobs, change history
scholaryx-backups/  YOUR DATA, not in git: backups made by npm run db:backup and the Backups page
.env.example  every installation setting, empty
```

## 🙏 Credits

> [!NOTE]
> Some parts of Scholaryx may resemble or be adapted from other open source projects. The known sources are credited in
> [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). If you find your work here without complete
> credit, please write to edu@arkadianhaus.com. It will be checked and the credit added.

## 📜 License

Copyright (c) 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)

[MIT](LICENSE). You may use, change and share it, also commercially, as long as the
copyright and license notice stay with it. It comes with no warranty: the authors are not responsible for any
damage, data loss or break-in. Third-party data, fonts and packages and their licenses are
listed in [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

<div align="center">

**Scholaryx · Powered by ArkadianHaus**

</div>
