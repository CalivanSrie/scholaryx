# Set up your installation

For the IT team that runs Scholaryx: from the first settings to a live site. Try it first with
[Quick start](../README.md#-quick-start), and work through [SECURITY.md](../SECURITY.md) before real students use it.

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
   [web/server/db/CONTRACT.md](../web/server/db/CONTRACT.md).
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
   [docs/UPDATING.md](UPDATING.md). Back up these with the database: `web/data/uploads/`, `web/data/files/`
   (forms staff uploaded), `web/data/site/`, `scholaryx-private/` (its keys open the files), `.env`, and your logo in
   `web/public/assets/`.
6. **Email and the bot check (optional).** `SCX_SMTP_URL` and `SCX_MAIL_FROM` turn on email: invitations,
   "forgot password", notices and the sign-in codes of admission applicants. `SCX_TURNSTILE_SITE_KEY` and
   `SCX_TURNSTILE_SECRET_KEY` (Cloudflare Turnstile) add a bot check to the contact forms, "forgot password", the
   applicants' sign-in and the internship mentor's evaluation page. Both can also be set in the back office.
7. **Go live.** Put it behind https and set `SCX_PUBLIC_URL=https://docs.your-university.ac.th`. That one
   setting turns on the https-only protections and gives passkeys their address (changing the domain later ends the
   passkeys made before). Also set `SCX_SITE_MODE_LOCK=real`, so nobody can switch the live site to the demo data,
   and `SCX_PRIVATE_DIR` to a folder outside the project. Then work through every item in [SECURITY.md](../SECURITY.md).
8. **The rest from the back office.** Sign in as admin and open **My account → Administration**: systems,
   accounts, roles and the organisation, university-account sign-in, class timetable, networks and limits.
9. **Legal pages.** A real installation never publishes legal text by itself: at each start the current privacy
   notice, terms of use and cookie notice templates are added to the privacy office (`/privacy-office`) as drafts.
   The templates describe what the software does; they are not legal advice. Have someone who knows the data
   protection law that applies to your institution check them, fill in your details, take out what you do not use,
   and then publish them; `/privacy-notice`, `/terms` and `/cookies` appear once published. An update that changes
   a template adds a new draft and leaves the published text alone ([UPDATING.md](UPDATING.md)).

Scheduled work (closing rounds, reminders, clean-ups, backups and the like) runs inside the server process; there
is nothing to add to cron. System health (menu Administration) shows each job and when it last ran.

The full technical guide (systems, screens, permissions, uploads, timetable, signatures, limits, developer tools,
folder map) is in [web/README.md](../web/README.md).

## ⚙️ Configuration

The settings most installations need, in `.env`. Every setting, with notes, is in [.env.example](../.env.example).

| Setting | Default | What it sets |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `HOST` | `127.0.0.1` | Address it listens on; `0.0.0.0` to reach it from other computers |
| `SCX_PUBLIC_URL` | empty | The https address people open; turns on the https-only protections |
| `SCX_WEBSITE_URL`, `SCX_APPLY_URL` | empty | Host names of their own for the public website and for applicants ([SECURITY.md](../SECURITY.md), section 4) |
| `SCX_TRUST_PROXY` | empty | `true` behind your own proxy, `cloudflare` behind Cloudflare Tunnel (any other route through Cloudflare also needs `server.trustedProxies` in `app.json`); leave empty without a proxy |
| `SCX_DB_ADAPTER` | `json` | `postgres` for real use |
| `SCX_DB_URL` | empty | Address of the PostgreSQL database |
| `SCX_DB_SSL` | `on` | Encryption to the database; `off` only when it runs on the same computer |
| `SCX_UNI_NAME`, `SCX_LOGO`, `SCX_PRIMARY_COLOR` | from `branding.json` | Name, logo and main color of your university |
| `SCX_PRIVATE_DIR` | `scholaryx-private/` | Private folder with the keys and back-office settings; on a live server, put it outside the project folder |
| `SCX_BACKUP_DIR`, `SCX_BACKUP_KEEP` | `scholaryx-backups/`, `14` | Where backups go and how many to keep |
| `SCX_SMTP_URL`, `SCX_MAIL_FROM` | empty | Mail server and sender; empty means no email |
| `SCX_CLAMAV` | empty | Address of ClamAV's `clamd`; when set, every uploaded file is scanned for viruses ([SECURITY.md](../SECURITY.md), section 3) |
| `SCX_TRAFFIC_LOG_DAYS` | empty | Days to keep a record of visits (90 to 730), which Thai law asks of service providers ([SECURITY.md](../SECURITY.md), section 11) |
| `SCX_ANDROID_APP` | empty | Id and signing key fingerprint of your Android app; turns on fingerprint or face sign-in, and Google sign-in, inside it ([app/README.md](../app/README.md)) |
| `SCX_FEATURES_OFF` | empty | Systems kept off whatever the back office says |
| `SCX_SITE_MODE_LOCK` | empty | `real` or `demo` fixes the site mode and hides every switch |

> [!IMPORTANT]
> Settings are read in this order, and the later one wins: the defaults in `web/config/`, your own values in
> `scholaryx-private/config/`, `.env` and the server's environment, then the back office. Secrets set in `.env` or
> the environment, and the locks `SCX_FEATURES_OFF` and `SCX_SITE_MODE_LOCK`, still win over the back office.

## 🎭 Demo or real data

**Admin → Systems → Site mode** switches the whole site to a separate demo data set (its own private folder, json
file or PostgreSQL database `SCX_DEMO_DB_URL`, uploads and history), filled with sample data the first time and
put back to its starting copy every night. In the demo a banner says so on every page and asks visitors not to
enter real data, the sign-in page has try-out buttons, settings, secrets, the public pages and the demo accounts
themselves are locked, and email goes only to `SCX_DEMO_EMAIL_DOMAIN` (none when it is empty). The demo publishes
its own notice, terms and cookie notice from templates that name nobody, so tell visitors who runs it where you
link to it. Only someone holding `system.mode` with two-step sign-in switches to the demo; nobody inside the demo
can switch back. Back to the real data on the server: `npm run site-mode -- real` in the `web` folder (`status`,
and `reset` to put the demo data back now). `SCX_SITE_MODE_LOCK=real` (or `demo`) fixes the mode and hides every
switch.
