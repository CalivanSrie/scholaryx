# Changelog

All notable changes to Scholaryx are listed in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2027-01-02

A round about security. Updating is advised to everybody: two of the faults below let a stranger hold up or stop the
server. Updating from 1.3.0: back up first. What needs something from you is in
[docs/UPDATING.md](docs/UPDATING.md#changes-since-v100).

### Added

- `docs/SECURITY-DESIGN.md`: what each protection level requires, who may see and change which field, the policy and list
  of keys, the limits on heavy work, and a list of the logs. It also lists what is looked at besides a right (addresses,
  times, tries), the longest waits for every service the server connects to, and when to move to another algorithm.
- `docs/DATA-CHECKS.md`: what a value must look like, which values must agree, and how much one person may do.
- `SECURITY.md` and `docs/SECURITY-DESIGN.md` list every way in, what a browser must know, every kind of upload and why the
  bot check loads one script from outside. `docs/DATA-INVENTORY.md` gives every activity a level and names every table.
- The owner of an account gets a mail when the way it signs in changes (two-step sign-in, backup codes, passkeys, university
  account, a password or email address set by an administrator), after a sign-in that looks unusual (after five wrong
  tries, after months without use, or the right password without the second step), and two days before a temporary
  password or an invitation ends.
- **Strict mode** (`SCX_STRICT=1`, off as installed): stricter rules for codes, university sign-in, passkeys, calendar links,
  uploads, webhooks, the demo data set and links to other websites. Each one stops something that works today and is
  described in `.env.example`.
- The public website and the pages for applicants can have host names of their own (`SCX_WEBSITE_URL`, `SCX_APPLY_URL`, empty
  as installed). Nobody can sign in there, so a fault in a public page does not reach people who are signed in.
- New administrator rights wait until a second administrator agrees (`npm run admin:confirm` where there is only one).
- **Admin → Security → Every account must use two-step verification** asks the second step of everybody.
- A university account can be unlinked under My account, while a password or a passkey remains, and by an administrator.
- The server log and the change history can go to a log service as they are written (`SCX_LOG_TO`, syslog over TLS), and the
  server log can be JSON (`SCX_LOG_JSON`). One number links a request in the history, the record of visits and the server log.
- The server can answer https by itself, and let in only a proxy that shows a certificate (`SCX_HTTPS`). It can show its own
  certificate to the database, the virus scanner and the log service, and reach a scanner over TLS.
- Every secret can come from a file, as key vaults, Docker and Kubernetes hand them over (`<name>_FILE`).
- Every answer of the API for other systems is signed for the key that asked.
- A package of a release without the automated checks, the sample university and the demo data set
  (`web/deploy/release/make-package.js`), and a workflow that signs a proof of where it was made.
- Browsers report what the content policy stopped, and the server log tells it once a minute.
- The sign-in page tells people whose browser is too old or has no JavaScript.
- `npm run uploads:organize -- --restored`: for older files or an older database put back by hand.

### Changed

- Teachers must turn on two-step sign-in, like administrators and staff.
- With email set up, resetting somebody's password sends them a one-time link and shows the administrator no password.
- An administrator who resets somebody's two-step sign-in chooses how the person was recognised; the history keeps it.
- A session works only in the browser it began in, and gets a new token after a password or code was given again.
- Religion, blood group, disability and family income in a student record are covered until somebody asks to see each one.
- When a session ends, the page is taken out of the document, not only hidden, and comes back for the same person only.
- A PDF or Word file that names its author is kept only after the sender agrees.
- What one person keeps in all places together is limited to 5 GB and 5,000 files.
- Sending, closing and offering a registration, and payments, grades, awards and bookings with their approval, are each saved
  in one step, so a fault in the middle leaves nothing half done. Two approvals at once no longer give one seat twice.
- Values and files stored before encryption are encrypted when the server starts. When none is left, anything that is not
  encrypted is refused. Every backup file has a key of its own, and backup codes are hashed like passwords.
- The server names keys older than 2 years and keys typed by hand. Cipher and seal of new data can be chosen in `.env`.
- Wrong passwords and codes on the way to a change are written to the change history, with the address of every entry.
- On https all cookies begin with `__Host-`. The language and the roll-call device move to the new names by themselves.
- The exact name of the university sign-in provider is kept, and answers under another name are refused.
- A new rule for how long data is kept covers files for credit transfer, theses and integrity cases that nothing uses. Like
  every such rule it is off until the privacy office turns it on.
- On Android, only the chosen server and the app itself can use the functions of the phone, and no notice appears after
  signing out. The build compares Gradle and its packages with their SHA-256 sums.

- Every refusal for lack of a right is written to the change history, not only some kinds. The refused requests of one
  address are still counted together.
- Password hashes take twice the memory (32 MB each). Each one moves at the next sign-in. At most two are worked out at
  once; when very many people sign in at the same moment, some are asked to try again.
- A password is checked exactly as it was typed. One of more than 256 characters is refused; before, the rest was cut off.
- The answers to wrong passwords no longer tell whether an account exists. Somebody who enters the student number and then
  the email address has the tries of both, and a refusal takes one second.
- A link from another website to the university sign-in opens the sign-in page, where the person presses the button.
- When no database connection is free for 15 seconds, the answer is "try again" (503) instead of a page that never ends.
- Mail goes out four letters at a time. A link to set a new password goes before other mail.
- A calendar link is sent with `Cache-Control: no-store`.
- `SCX_IDLE_MINUTES` changes only the roles it names, and a wrong value is left out with a warning. Before, a wrong value
  turned signing out after a while off for everybody.
- Plain http addresses for programs (`/i18n/`, `/.well-known/`) are answered 403, not sent on to https.
- Behind Cloudflare, `X-Forwarded-Host` counts only when the tunnel changes `Host` to this computer.
- The first visible sheet of an Excel file is imported, and Excel files that two programs could read differently are
  refused.
- An administrator with two-step sign-in on enters the password and a code before setting somebody's password or email
  address, resetting their two-step sign-in, removing their passkeys or turning their account on again. Linking one's own
  university account asks for both too.
- A new password may not consist only of the names of the system, the university, its address and the roles.
- An answer "not found" to a signed-in person who asked for something that is not there or not theirs is written to the
  change history.
- Requests held back by a limit, with the wrong kind of body or without the bot check are written down too: those of
  signed-in people in the change history, those of strangers counted in the server log.
- Functions that need a sign-in no longer answer a browser that was sent there by another website. Pages still do.
- A temporary password made by an administrator cannot be chosen again later as one's own.
- A role without the right to send requests cannot send, open or change any, and staff who also teach cannot name themselves as the
  teacher who signs. Teachers no longer receive the sign-in names of the others who teach a class with them.
- Parts of pages (styles, scripts, pictures) asked for over plain http are answered 403. Pages still lead to https.
- Files in `web/public` of a kind the site does not use are no longer sent out.
- Pages of signed-in people and pictures that are not published cannot be put into pages of other sites.
- Wrong sign-in tries before an unusual sign-in are counted over all server processes when the database is PostgreSQL.
- A scheduled job that ran too long or lost its right to run cannot use the database any more.
- The overview for administrators and System health name only the main version of Node.js.
- With two-step sign-in on, a new password, passkeys, new backup codes, turning two-step off and signing out other devices
  ask for the password and a code. Approvals and other daily work ask for one of them, as before.
- The owner of an account gets a mail when its password changes.
- Teachers are signed out after 60 minutes without use. To keep the old way, set `session.idleMinutes.teacher` to `0` in
  `app.json` of the private folder.
- Turning an account on again and moving it to another faculty ask for the administrator's password, and a new email
  address given by an administrator signs the person out everywhere.
- Every line of the server log starts with the time in UTC and a level. Adjust programs that read the log.
- Behind several proxies, only the part of `X-Forwarded-Host` and `X-Forwarded-Proto` that your own proxy added counts
  (`SCX_TRUST_PROXY_HOPS`). A public form that sends one field twice is refused.
- When a session ends while text is still unsent, the page is hidden until the same person signs in again, also in the
  other tabs. The text is kept for that person. Before, the box could be closed and the page read.
- New passwords are also compared with 5,897 well-known leaked passwords of 10 or more characters.
- Word and Excel files whose XML is not UTF-8 or UTF-16, or that declare another encoding, are refused.
- A page that is left open hides itself when its session ends, without waiting for a touch.
- When an admin removes the fingerprint or face sign-in of a person, that person is also signed out on every device.
- Removing one of your own passkeys signs out your other devices, and the question before it says so.
- Turning two-step sign-in off and making new backup codes sign out the other devices, and signing out one other device
  asks for the password or a code first.
- The Android app is not copied to a new phone, its release build refuses unencrypted connections, and signing out removes
  the calendar file and the photos it still held.

### Fixed

- **A message of many spaces on the public contact forms could hold up the server for seconds, without a sign-in.** So
  could long runs of spaces or combining marks in other texts and imported files.
- **The server stopped when PostgreSQL closed a connection that was not in use.** It now goes on and opens a new one.
- The Android app asked for the sign-in again when it was closed within a few seconds after signing in.
- The button for the sample accounts of a demo site did nothing when it was pressed before the page was ready.
- An Excel file could name a sheet so that another sheet than the one a person sees was imported.
- Several server processes that share one private folder no longer lose settings, mail or history entries of each other,
  and a security notice is sent once.
- A file that is replaced at the moment it is sent is sent whole, the old one or the new one.
- A very long address leads to the sign-in page instead of an error.
- Hidden characters in a name can no longer change how a line of the change history reads.
- A comment or a text holding the word `stream` in a PDF no longer hides forms, attached files or 3D parts from the
  upload check.
- An import file gives staff of one faculty the same answer for every row of another faculty, so a guess about who is
  enrolled where is no longer confirmed. The fee payment and admission score imports had the same gap.
- "Sign out on all other devices" no longer makes the sign-in count as new. An account without a password could be kept
  "just signed in" that way.
- With the json database, one write that failed no longer stops every later one until a restart.
- A fee item of another faculty can no longer be put on an invoice or in a fee rule.
- A Word file can no longer hide a template from another website or a dangerous field behind a second attribute of the
  same name. Files with such attributes are refused.
- The record of visits keeps every page a person opens, also when the request calls itself a background one, except what
  a page asks for by itself. Keys inside addresses stay hidden however the address is written, also in the change history.
- University sign-in refuses tokens that are not sign-in tokens, provider keys shorter than 2048 bits and the metadata of
  another Microsoft tenant. A passkey with an RSA key shorter than 2048 bits is refused.
- Email addresses with control or separator characters are refused, and a cell of a downloaded CSV file can no longer
  hide a formula behind an invisible character.
- A form question can no longer take a name that turned its checks off, and spaces no longer choose the first option.
- Answers to broken requests carry the same browser protections as pages.
- The seat of a rejected registration request is given back also when the database failed the first time.
- The translation service and the bot check are never followed to another address, so their keys stay with them.
- Word and Excel files that hold links to other places on a disk are refused, and a mail server that never ends its
  answer is cut off.
- Names of downloaded files with an apostrophe, brackets or a star are written the way browsers expect.
- Students no longer receive the sign-in names of their teachers with their course list. Lists for the office no longer
  carry what no page shows: the email address of a student in a list of requests, the name under which the server keeps
  the file of a form, and the values that protect the change history and the fee entries against changes.
- An email address with `?` or `&` in it can no longer add receivers or text to a mail opened from a page.
- Drafting a translation with AI no longer sends unpublished pages or the fields about a person, and the page says that a
  name written inside a text goes with it.

## [1.3.0] - 2026-12-27

Updating from 1.2.0: back up first. What needs something from you is in
[docs/UPDATING.md](docs/UPDATING.md#changes-since-v100).

### Added

- A link to the front page of a demo site says that it is a demo when it is shared in a chat or on social media, with a
  picture of the system.
- Notifications on the phone in the Android app, with sound and vibration. Each person turns them on under "My account";
  the app then checks about every 15 minutes, without Firebase. PostgreSQL gets the table `scx_notice_keys`.
- "Add to my calendar" on the timetable and the calendar links page puts classes, exams and other dates into the calendar
  of the phone or computer, once, without a calendar permission. The Android app offers only calendar apps, and says so
  when the phone has none.
- Google sign-in in the Android app. It opens the phone's browser, and a button there leads back to the app. Like
  fingerprint sign-in it needs `SCX_ANDROID_APP` on the server.
- Before a visitor chooses a sample account, a demo site says that it is only an example, that no real data may be
  entered and that it is used at one's own risk, with links to the terms of use and the privacy notice.
- The Android app carries the list of the libraries inside it with the full text of their licences. Its first page leads
  there, and `THIRD_PARTY_LICENSES.md` has the same list.
- A record of visits for the 90 days that Thai law asks of service providers: who connected, when, from which address and
  device, with which accounts, and what was opened, never what was typed. Every line is sealed, and only someone on the
  server can read it (`npm run traffic`). It is off until `SCX_TRAFFIC_LOG_DAYS` is set.
- On a demo server `npm run site-mode -- status` says when the demo data was last put back, whether that failed, and when
  the next time is.

### Changed

- The standard privacy notice, terms of use and cookie notice describe the systems as they are now, and follow the Thai
  rules of 2026 on requests for access. A real installation gets them as drafts to check and publish.
- The legal texts of a demo site name no person, address or provider, so nobody publishes a notice in the name of
  someone else.
- The guides were checked against the code. Among other things they no longer say that optional systems start switched
  off: most are on in a new installation. The data inventory names every system that keeps personal data, and the
  security guides cover the keys of phones, calendar links, the demo and the signing key of the app.

### Fixed

- A request to see the data held about a person is due within 30 days, also when the privacy office set a longer time.
- The contact, question and feedback forms of a demo site no longer promise a reply.
- The back office of a demo site no longer has an empty "Systems" tab.
- In the Android app the clock and battery of the phone could stay dark, and hard to read, on the dark head of a page that
  was slow to appear.
- In the Android app the clock and battery could not be read above dark pages on Android 8 and 9, nor on later phones
  whose Android System WebView is older than version 140.
- The Android app asks for an update when Google Chrome or Android System WebView is too old for the pages (older than
  version 113). It used to show a sign-in page that did nothing.
- A screen reader no longer reads out whole lists by itself while a page opens.
- On a slow phone or connection the note "Loading…" could show the internal name of the text instead of the words.
- After a sign-in of an account has changed, for example when it is first joined to a university account, its pages with
  personal data stay closed for 24 hours. Every page now says so, and until when. Closed pages used to say that the item
  was not found or deleted, or stayed empty.

## [1.2.0] - 2026-12-26

Updating from 1.1.0: back up first. What needs something from you is in
[docs/UPDATING.md](docs/UPDATING.md#changes-since-v100).

### Added

- System health shows the points of `npm run security:check` under "Ready for real students?", in Thai and English,
  without folder or account names. A site with demo data does not show the list.
- A test restore on the Backups page opens a sample of the encrypted data with the keys on the server. The test
  fails when data in the backup does not open, and System health warns when an uploaded file does not open.
- Uploaded files can be scanned for viruses with ClamAV: set `SCX_CLAMAV` in `.env` to the address of `clamd`. It is off
  until then. While the scanner does not answer no file is accepted, and System health says so.
- `npm run keys:rotate` also replaces the admissions key (`SCX_ADMISSIONS_KEY`), with applicants' details, documents and
  sign-in, and the form key (`SCX_FORM_KEY`).
- `npm run keys:rotate -- start --kind signing,audit` replaces the key of teacher signatures and grade approvals, which
  stay valid and are marked for staff, and the key of the change history, which goes on in a new file.
- The mobile app comes with its Android and iOS projects, icons and start pictures. Documents can be saved and, on
  Android, pages printed from the app; the back key goes back a page; the clock stays readable on dark pages. One sync
  puts your institution's app name, id and version in both projects. The iOS app has not been run on a device yet.
- The Android app can be built for any university: its own first page asks for the address of the system or opens the
  demo, only a Scholaryx server is accepted, and the server can be changed later (`"choose": true`, see `app/README.md`).
  Such an app is with this release, as an `.apk`.
  The phone gives a light touch when something was sent. `npm run release:android` also makes the `.aab` for Google Play.
- On an iPhone "Add to Home Screen" in Safari keeps the site with its own icon and without the browser's bars.
- `docs/APP-STORES.md`: how to give people the app without a store, and what the stores ask for.
- Pages are shorter and read faster. A long explanation is one line with "Read more"; parts used now and then (change
  password, dashboard settings, more filters, empty fields of a student record) open when you press them; on a phone the
  system health page opens only what needs a look. The arrow of a choice box keeps clear of its edge, and the buttons of
  a table row stay side by side.
- The bottom bar on phones holds what is used every day (students: timetable, documents, status; teachers: timetable,
  attendance, signing), and the shortcuts of the home page hold what is not on it. The menu has a "Students" group for
  advisees, records and admissions, and each page is listed once.
- In the mobile app filters stay on one line, cards are shorter, a sheet closes when it is pulled down, and the back
  button of an Android phone closes an open sheet before it leaves the page.
- In the mobile app the tab bar stays in place while the next page opens, pages fade into each other, the page title and
  search stay at the top, and the demo notice is one line that runs round (a tap stops it and shows it all). The picture on the start page opens
  your account, on the website too.
- The mobile app stays small to install and keeps the files of the pages that were opened on the phone, so they open the
  next time without asking the server about each file. Nothing is downloaded ahead, and a browser never loads the parts
  made for the app. Saved files go by themselves when the app is updated or they pass 100 MB, and "Clear files saved in
  the app" on the account page removes them without signing out (Android).
- The public pages of the university look like an app on a phone: one header row with a search that opens on a tap, a
  bottom bar (home, news, programs, contact, menu) and a menu sheet whose lists are folded. They still need no script.
  The notice of a demo site is one line there; a tap shows all of it.
- On a demo site the sign-in page no longer has a box of demo accounts: leave both boxes empty and press "Sign in", and
  a window offers them. Sixty people behind one address can use them within ten minutes (before: ten), so a whole class
  can try the demo together, and staff are no longer shown "Manage news", which a demo keeps locked.
- On a demo site nothing that visitors type or attach is shown to others: requests, messages, names, phone numbers,
  emails, links, pictures and files go through as usual and are saved as samples, and the page says so. One address can
  send 600 entries in ten minutes and the whole demo takes 5,000 until its reset. Current data and empty templates can
  be downloaded there, while importing files stays locked. Its privacy notice and terms say so, and office pages no
  longer show the settings tabs that a demo keeps locked.
- A demo site starts with a sample university that looks lived in: about fifty more accounts, and classes, requests,
  grades, fees and activities for every role. The sample student no longer has two classes at once. A demo that resets
  at each start makes its data again by itself when an update brings other sample data.
- Faculty websites can have one of nine colour themes and patterns, and seven new blocks: numbers, cards, people,
  tables, questions, quotes and picture galleries. Pictures in blocks can have a description in both languages, and a
  site can say that its pictures were made with AI.
- Slides of the university home page can have a heading and a text in each language, shown over the picture. Cards can
  lead to a page, and the home page and posts can say that their pictures were made with AI.
- A clip on a page can have a picture of its own. The clip is then downloaded only when a visitor plays it. A clip can
  also play by itself like a background: it starts when it is scrolled into view and repeats, without sound or buttons.
  It stays a picture for people who ask their device for less data.
- The picture of the public front page can fill the banner behind the heading, and the page can say that it was made with
  AI.
- The sample data of a demo site follows the date: once a week it is made again, so terms, timetables and appointments
  stay current.
- The try buttons of a demo sign visitors in as a random sample person of the position they pick, or as anyone. There are
  three more staff members and four more approvers, each with one position, and every sample teacher has a class.
- News categories are shown in the language of the page, with the names from the menu first.
- The demo has a fifth try button, Approver. The sample staff member and teacher also hold approval roles, so sample
  requests can be carried to their end. Steps that ask for a password show the published password of the sample account
  on a demo site.
- On the sign-in page the phone or browser offers a saved fingerprint or Face ID sign-in above the keyboard when the ID
  box is tapped, on iPhone too. The button stays.
- The mobile app starts in the language of the phone until the person picks one, also on its own first page, and what scrolls under the clock of the
  phone no longer mixes with it.
- In the Android app every place that takes a picture offers "Take a photo" next to the files on the phone. Before, the app
  could not open the camera at all. The app deletes the original photos it took at the next start, after an hour.
- `npm run release:android` takes a `"version"` in `app.json`, for an app with a number of its own.
- Fingerprint or face sign-in inside the Android app: set `SCX_ANDROID_APP` in `.env` to the app's id and the
  fingerprint of its signing key. `npm run release:android` in `app/` builds the signed app and prints that line.
- On a demo site visitors can try fingerprint or face sign-in with the sample student. Their passkeys go with the
  nightly reset, and only the ten newest are kept. The other sample accounts stay locked.
- `docs/SECURITY-REVIEW.md` for people outside the project who test Scholaryx. `SECURITY.md` says that nobody outside has
  tested it yet.
- A closed assignment can be opened again. An admissions round that is a draft can be deleted and an open one closed.
- A returned course registration can be changed and sent again.
- A round of admissions carries the academic year its applicants start in, and new student IDs take their year from it
  (new column `adm_rounds.academic_year`, added at start-up).
- An applicant who moves up from the waiting list gets an email with the last day to confirm.
- A student gets a notice when results come out or are changed, without the grade in it. A student in an integrity case
  reads a message written for them and opens the files they attached.
- Data tables turn into labelled cards on phones, and large text and forced colours keep everything readable.

### Changed

- Replacing the sections or enrolments of a whole term shows first what is added and removed, and saves only after that
  preview is confirmed. A script has to send the confirmation too: see `docs/UPDATING.md`, "Scripts that import class
  timetable files". Sections with grades, exams, attendance or other records are not removed.
- A class section, course or term that is in use cannot be deleted, and a section that clashes with another in room,
  teacher and time is asked about before it is saved.
- Cancelling a scholarship, announcing its results, closing a check-in or an assignment, and overwriting stored scores
  ask first and say how many are affected.
- A tuition award comes off the fees after the results of the scholarship are announced, not before.
- Check-in marks people late after 10 minutes when nothing else was set. Before, the limit was the closing time, so
  nobody was late.
- Approvals can be handed over only to someone who holds the same duty. Another choice is refused with the reason.
- Approvers see what a case is about in the approval box itself: courses, amounts, dates, reasons and files.
- Documents for students can be requested by students only.
- After signing in you come back to the page you asked for, and what was typed is kept when a session ends.
- Printed documents and spreadsheets follow the language of the reader.
- The Thai interface uses the same words everywhere.
- The public project takes no pull requests for now. The workflow that closed them is gone; the setting of the
  repository does it.
- The install scripts of the project's own demo server are no longer part of the download. The demo mode in
  **Admin → Systems → Site mode** and `npm run sample` stay.

### Security

- With several server processes on PostgreSQL, one two-step code, backup code, password link or invitation works once,
  also when it is sent to two processes at the same moment, and every wrong two-step code is counted. The links are kept
  in the database (new table `scx_signin_steps`).
- With several server processes on PostgreSQL, wrong passwords, two-step codes and admissions codes are counted together,
  so more processes give no more guesses. Waits, the addresses a person signed in from and who made a temporary password
  are kept in the database (new table `scx_attempts`), where one process can no longer overwrite another's.
- With several server processes on PostgreSQL, the second step of a sign-in, a passkey, the university account and a
  password proof may start in one process and end in another, and each works once. System health warns while more than
  one process runs.
- With several server processes on PostgreSQL, a change to settings, systems, roles or units and a pause of protected
  rights apply in every process from the next request. Before, a right that was taken away kept working in the other
  processes until they restarted, and saving settings in one process could undo a change made in another.
- With several server processes on PostgreSQL, the change history stays one unbroken chain. Before, System health could
  report it as changed although nobody had edited it. Secrets saved in two processes are both kept and reach every
  process without a restart, except the mail server and the bot check. On a busy server a process waits for its turn
  up to 20 seconds, and a turn is taken over only from a process that has ended or has held it for over a minute.
- "Forgot password" answers before it looks the account up, so the time of the answer does not tell whether the
  account exists.
- The public document check (`/verify`) takes at most 30 codes a minute and 500 a day from one address.
- PDF, Word, Excel and video files are checked in processes of their own, so a file built to be slow no longer holds
  up other people. A check that takes over 5 seconds or about 512 MB of memory is stopped without the server, and the
  file is refused.
- A sign-in code for applicants works for 10 minutes at most. A longer time that was set before becomes 10 minutes.
- Wrong codes and code requests of applicants are counted per address and email first, so someone who only knows an
  applicant's email can no longer stop them from signing in from one address. A code ends after 5 wrong tries from
  one address or 15 in all. The answer to a code request goes out before the email is looked up, a sign-in that
  worked is not counted, and the bot check (when it is on) also covers entering the code.
- A "forgot password" link or invitation that was ended, or an email or password changed, while the link was being
  used no longer sets a password.
- "Forgot password" emails are counted per address and account first (3 an hour) and 6 an hour per account in all, so
  someone else asking from one address can no longer keep the owner from getting a link.
- A "forgot password" link works only while the password it was asked for is still the one of the account, so a link
  sent while a temporary password is being dropped sets nothing.
- Links and codes that are refused because the total of an account or email is used up no longer count against the
  person who asked.
- When two university accounts are bound to one person at the same moment, the first stays and the other is refused.
- A cell in a CSV file that holds a formula after spaces or a line break is kept as text too, and so is one in an Excel
  file after control characters.
- Registration staff can no longer list carts that students have not submitted.
- On PostgreSQL, applicant sign-in codes asked for at the same moment leave only one that works.
- One person keeps at most 10 passkeys, also when several are added at the same moment.
- The Microsoft tenant number of personal accounts is refused like the other shared tenants.

### Fixed

- The fee forms send again: payment slips, installment requests, invoices, payments, corrections and the other finance
  forms did nothing when they were sent.
- An application for admission can be saved, sent and withdrawn after it was refused once, attaching a file keeps what
  was typed, and nationalities, countries and earlier schooling are shown by name.
- Scores that are typed stay when saving is refused, and a comment is saved without a score.
- Teachers who share a section see it in grades, attendance and assignments.
- Settings and page editors keep what was typed when a picture is added, and ask before unsaved changes are dropped.
- Approving a document request before the document was issued warns that the student gets nothing to download.
- Signing and staff pages ask for the password when a step needs it.
- The front page fits one screen when the links to the policies are in its footer.
- The grade settings no longer cut off their table on narrow and medium screens.
- Lists and approval boxes show names instead of internal codes.
- The list of notifications, the menu sheet, the window that asks for your password again and the import panel have
  their style on every page. On up to 38 pages parts of them stood without any space or frame.
- A wide table no longer pushes the filters of the class lists, registration and thesis pages past the edge of a phone.
  A teacher can open a class for attendance without scrolling the table sideways.
- Someone who may only view graduation requests no longer sees an export button that the server refuses.
- A returned or rejected case no longer says "Approved, but …" while the system is still acting on it, and a total of
  0 credits is not shown when the credits of a course are not known.
- "null" is no longer printed under the list of integrity cases, and notices show dates in words.
- In the mobile app "Try again" on the page shown without a connection opens the server again; before, the button did
  nothing and the page had no colors or logo. Fingerprint sign-in is offered in it only when it can work.
- The Android app shows "Can't reach the system" only without a connection or while the server is down, with the cause in
  small letters. Before, it also covered every page the server answered with a refusal, such as "not found", and behind
  Cloudflare it came up at the touch of any link: Cloudflare asks the phone to fetch the next page early (Speed Brain)
  and refuses that request itself.
- Pressing "Sign in" before the page has finished loading, or after its script failed to load, no longer ends on an
  error page.
- In the mobile app the banner of a demo site no longer lies under the clock of the phone.
- The daily limit of activity sign-ups holds when several are sent at the same moment.
- Uploading too many files at once asks to wait 5 seconds, not 83 minutes.
- "Approve" in the inbox (one case or several), on the grade pages, and "Sign" for teachers do their work again after
  the question "Please confirm". Before, pressing yes there did nothing.
- A long faculty website can be saved again. Opening another page in the site editor no longer hides pictures or fails
  on e-mail addresses.
- Large Excel files are read faster, so a list near the size limit is less likely to be refused on a slow server.
- On university pages, text after a pasted drawing is no longer lost, and links with `&tab=` or `&colon=` in their
  address stay as they were typed.
- A text cut at its longest no longer ends in half an emoji.
- The things to read or accept follow a change of role at once, not after a minute.
- A scholarship that is cancelled at the same moment as its last approval gives no award and no fee credit, and one
  that was just awarded is not cancelled.
- An installment plan is not approved when the invoice was paid in part or changed while it was being decided; the
  student is told and can ask again.
- A waiting request for a room or equipment that was turned off can be refused.
- Leaving the waitlist of a course, or being moved in it or taken off it by staff, no longer undoes a place approved at
  the same moment.
- A seat offered from the waitlist is held once and only for someone who still waits: not again for a student who just
  gave it back, nor for one who has just been enrolled. The waitlist also stays within its limit.
- Leaving the waitlist while confirming an offered seat leaves no approval open without its seat, and a registration
  request that fails part way gives its seats back.
- A booking cancelled or out of time while it is being approved ends the same way as its approval, and no approval is
  left waiting for a booking that is gone. A room or item changed or closed while it is being booked is no longer booked
  under its old rules. On PostgreSQL, a booking approved at once keeps its approval time.
- A scholarship application can no longer be started or sent at the moment the scholarship closes or is cancelled.
  Withdrawing one while it is being sent leaves no approval waiting, and a committee score saved at the same moment is
  kept. On PostgreSQL, the same application sent twice returns the first one instead of an error.
- A scholarship application is not sent when one of its documents is no longer stored, and a document attached during
  the daily clean-up stays.
- A replacement invoice charges added items at their price when the correction was asked for. A correction of an unknown
  kind is refused as invalid instead of a server error.
- On PostgreSQL, two bank files that share students no longer stop each other.
- Photos, assignment files, activity and record evidence, scholarship documents, payment slips and webhooks sent at the
  same moment stay within their limits. Record evidence that is being attached is not removed by a clean-up, and an
  upload no longer fails when the person's last old file is removed at the same moment.
- A photo of a problem report, an assignment file, activity evidence or a payment slip that is attached during the daily
  clean-up is no longer removed.
- A student who holds a seat offered from the waitlist and gets a place in the course through another request takes one
  seat, not two, and the offer is closed. The last seat, held for that student, is theirs instead of counting as full.
- On university pages, text after an embedded object is no longer lost.
- An email asked for just before the person closes the page is still sent.
- The daily limit of activity sign-ups is no longer forgotten for everyone when very many people sign up.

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
