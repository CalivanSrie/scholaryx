# Updating Scholaryx

This guide is for the people who run a Scholaryx installation. It starts at **v1.0.0**, the first public
release. v1.0.0 is the baseline: what it does is described in [FEATURES.md](FEATURES.md),
[web/README.md](../web/README.md) and [SECURITY.md](../SECURITY.md). Each later release that needs something
from you gets an entry under [Changes since v1.0.0](#changes-since-v100).

Two rules hold for every command in this guide:

- Run `npm run …` and `node scripts/…` in the `web/` folder. The top of the repository has no `package.json`,
  so the same commands fail there.
- Commands that set an environment variable for one command are written for bash (`NAME=value command`). In
  PowerShell write `$env:NAME = 'value'; command; Remove-Item Env:NAME`. Both forms are shown where it matters.

## What is the system and what is yours

An update replaces the system. It never touches your data, which lives outside git.

**The system** is everything `git pull` replaces: `web/server`, `web/public`, `web/views`, `web/scripts`,
`web/config`, `app/` and `docs/`. Do not edit these files on an installation you only run: put your changes
where [Your own settings](#your-own-settings) says. If your university changed the code, see
[Updating an installation you changed (a fork)](#updating-an-installation-you-changed-a-fork).

**Your data** is never in git and never replaced by an update:

| What | Default place | Move it with | Encrypted at rest |
|---|---|---|---|
| Installation settings | `.env` at the top of the repository (`web/.env` is read too) | real environment variables win over it | No |
| Private folder: keys and secrets (`secrets.env`), back-office settings (`settings.json`, `settings.previous.json`), your config files (`config/*.json`), sessions, change history, mail queue, job runs, site mode, the demo data set (`demo/`), the list of backups (`backups.json`), waiting "Download my data" copies (`step10/exports/`) | `scholaryx-private/` at the top of the repository | `SCX_PRIVATE_DIR` | No: it holds the keys that open the rest. The data export copies inside it are encrypted |
| Main database | PostgreSQL (`SCX_DB_URL`), or `web/data/db.json` while trying it out | `SCX_JSON_FILE` | In part: some fields are sealed with keys from `secrets.env` (for example student record details, request contacts, advisor notes and two-step secrets); the rest is plain |
| Uploaded files | `web/data/uploads/` | `SCX_UPLOAD_DIR` | Yes, except some older files: see the list below |
| Blank forms that staff uploaded | `web/data/files/` (`tpl-*`) | `SCX_FORMS_DIR` | No (students download them) |
| University, faculty and unit pages with their pictures and clips | `web/data/site/`; with PostgreSQL also in the database, which wins at start-up | `SCX_SITE_DIR` | No (they are public) |
| Admissions | its own PostgreSQL database (`SCX_ADMISSIONS_DB_URL`), or `admissions.json` next to the json file | `SCX_ADMISSIONS_JSON_FILE` | Applicants' details and documents, with `SCX_ADMISSIONS_KEY` |
| Backups | `scholaryx-backups/` at the top of the repository; admissions backups in its `admissions/` folder | `SCX_BACKUP_DIR` | Only with `SCX_BACKUP_KEY` in `secrets.env` |

Files in the upload folder:

- **Encrypted with `SCX_FILES_KEY`:** request files, profile pictures and student record photos.
- **Encrypted with `SCX_RECORDS_KEY`:** evidence for record changes, leave, special assistance, credit transfer
  and academic integrity cases, fee payment slips, scholarship and activity documents, assignment hand-ins and
  problem-report photos (each with a small file beside it that holds its original name) and final thesis files.
- **Encrypted with `SCX_ADMISSIONS_KEY`:** applicants' documents (`admissions/`).
- **Not encrypted when version 1.0.0 stored them:** assignment hand-ins (`step8/assignments/`), problem-report
  photos (`step9/issues/`) and final thesis files (`<person>/thesis/`). They still open, and
  `npm run uploads:organize` encrypts them. They are never served as plain files: downloads go only through
  routes that check the right.

Older backups keep the files as they were then, so protect the upload folder and its backups with disk or backup
encryption too.

Without the keys in `secrets.env`, encrypted files cannot be opened. A backup of the uploads without the private
folder is not a backup.

## Before you update

- Read the release notes and every entry in [Changes since v1.0.0](#changes-since-v100) between your version
  and the new one.
- Scholaryx needs **Node.js 24 or newer**; 26 is recommended. When a release needs a newer Node.js, install it
  on the server first.
- The server is stopped while you update. Pick a quiet time.
- If you can, try the update first on a copy: a second checkout whose `.env` points at copies of the database
  and of the folders above.

## Standard update

1. **Write down the version you run now**, so you can go back. In the top folder of the repository:
   ```bash
   git rev-parse HEAD
   ```
2. **Stop the server** (`systemctl stop scholaryx`, `pm2 stop scholaryx`, or however you run it). A backup
   taken while it runs can catch files half-written, and `git pull` replaces pages and scripts that a running
   server still uses.
3. **Back up** everything in the table above that you use, the database first:
   - PostgreSQL: `npm run db:backup` in `web/`. It also backs up the admissions database. It works only with
     PostgreSQL: without `SCX_DB_URL` it stops with "Set SCX_DB_URL first."
   - json file: copy `web/data/db.json` (and `admissions.json` if you use admissions), or the files that
     `SCX_JSON_FILE` and `SCX_ADMISSIONS_JSON_FILE` name.
   - Then copy the folders: the private folder, `web/data/uploads/`, `web/data/files/` and `web/data/site/` (or
     where you moved them), and `.env` (and `web/.env` if you use it). The private folder comes after the
     database backup because its `backups.json` lists that backup, and only a listed backup can be restored.

   Keep the database backup and the folders from the same moment. With PostgreSQL the server makes
   `web/data/site/` equal to the database at start-up, so pages put back only as files are replaced by the
   database's copy.
4. **Get the new version**, in the top folder of the repository:
   ```bash
   git pull
   ```
   To move to a tagged release instead: `git fetch --tags`, then `git checkout v1.x.y`.
5. **Install the exact packages**, on every installation (json file or PostgreSQL):
   ```bash
   cd web
   npm ci
   ```
   `npm ci` installs exactly the lock file (checked by sha512); do not use `npm install`. If you build the
   mobile app, run `npm ci` in `app/` too before the next build.
6. **Run the checks** on the new version, still in `web/`:
   ```bash
   npm run check
   ```
   They use a throwaway copy, never your data. If they fail, do not start the new version: [go back](#going-back).
7. **Only with `SCX_DB_AUTO_UPGRADE=0`:** bring the tables up to date as the table owner now, before the start
   ([how](#when-the-database-user-may-not-change-tables)).
8. **Start the server** (`systemctl start scholaryx`, `pm2 start scholaryx`, or `npm start` in `web/`). Read
   the start-up log: it names anything it refused or could not do.
9. Open **System health** (`/system-health`) and check that nothing shows a problem.

## Going back

If the checks fail, or the new version does not start or does not work:

1. Stop the server.
2. Go back to the version you wrote down. In the top folder:
   ```bash
   git checkout <commit>
   cd web
   npm ci
   ```
   `<commit>` can also be the old tag.
3. If the new version had started, put your backup back before you start the old version. Data written by a
   newer version may not be readable by an older one (for example new password hashes or page formats).
   Changes made after the backup are lost. In this order, as
   [Restoring the main database and the folders](#restoring-the-main-database-and-the-folders) explains:
   - First the folders (private folder, uploads, forms, site), but **keep the current `backups.json`**, and
     `.env` if you changed it.
   - Then the main database. PostgreSQL: in `web/`,
     `npm run db:restore -- --file <name> --yes-replace-all-data`, with the name of the backup you made in step 3
     of the standard update. json file: copy your saved `db.json` back.
   - Then admissions, if you use them. PostgreSQL: see
     [Restoring the admissions database](#restoring-the-admissions-database). json file: copy your saved
     `admissions.json` back.
4. Start the server.

If the new version never started (the checks failed at step 6 of the standard update), your data was not
touched and step 3 above is not needed. To try the new version again later, check out your branch again (`git checkout main`) and start from
step 2 of the standard update.

## Changes since v1.0.0

Each release that needs something from you adds one entry here, oldest first: the date, the version, what changes
and what to do.

### 1.1.0 (2026-12-22): assignment hand-ins, problem-report photos and thesis files are encrypted

New files of these three kinds are stored encrypted with `SCX_RECORDS_KEY`, with their original names. Files that
version 1.0.0 stored still open, but stay unencrypted until you do this once:

1. Back up the database, the upload folder and the private folder.
2. Start the new version once, so that it makes `SCX_RECORDS_KEY` if it is missing, then stop it.
3. In `web/`, as the user the server runs as: `npm run uploads:organize`. It writes each encrypted copy next to
   the file, reads it back, and only then puts it in place of the file. You can stop it and run it again. A file
   that does not match what was uploaded is left as it is, and named at the end.
4. Start the server, and back up the upload folder and the private folder again.

Version 1.0.0 cannot open files stored or encrypted by this version. To go back, put back the upload folder from
the backup made in step 1.

### 1.2.0 (2026-12-26): timetable scripts, late check-ins and admissions adapters

- **Scripts that import class timetable files.** A file of sections or enrollments that takes something away is refused
  until its preview is confirmed. Change the script as in
  [Scripts that import class timetable files](#scripts-that-import-class-timetable-files).
- **Class attendance.** Check-in now marks people late after 10 minutes, where it was 15. Settings you saved yourself
  stay as they are: if yours has the same number for "Late after (minutes)" as for the time check-in stays open, nobody
  is ever late, so look at it once.
- **A fork with its own admissions adapter** has to add `deleteRound` and keep `academicYear` of a round
  (`web/server/db/ADMISSIONS_CONTRACT.md`). Without `deleteRound` admissions do not start.

### 1.3.0 (2026-12-27): notifications on the phone, a calendar file and new legal texts

- **PostgreSQL gets the table `scx_notice_keys`.** The server adds it at start-up. If yours may not change tables, do it
  yourself as in [When the database user may not change tables](#when-the-database-user-may-not-change-tables).
- **New drafts of the legal texts.** The standard privacy notice, terms of use and cookie notice now also describe
  notifications on a phone and their cookie `scx_notices`, passkeys, calendar links, the bot check, connected systems,
  payment slips, leave with medical certificates, what the app keeps on the phone, backups, and the times the Thai rules
  of 2026 give for answering a request. A real installation gets them as drafts and keeps showing the text it published.
  Compare them with yours in the privacy office and publish what fits, before people turn notifications on. The
  templates are not legal advice.
- **A request to see one's own data is due within 30 days**, also when the privacy office set a longer time. Requests
  that were sent before the update keep the date they had, so look at the open ones once.
- **A record of visits, if you need one.** Thai law asks service providers to keep traffic data for at least 90 days. If
  your web server or network does not do it already, set `SCX_TRAFFIC_LOG_DAYS=90` in `.env`, after your privacy notice
  says so ([SECURITY.md](../SECURITY.md#11-other)). It is off until then.
- **Demo sites.** The legal texts of the demo no longer name anybody, because other people run demos too: say who runs
  yours where you link to it. Its banner, the window with the sample accounts and the three public forms now warn that it
  is only an example.
- **The Android app.** Notifications, "Add to my calendar" into a calendar app and Google sign-in need app 1.3.0. Google
  sign-in also needs `SCX_ANDROID_APP` on the server ([app/README.md](../app/README.md)). Older apps keep working without
  them. If you build your own app, build it again.
- **A fork with its own database adapter** adds the methods under "Optional: notifications on a phone" in
  `web/server/db/CONTRACT.md`. Without them the switch is not shown.

### 1.4.0 (2027-01-02): a security round

- **Update soon.** Until 1.3.0, a long message of spaces on the public contact forms could hold up the server without a
  sign-in, the server stopped when PostgreSQL closed a connection that was not in use, and a prepared Word file could pass
  the upload check.
- **The first sign-in after the update takes a little longer**, once for each person, because the password hash is made
  stronger. Each one worked out takes about 32 MB of memory, two at a time.
- **Passwords of more than 256 characters** no longer work, because the rest was cut off before without a word. Those
  people use "Forgot password", or an administrator sets a new one.
- **Teachers are signed out after 60 minutes without use.** To keep the old way, set `session.idleMinutes.teacher` to `0`
  in `app.json` of the private folder.
- **Administrators with two-step sign-in on** are asked for the password and a code when they change how somebody signs in.
  Tell the help desk to have the authenticator app at hand.
- **More mail about security.** Owners of accounts hear of changes to their sign-in and of unusual sign-ins. Check that mail
  is set up, and tell people that these letters are real and never ask for a password.
- **Links to the university sign-in on other websites** lead to the sign-in page, where people press the button once more.
- **Programs that read the server log:** every line now starts with the time in UTC and a level.
- **Programs and pages of your own** that ask for `/i18n/`, `/.well-known/`, styles, scripts or pictures over plain http get
  403. Use https. Files of your own in `web/public` are sent only if their kind is in `MIME` of `server/lib/static.js`.
- **Roles of your own** need the right "Ask for documents and follow own requests" to send, open or cancel requests. The built-in roles have
  it.
- **Links on other websites to an address under `/api/`** that needs a sign-in no longer work; link to the page instead.
- **Several proxies in a row:** check `SCX_TRUST_PROXY_HOPS`; only the part of `X-Forwarded-Host` and `X-Forwarded-Proto`
  that your own proxy added counts.
- **The Android app.** Version 1.4.0 refuses unencrypted connections and is not copied to a new phone; people sign in again
  there. Older apps keep working.
- **Stop every server process before the update,** also when several serve one site: an older process does not know the new
  hashes and seals. Back up the database, the uploads and the private folder **together**, and restore them together.
- **Going back to an older version** needs that backup. Older versions cannot open backup files made by this one, backup codes
  made or strengthened by it, or data sealed with a key typed by hand or with `SCX_SEAL_CIPHER` and `SCX_SEAL_MAC`.
- **PostgreSQL gets the column `sso_unlinked` in `scx_users` and three indexes.** The server adds them at start-up. If
  yours may not change tables, do it yourself before the first start as in
  [When the database user may not change tables](#when-the-database-user-may-not-change-tables).
- **Older data is encrypted at the first start.** Values in the database are done before the server takes requests, files in
  the background; the log says how many, and names what it could not encrypt. When nothing is left, data that is not
  encrypted is refused. `npm run db:restore` and `npm run db:from-json` take care of that for the database. After you put an
  older database or older files back in any other way, stop the server and run `npm run uploads:organize -- --restored`;
  without it, what is not encrypted in them is not read (nothing is deleted).
- **Teachers set up two-step sign-in** at their next sign-in, like administrators and staff. To keep the old rule, set
  `security.twoFactor.requiredRoles` to `["admin", "staff"]` in `app.json` of the private folder before you start.
- **New administrators wait for a second administrator.** With only one, run `npm run admin:confirm` on the server.
- **Resetting a password sends a link** once email and the site address are set up, and the administrator sees no password. A
  program of yours that calls `POST /api/admin/users/:id/password` gets `{ "sent": { "email", "hours" } }` instead of
  `{ "temporaryPassword" }`. If the address of the account is wrong, change it first.
- **University sign-in.** Open Admin → Security and save once, so that the exact name of the provider is kept. If you use
  `trustSso`, people with two-step sign-in are asked for their code again unless the provider says that it asked for a second
  step; list the values yours sends in `security.twoFactor.ssoTwoStepValues`.
- **A session belongs to one browser.** Programs that take a session cookie must send the same `User-Agent` as at the sign-in.
- **Each person may keep 5 GB and 5,000 files.** Who has more cannot add any until you raise `SCX_UPLOAD_TOTAL_MB` or
  `SCX_UPLOAD_TOTAL_FILES`. Nothing is deleted because of the limit.
- **PDF and Word files that name their author** are kept only after the sender agrees. Programs that upload get
  409 `file_details` and repeat the call with the header `X-Scholaryx-Keep-Details: 1`.
- **A new rule for how long data is kept** covers files for credit transfer, theses and integrity cases that nothing uses. It is
  off until you turn it on, and a file it deletes cannot be brought back, so make a backup of the uploads first.
- **New edition of the cookie notice.** A real installation gets it as a draft: on https every cookie now begins with `__Host-`.
- **Optional:** a copy of the logs on another computer (`SCX_LOG_TO`), https up to the server itself (`SCX_HTTPS`), secrets from
  a key vault (`<name>_FILE`), strict mode (`SCX_STRICT`), and host names of their own for the public website and for
  applicants (`SCX_WEBSITE_URL`, `SCX_APPLY_URL`). All are off; `.env.example` describes them.
- **A fork with its own database adapter** reads `web/server/db/CONTRACT.md` again. Without `listUnsealedValues` and
  `replaceUnsealedValues`, values that are not encrypted are still read and the log says so; without `withUploadTurn`,
  `sendRegRequest` and `closeRegRequest` the server works as before.

## Database changes at start-up

The server brings your data up to date when it starts. It only adds; nothing is deleted unless an entry under
[Changes since v1.0.0](#changes-since-v100) says so.

- **PostgreSQL:** new tables, columns and indexes are added (`CREATE … IF NOT EXISTS`,
  `ADD COLUMN IF NOT EXISTS`). Running it again changes nothing. On a very large table the first start after an
  update can take longer.
- **json file:** missing parts are filled in.
- **Admissions database:** its `adm_*` tables from `server/db/schema.admissions.postgres.sql` are added the same
  way. The main database holds no admissions tables.
- A table update that fails is an `ERROR` line in the log (`[db:postgres] ERROR: …` or `[db:admissions] ERROR: …`)
  and a failing database on System health. The server still opens, but newer pages may fail until the tables
  are brought up to date and the server restarts.
- **Your own database adapter:** the methods each system needs are in `web/server/db/CONTRACT.md` and
  `web/server/db/ADMISSIONS_CONTRACT.md`. A missing required method stops the server; without the methods of an
  optional system, that system stays off.

### When the database user may not change tables

Set `SCX_DB_AUTO_UPGRADE=0` in `.env` when the database user in `SCX_DB_URL` may not create or change tables.
Then the server adds nothing at start-up, and at every update you do it yourself **after `npm ci` and before
you start the server**, as the owner of the tables. A variable set for one command wins over `.env` and
`secrets.env`, so the owner's password never has to be saved in a file:

```bash
cd web
SCX_DB_URL='postgres://OWNER:PASSWORD@HOST:5432/scholaryx' npm run db:postgres
```

```powershell
cd web
$env:SCX_DB_URL = 'postgres://OWNER:PASSWORD@HOST:5432/scholaryx'; npm run db:postgres; Remove-Item Env:SCX_DB_URL
```

`npm run db:postgres` is safe to run again. It does not touch the admissions database. If you use admissions on
PostgreSQL, also run the admissions schema on the **admissions database only** (never the main one), as that
database's owner (`psql` asks for the password; the same line works in PowerShell):

```bash
psql -h HOST -U OWNER -d scholaryx_admissions -f server/db/schema.admissions.postgres.sql
```

### Keys checked at start-up

- `SCX_FILES_KEY` and `SCX_2FA_KEY` are checked against the files and two-step secrets already stored. A missing
  or wrong key stops the server with a `[vault] SCX_…_KEY …` line and changes nothing: put the line back into
  `secrets.env` from the backup of the private folder and start again. A new key is made only on a new
  installation with no data.
- `SCX_RECORDS_KEY` is not made again while student records sealed with it exist. When it is missing, the server
  starts, student records answer `503` and the rest of the site works. A key that does not match refuses every
  record change with `503 records_key_mismatch`. Either way: stop the server, put the `SCX_RECORDS_KEY` line
  from the backup of the private folder back into `secrets.env`, and start again.
- `SCX_ADMISSIONS_KEY` and `SCX_BACKUP_KEY` are never made for you. Keep a copy of each apart from the backups.
- When `key-rotation.json` is in the private folder, a key replacement stopped part way and the server does not
  start: run `npm run keys:rotate -- finish` again. Replacing keys is described in SECURITY.md, section 5.

## Your own settings

Put your changes in one of these places. `git pull` replaces none of them:

| What | Where |
|---|---|
| Sign-in, email, networks and limits, systems on or off, languages, roles | the back office (`/console`) |
| Name, logo, colours, support email, site address, port, database, switches | `.env`: `SCX_APP_NAME`, `SCX_LOGO`, `SCX_PRIMARY_COLOR`, `SCX_PRIMARY_STRONG_COLOR`, `SCX_ACCENT_COLOR`, `SCX_NAVY_COLOR`, `SCX_SUPPORT_EMAIL`, `SCX_PUBLIC_URL`, `PORT`, `SCX_DB_URL` and more; every name is explained in `.env.example` |
| Secrets and keys | `secrets.env` in the private folder (the back office writes the ones it offers there) |
| Any other value of `web/config/app.json`, `branding.json` or `database.json` | a file with the same name in `<private folder>/config/`, for example `scholaryx-private/config/branding.json` |

- `web/config/*.json` hold the defaults and belong to the system. Do not edit them: `git pull` stops on local
  changes. A file of the same name in `<private folder>/config/` is laid over the default: objects merge key by
  key, and any other value (text, number, list) replaces the default. It must hold one JSON object. Restart
  after changing it.
- `settings.json` in the private folder holds what the back office saved, with the same keys as
  `config/app.json`. You may edit it with the server stopped.
- **Undo the last back-office change:** every save keeps the version before it as `settings.previous.json`.
  Stop the server, copy `settings.previous.json` over `settings.json`, and start again.
- **Brand colours:** in `.env` as `#rrggbb`; in `config/branding.json` as `#rgb` or `#rrggbb`. A colour below the
  WCAG 2.2 AA contrast is refused at start-up (`[branding] colors.<name> … refused`) and the default is used.
- **Network limits** have floors in the back office: at least 60 calls a minute per account and 30 per address,
  5 uploads and 10 downloads per window, 3 wrong sign-ins per account and 5 per address. To go lower anyway,
  edit `security` / `network` in `settings.json` with the server stopped. A `windowMinutes` or
  `loginWindowMinutes` that is not a number of minutes above 0 and at most 7 days falls back to its default.
- **Email limits:** notices that protected access was paused have an hourly allowance of their own,
  `SCX_MAIL_MAX_SECURITY_PER_HOUR` (default 30), on top of `SCX_MAIL_MAX_PER_HOUR`. If your mail provider allows
  fewer emails an hour, lower both so their sum fits.
- **Default language:** English is the built-in default. Your choice is the `languages` setting, saved once at
  the first start and changed in **Admin → Systems → Languages**. To start in Thai, pick Thai there, or put
  `"languages": { "enabled": ["en", "th"], "default": "th" }` in `settings.json` in the private folder, or set
  `"locale": "th"` in `<private folder>/config/branding.json` before the first start (read only while
  `languages` is not set yet).
- **Currency:** fees use one ISO 4217 currency per site, set in the fees office settings (`/fees-office`, root
  unit; default THB). It is locked once the first invoice exists (`409 currency_locked`). PromptPay QR codes work
  only with THB. Statistics files write money in the site currency, as a number with two decimals.
- **Time zone:** dates and times show in the university's time zone (`academics.timezone`, Academics settings).
- **Systems:** switch them in **Admin → Systems**. `SCX_FEATURES_OFF=app,sso` in `.env` keeps chosen systems off
  whatever the back office says. A system that is off keeps its data and shows it again when switched on.
- **Live site:** on a live site (an https `SCX_PUBLIC_URL`, or `NODE_ENV=production`) the server does not start
  with settings meant only for automated checks. The log names the setting; SECURITY.md lists them.

## Server commands for operators

Stop the server before every command here that changes data. These commands refuse while a server of this
installation runs: a running server keeps the note `site-mode.server` in the private folder (a note left by a
server that was killed is ignored).

### First holder of a protected right (`grant:confirm`)

Protected rights (`records.*` and the others in the set `PROTECTED` of `web/server/lib/permissions.js`, such as
the grade review and approval rights, `access.audit`, `privacy.manage` and `admin.integrations`) are given only
after someone who already holds the right over that unit confirms it in Approvals, with their password. On a
fresh installation nobody holds them yet, and the web never gives a right to its first holder, because it
cannot tell who controls a new account. So the first holder is confirmed on the server:

1. In the back office, give the role (for example Registrar) to the first person. The form says that the first
   holder waits for the server and shows the case reference `WF-XXXXXXXX`.
2. Stop the server. In `web/`, list the waiting cases and show what one gives:
   ```bash
   npm run grant:confirm -- list
   npm run grant:confirm -- confirm WF-XXXXXXXX
   ```
   It prints the account, role, unit and rights the case gives, and a code. Names are printed with control and
   text-direction characters shown as `[U+XXXX]`.
3. Check what it shows, then give it with the printed code:
   ```bash
   npm run grant:confirm -- confirm WF-XXXXXXXX --yes=<code>
   ```
   A plain `--yes`, or the code of anything else, changes nothing. A case that changed after it was shown is not
   confirmed.
4. Start the server. From then on, holders confirm the next people in Approvals.

Use the same commands when **nobody can confirm any more** (every holder left). They refuse while anyone in the
system could still confirm. Every confirmation is in the change history (`grant_first_holder`,
`grant_confirmed_on_server`). A request made while every possible confirmer is paused (see below) waits and
reaches their Approvals when the pause ends.

### Pauses of protected rights (`account-holds`)

When someone other than its owner changes how an account signs in (a temporary password, a two-step reset,
removed passkeys, a new email, a set-password link sent again, the account turned back on, a university sign-in
linked from outside the account's own session), the account's protected rights answer "no" for 24 hours.
Changing a sign-in source (the university sign-in, the directory sync, the mail server, the site address) pauses
them for every account that can sign in that way. No web page lifts or shortens a pause. On the server, with the
server stopped, in `web/`:

```bash
npm run account-holds -- status
npm run account-holds -- lift <ID or email>
npm run account-holds -- lift-source sso
npm run account-holds -- lift-all
```

`lift-source` takes `sso`, `directory` or `mail`. For the demo data set, put `--demo` **after** `--`, at the end:

```bash
npm run account-holds -- status --demo
npm run account-holds -- lift-all --demo
```

npm keeps every option written without `--` in front for itself. When that happens with `--demo`, the script
changes nothing and prints the command to use instead. The other `npm run` commands that change data do the same
with their own options, such as `npm run keys:rotate -- start --dry-run`.

### Other commands that need the server stopped

- `npm run create-admin` makes an admin account (it asks for the ID, email, name and password). Use it when no
  admin can sign in any more.
- `npm run uploads:organize` moves files stored in an older layout into the current one and encrypts them in
  place.
- `npm run db:restore`, `npm run keys:rotate`, `npm run reset-demo` and the [sample data](#sample-data) scripts.

The full list of commands is in [web/README.md](../web/README.md), "Commands".

## Backups and restore

- **Backups page** (`/backups`, right `admin.backups`): scheduled backups, test restores and the number kept.
  SECURITY.md, section 5, explains the settings (`SCX_BACKUP_KEY`, `SCX_RESTORE_TEST_DB_URL`, `PG_BIN`).
- **A test restore also opens encrypted data.** It takes a few encrypted values from the restored copy (student
  records, issued documents, two-step sign-in and others) and opens them with the keys in the private folder.
  If one does not open, the test fails and names the key. Usually `secrets.env` does not hold the key the data
  was encrypted with; for a backup from before a key change, the old key is in `retired-keys.txt`. It also opens
  a few uploaded files. Those are not part of the backup, so a file that does not open is a warning in System
  health and the backup still counts as good. A test looks at a sample, not at everything.
- **`npm run db:backup`** (PostgreSQL only) uses the same code as the page: one backup at a time, encrypted with
  `SCX_BACKUP_KEY` when it is set, listed in `backups.json` in the private folder. `SCX_BACKUP_KEEP` sets how many
  it keeps (default 14); the newest backup that passed a test is always kept. It also backs up the admissions
  database into `<SCX_BACKUP_DIR>/admissions/` (by default `scholaryx-backups/admissions/`).
- **json file:** the Backups page makes snapshots of it too (and of `admissions.json`); otherwise copy `db.json`
  (and `admissions.json` if you use admissions) with the server stopped.
- Backups never include the folders or the settings file. Right after the database backup, copy the private
  folder, the uploads, the forms, the site pages and `.env` (and `web/.env` if you use it) yourself. Keep a copy
  of the backup folder on another machine too.
- Nothing is restored from the web, and backup files are never downloaded.

### Restoring the main database and the folders

Keep the server stopped until the last step, and use folders and a database backup from the same time.

1. **On a new machine only:** install the version the backup comes from (`npm ci` in `web/`), and put back
   `.env` and the backup folder. For PostgreSQL, make an empty database and a database user with the same name as
   before, because the restore gives the tables back to that user.
2. **Put back the folders first:** the private folder, the uploads, the forms and the site pages. Move each
   current folder aside, outside the repository, instead of copying over it. `npm run db:restore` needs the
   private folder: it reads the list of backups (`backups.json`) and `SCX_BACKUP_KEY` (`secrets.env`) from it.
   - **On the same machine, keep the current `backups.json`:** copy it from the private folder you moved aside
     into the one you put back. It also lists the backups made since then; with the older list they can no longer
     be restored. Use the saved `backups.json` only when the current one is lost.
   - On a new machine, use the saved one.
3. **Restore the main database**, in `web/`:
   ```bash
   npm run db:restore -- --file <name> --yes-replace-all-data
   ```
   It takes any finished backup in `backups.json`, made by `npm run db:backup` or on the Backups page:
   PostgreSQL (`.dump`), json file (`.json`), and either one encrypted (`.enc` at the end), which needs the
   `SCX_BACKUP_KEY` it was made with. It refuses while the server runs, on the demo data set, and for a file that
   is not in `backups.json`, whose sha256 differs or that is from the other kind of database. It backs up the
   current main database first and adds that backup to `backups.json`. With PostgreSQL it also backs up the current
   admissions database into `<SCX_BACKUP_DIR>/admissions/`, but never changes it; if that backup fails (on a new
   machine the database may not exist yet), it says so and goes on.
   - With `SCX_DB_AUTO_UPGRADE=0`, set `SCX_DB_URL` to the owner of the tables for this one command
     ([how](#when-the-database-user-may-not-change-tables)).
   - A `db.json` you copied by hand is not in the list: with the server stopped, copy it back yourself.
4. **Restore admissions**, if you use them, as described below.
5. Start the server.

### Restoring the admissions database

There is no restore command for the admissions database, and the steps below replace everything in it.

**First keep a copy of what is there now**, with the server stopped: applications sent since the backup are in no
other place. With PostgreSQL, `npm run db:restore` for the main database has just made one (look for "Backed up the
current admissions data too"); otherwise make one with `pg_dump --format=custom`. With the json file, copy
`admissions.json` to another folder.

An `admissions.json` you copied by hand is then simply copied back over the current one. For a backup made by the
system, with the private folder already put back, in `web/`:

1. Pick the file in `<SCX_BACKUP_DIR>/admissions/` (`scholaryx-admissions-<date>-<time>.dump` for PostgreSQL,
   `.json` for the json file, with `.enc` at the end when it is encrypted). Take the one made with the main
   database backup you restore (the same date and time in its name): enrolments link the two databases.
2. If the name ends in `.enc`, decrypt it with `SCX_BACKUP_KEY` (the value from `secrets.env`):
   ```bash
   SCX_BACKUP_KEY='<key>' node -e "const c=require('./server/lib/backups/crypt');c.decryptFile(process.argv[1],process.argv[2],c.keyFrom(process.env.SCX_BACKUP_KEY).key).then(()=>console.log('decrypted'))" <file>.enc <file>
   ```
   ```powershell
   $env:SCX_BACKUP_KEY = '<key>'; node -e "const c=require('./server/lib/backups/crypt');c.decryptFile(process.argv[1],process.argv[2],c.keyFrom(process.env.SCX_BACKUP_KEY).key).then(()=>console.log('decrypted'))" <file>.enc <file>; Remove-Item Env:SCX_BACKUP_KEY
   ```
   Write the decrypted file to a folder only you can read, and delete it after the restore.
3. Put it back:
   - PostgreSQL, as the owner of the admissions database:
     `pg_restore --clean --if-exists --single-transaction -h HOST -U OWNER -d scholaryx_admissions <file>.dump`
   - json file: copy the `.json` file over `admissions.json` (or the file in `SCX_ADMISSIONS_JSON_FILE`).
4. Start the server.

## Several server processes

With PostgreSQL, several processes may serve one site; each scheduled job runs once across them. With the json
file, run one process only.

- Every process uses the same private folder (`SCX_PRIVATE_DIR` with the same `secrets.env` keys), or it stops
  at start.
- Signing in needs no load-balancer affinity (sticky sessions): the second step of two-step sign-in, signing in with a
  passkey or the university account, and password proofs may start in one process and end in another.
- A change to settings, systems, roles or units, and a pause of protected rights, applies in every process from the next
  request. Each process looks at `settings.json` and asks the database before it decides what an account may do. Settings
  that two processes save at the same moment are both kept (`settings.json.lock` is there while one is saved).
- A secret saved in the back office reaches every process at the next request, and secrets saved in two processes are both
  kept. The mail server and the bot check are set up when a process starts, so restart every process after changing
  `SCX_SMTP_URL`, `SCX_MAIL_FROM` or the `SCX_TURNSTILE_…` keys.
- The processes take turns writing the change history (`admin-audit.log.lock` is there while one writes). A history that an
  earlier version already reports as changed because several processes wrote to it is still reported.
- A process waits up to 20 seconds for its turn at one of these files and answers nothing else meanwhile. The lock of a
  process that was killed is removed at once on the same server (in the same container), and after 10 seconds when the
  process ran elsewhere. After 20 seconds it writes without a turn and the log says `is still held by another process`;
  if that line appears, look at the load and the disk of the server.
- Keep affinity for the back office, so that a directory sync is applied in the process that made its preview.
- Limits on requests, uploads and downloads count per process. Some guards against a request sent twice at the same
  moment also work inside one process only. **Admin → System health** warns while more than one process runs (a process
  that was killed is counted for up to three minutes).
- A two-step code, a backup code and a password or invitation link work once across all processes, and wrong
  passwords, two-step codes and admissions codes are counted together. With PostgreSQL this is kept in the database
  (`scx_signin_steps`, `scx_attempts`); `password-resets.json`, `known-secrets.json` and `login-locks.json` move there
  at the first start and are removed from the private folder.
- Stop every process before you back up, and update them all to the same version before you start any.

### Load test before opening registration

`load-test.js` measures the target machine with a university-size data set. It **empties both databases it is
given** and refuses any database whose name does not contain `load`, so use two throwaway databases, never your
live ones:

```bash
cd web
node scripts/load-test.js all --db 'postgres://USER:PASSWORD@127.0.0.1:5432/scholaryx_load' --admissions-db 'postgres://USER:PASSWORD@127.0.0.1:5432/scholaryx_admissions_load' --processes 4
```

`seed` loads the data, `run` measures, `all` does both; `--processes N` starts N server processes on the same
databases. It starts its own servers on that data and prints the timings per route.
`node scripts/load-test.js --help` lists every option.

## Admissions database

- Admissions keep applicants in a database of their own, never in the main one: `SCX_ADMISSIONS_DB_URL` (a second
  PostgreSQL database with its own database user) or `admissions.json` next to the main json file. The server
  refuses an address that is the main or the demo database.
- `SCX_ADMISSIONS_KEY` (32 random bytes as base64url, in `secrets.env`) seals applicants' details and documents.
  The server never makes it. Without the database or the key, admissions stay off. `npm run keys:rotate` replaces it
  (SECURITY.md, section 5).
- Admissions are always off in the demo data set: **no demo admissions database is needed**.
- With `SCX_DB_AUTO_UPGRADE=0`, run its schema yourself at each update
  ([how](#when-the-database-user-may-not-change-tables)).
- Backups go to `<SCX_BACKUP_DIR>/admissions/`. To restore, see
  [Restoring the admissions database](#restoring-the-admissions-database).
- A database reached over the network without encryption keeps admissions off on a live site (SECURITY.md,
  section 2).

## Site mode and the demo data set

- A site runs on its **real** data unless someone switches it. The demo data set is separate: its own private
  folder (`<private folder>/demo/`), `web/data/demo/db.json`, or its own PostgreSQL database (`SCX_DEMO_DB_URL`,
  else the main database's name with `_demo`; `npm run db:postgres -- --demo-db` makes it, and a switch runs
  that by itself).
- `SCX_SITE_MODE_LOCK=real` fixes the site on the real data and hides every switch.
- `SCX_SITE_MODE_LOCK=demo` fixes the site on the demo data set. When the demo cannot be opened, the site answers
  `503` and tries the demo again; it **never** serves the real data instead.
- Without a lock, a switch to the demo that fails leaves the site on the real data.
- Nobody inside the demo can switch back. On the server, in `web/`: `npm run site-mode -- real`,
  `npm run site-mode -- reset` (put the demo data back now) or `npm run site-mode -- status`. Or open
  `/site-mode` (linked from nowhere) and sign in with a real-data account that holds `system.mode` and uses
  two-step sign-in. `/site-mode` follows the real data's "back office only from listed addresses";
  `npm run site-mode` on the server does not.
- The demo data comes back every night at 03:00 Bangkok time (fixed). A reset that fails is tried again, also
  after a restart.
- Email in the demo goes only to addresses in `SCX_DEMO_EMAIL_DOMAIN` (empty = none).

## Sample data

`node scripts/demo-<system>.js` adds sample data for one system. **Never run these on a live site:** they write
into the database that `.env` points at, whatever it holds. Use them the same way every time:

1. Start the server once, so the database and its tables exist. Stop it.
2. In `web/`, run the script. `--dry` lists what it would add:
   ```bash
   cd web
   node scripts/demo-academics.js --dry
   node scripts/demo-academics.js
   ```
   Run `demo-academics.js` first: the teaching, grade and registration scripts need its terms and sections.
   Most scripts refuse while the server runs.
3. Start the server.

Some scripts take more options: `demo-exams.js --term 2569-2`, `demo-evaluation.js --term <id>`,
`demo-calendar.js --origin=https://your.site` (prints each new calendar link once).
`npm run db:postgres -- --demo` adds the whole sample university to the **main** database (`SCX_DB_URL`), not to
the demo database that `--demo-db` makes. It replaces nothing and refuses a database that already has other
accounts, but its accounts have public passwords: use it only on a new test installation, with the server
stopped. A switch to the demo data set
fills it with the sample university, its academic records and a sample certificate by itself.

## Behind a proxy or a CDN, and the mobile app

- The mobile app is known by `ScholaryxApp/1` at the end of its User-Agent. Pages send `Vary: User-Agent`: a
  proxy or CDN that keeps pages must keep that header, or the app could get a cached public page.
- Style sheets, scripts, fonts and word lists are linked with a `?v=` taken from their content and sent with
  `Cache-Control: public, max-age=31536000, immutable`. A CDN that keeps the query in its cache key (Cloudflare
  does by default) needs no change. If a proxy or CDN keeps copies of pages, clear it once after each update.
- Answers of 1 KB or more are sent compressed (brotli, else gzip, with `Vary: Accept-Encoding`). A proxy passes
  them on as they are.
- If your proxy sets its own Content-Security-Policy, copy the server's: it uses `base-uri 'none'` and allows
  no outside font host.
- An unexpected error is one line in the log (the line breaks of the stack appear as `\n`). Run the server under
  systemd/journald or another runner that puts the time on every line.
- `SCX_TRUST_PROXY` must match your proxy (SECURITY.md, section 4). The log warns once when address headers
  arrive from a proxy the server does not trust.
- **Mobile app:** when `app/` changed, run `npm ci` in `app/` and build again. A release build goes through
  `npm run release` in `app/`, which stops unless `server.url` is https and `cleartext` is `false`
  ([app/README.md](../app/README.md)).

## Scripts that import class timetable files

A script that sends class timetable files to `/api/admin/timetable/import/<kind>` proves the password with a
one-time token, never with the password in a header (a request that sends `X-Scholaryx-Proof` is refused with
`400 proof_header_removed`):

1. For `sections` and `enrollments`, send the file with `?term=<term>&preview=1` first. Nothing is saved and no
   password is needed. The answer's `plan` has the numbers that would be added and removed, and a `stamp`.
2. `POST /api/proof/token` with the JSON body `{ "purpose": "timetable_import", "password": "…" }` (or `"code"`
   for an account that confirms with a two-step code), in the signed-in session.
3. Send the file again with the answer's `token` in the `X-Scholaryx-Proof-Token` header and, for `sections` and
   `enrollments`, `?term=<term>&confirm=<stamp>` in the address.

A file that takes something away is refused with `409 import_confirm_needed` when the stamp is missing, or when the
term changed after the preview. Look at the new numbers, then begin again at step 1.

A token works once, for that purpose, that account and that session, for two minutes. Wrong passwords count
against the same limit as every other password check. For other connections use the read-only API keys and
webhooks of **Connections** (`/integrations`, the "How to connect" tab).

## Privacy notes for operators

- Anonymous feedback and teaching-evaluation answers keep nothing at rest that links a person to an answer. A
  database administrator watching live transactions, or a proxy access log (the time and session cookie of
  `POST /api/feedback`), could still match them. Keep proxy logs short for that path if this matters to you.
- Two backups taken while a teaching-evaluation round is open can be compared. Keep backups made during an
  evaluation window as private as the answers, or take them outside the window.
- With `SCX_ANTHROPIC_API_KEY` set, "Draft with AI" in **Admin → Translations** sends the original text of
  public content to the Claude API (Anthropic). Without the key nothing leaves the server.
- Every data retention rule (privacy office) starts switched off. It deletes nothing until someone proposes it, a
  second `privacy.manage` holder approves it and 7 more days have passed. A few things are removed without a rule,
  such as sign-in history after 180 days and admissions rounds that ended a year ago:
  see [DATA-INVENTORY.md](DATA-INVENTORY.md), "Removed without a rule".

## Updating an installation you changed (a fork)

If your university changed the code, keep the original repository as a second remote and merge each release
into your code on a branch first. Add the remote once:

```bash
git remote add upstream <address of the original Scholaryx repository>
```

Then, for each release:

```bash
git fetch upstream
git switch -c update-upstream
git merge upstream/main
```

If the merge stops with conflicts you do not want to solve now, `git merge --abort` puts everything back as it
was. Git merges the parts that do not overlap by itself; where you and we changed the same lines, it marks them
for you to choose. When the merge is done, install the exact packages and run the checks:

```bash
cd web
npm ci
npm run check
```

If you build the mobile app, run `npm ci` in `app/` too. When the checks pass, merge the branch into the branch
you deploy, and update the server with the [standard update](#standard-update): write down the version, stop,
back up, pull, `npm ci`, check, start. Keeping your changes small and in their own files makes each merge
easier.

### Where a fork plugs in

Use these places for your own parts, so the next merge stays small:

- **Menu:** `MENU_ITEMS`, `addMenuItem({...}, { before: 'id' })` and `MENU_GROUPS` in
  `web/public/js/core/menus.js`; pages that open in the app go in `APP_PAGES` (`web/public/js/core/app-shell.js`).
  A tab bar in a page header that should become sections of the phone's **More** sheet carries
  `data-sections="<section>:<icon> …"`. The shared UI rules are in [docs/UI_STANDARD.md](UI_STANDARD.md).
- **Translations:** `registerSource()` from `server/lib/translate` (declare `public: true` before its text can be
  sent for an AI draft). **Document templates:** `registerSource(name, { feature, describe, resolve })` from
  `server/lib/docgen`.
- **Figures:** `defineMetric` (`server/lib/metrics`) for the dashboard and statistics files. **Download my
  data:** `defineSection` (`server/lib/data-export`). **System health:** `useProbe` (`server/lib/health`).
- **Another language:** add it to `LANGUAGES` in `server/lib/languages.js` and add
  `web/public/i18n/<code>.json`.
- **Student record fields** (`server/lib/records/fields.js`) carry `fill`, the autocomplete value: give a new
  field of the record's owner a `fill`, never a field of a parent or guardian.
- **Paths:** take the private folder, uploads and `data/` paths from `server/lib/site-mode.js` (`paths(mode)`,
  `dbConfig(mode)`), so the demo never writes into the real data.
- **CSV files:** `parseCsv` from `server/lib/csv.js`.
- **Pages and styles:** in your own `views/`, leave `data-i18n` elements empty; the server fills them. Link your
  own style sheets as `<link rel="stylesheet" href="/css/...">` exactly, and the server versions them so browsers
  keep them a year. A new sticky or fixed bottom bar goes in the `html:has(...)` selector of
  `public/css/base/shell.css`. Fonts are served by the site itself (`public/css/base/fonts.css`): to replace a
  font file, give it a new name. A fork that changed `public/css/base/tokens.css`,
  `public/css/components/table.css` or the page style sheets may need to merge them by hand.
- **PDF documents:** `node scripts/docgen-sample.js <existing folder>` writes sample PDFs and the same pages as
  SVG and PNG into it, to check the Thai vowels and tone marks after a change to the PDF code.
- **Your own database adapter:** `server/db/CONTRACT.md` lists every method.

## Security updates

Security fixes are released as new versions and listed in the release notes. Update as soon as one is out:
an installation left on an old version stays open to the problem that was fixed. See [SECURITY.md](../SECURITY.md)
for what the code does and what the university running it must do.
