# What Scholaryx can do

The systems by group, then the features by area. Start with the few you need: every optional system is a switch.
Most are on at first. University account sign-in, account directory sync, translations, API keys and webhooks, and
admissions start off.

## Systems

Admins switch each optional system on or off in **Admin → Systems** (accounts, sign-in, two-step sign-in, the back
office, approval steps, import and export, and document templates are always on). A system that is off, or not
set up yet, shows nothing at all: no menu, page or button. The systems, by their group on that page:

- **Basics:** accounts, roles and the organisation structure; sign-in by password, passkey (fingerprint or face)
  or the university account (Microsoft 365, Google Workspace or any OpenID Connect system); two-step sign-in; the
  back office; shared approval steps; import and export; document templates with a check code; profile pictures;
  notifications, also on the phone with the Android app; sign-in history; account directory sync; the mobile app
- **Registry:** academic records (terms, courses, curricula, sections), student records, grades and transcripts,
  course registration, exam timetable, leave and make-up exams, graduation check, academic standing, competency
  tests, class lists, credit transfer, thesis and projects, academic integrity, admissions
- **Teaching:** class timetable, class attendance (QR check-in), assignments, teaching evaluation
- **Services:** document requests, teacher signatures, document check (`/verify`), the download list,
  announcements, special assistance, advisors, feedback, problem reports, room and equipment booking, fees and
  receipts, scholarships, activities, internships
- **Administration and connections:** calendar links and a calendar file for the own phone or computer, data quality,
  system health, executive dashboard, personal data access log, privacy notice, terms of use and cookie notice,
  consent, download my data, data retention, statistics export, API keys and webhooks, backups
- **Website:** the public front page, the university website (`/edu/`), faculty websites, contact messages,
  translations

The full list with the pages of each system is in [web/README.md](../web/README.md#systems).

## 📄 Documents and requests

- **Students** download forms, send them with PDF files or photos, follow each step, fix and resend what staff send
  back, and download the documents the university issues
- **Staff** check, approve or send back requests, only for the faculties they look after
- **Teachers** sign the requests they were asked to sign; each signature is sealed together with the files as they were
- **Approval steps** are shared by every system: hand-over to someone with the same duty while a person is away,
  reminders, and late approvals passed up to the next level
- **Issued documents** carry a check code that anyone can look up at `/verify`

## 🗂️ Student records and grades

- **Student records** whose changes wait for approval
- **Grade sheets** entered by the teacher, reviewed by the department and approved by the registrar before they are
  published
- **After publication** students can ask for a grade review within a set time, and teachers can request a change
- **Transcripts** as an unofficial PDF at once, or an official copy with a check code
- **Students see** their GPA per term and overall, and can try out grades and a target GPAX

## 🏛️ Registry

- **Course registration** with approval, seat limits, waiting lists and class codes
- **Exam timetable** with rooms, seats and conflict checks, published after a second person approves
- **Graduation check** against the curriculum rules, academic standing and competency tests
- **Leave, credit transfer, thesis and academic integrity cases**, each step with approval

## 🎯 Admissions

- **Rounds** are kept in a database of their own, apart from student data; each can carry the academic year its
  applicants start in, which new student IDs follow
- **Applicants** apply online and sign in with a code sent by email, with no password
- **A committee** reviews and scores applications; results are announced, seats confirmed and applicants enrolled as
  students
- **Applicants' details and documents** are sealed with a separate key

## 🧑‍🏫 Teaching and student services

- **Attendance** by a check-in code that changes every 15 seconds; after 10 minutes, unless set otherwise, a check-in
  counts as late
- **Assignments** with due dates and file checks; scores can go to the grade sheet
- **Teaching evaluation** is anonymous, and a course's grade is shown after its evaluation is done
- **Fees** with PromptPay QR invoices; payments are confirmed by a second person; a scholarship can reduce the
  fees once its results are announced
- **Advisors, scholarships, activities, internships, bookings, problem reports and feedback**, each with its own pages

## 🏢 Administration and privacy

- **Units and roles** follow the structure of the university, with rights given per unit
- **Accounts** by invitation, by import, or synced from Microsoft 365 or Google Workspace
- **System health** shows disk space, the database, the mail queue and every scheduled job, and what is
  left to do before real students use the site
- **Backups** run on a schedule, can be encrypted, and can be tested by a trial restore
- **Privacy tools** cover the privacy notice, consent, "download my data", retention periods and a log of who opened
  whose data
- **Privacy requests** get a date to be answered by; a request to see one's data is due within 30 days at the latest
- **Legal pages** (privacy notice, terms of use, cookie notice) start as drafts from templates for the institution to
  check and publish; the templates are not legal advice
- **Other university systems** connect with read-only API keys and webhooks

## 🌐 For everyone

- **English and Thai** on every page. English is the default; anyone can switch to Thai, and an admin can make Thai
  the default in **Admin → Systems → Languages**
- **Every screen size** from a 360 px phone to 8K, at browser zoom from 25% to 500%
- **On phones and tablets** the signed-in pages work like a phone app, with a bottom bar and a **More** sheet
- **The mobile app** is a Capacitor shell that shows the same web pages (see [app/README.md](../app/README.md)). It is
  tried on Android; the iOS project has not been built or run yet
- **Notifications on the phone** (Android app): each person turns them on under **My account**; the app checks the
  server about every 15 minutes, without Firebase. There are none on iPhone, and a demo site does not offer them
- **Add to my calendar** on the timetable and the calendar links page puts classes, exams and other dates into the
  calendar once, as a file, with no calendar permission. A calendar link keeps itself up to date
- **Fonts and scripts** come from your own server. Pages load nothing from other hosts, except the bot check and a
  faculty page's map where those are used
