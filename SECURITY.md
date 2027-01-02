# Security

Scholaryx is free software under the MIT license, provided **as is, without any warranty**
(see [LICENSE](LICENSE)). **Whoever installs it is 100% responsible for the security of their server,
their database and their students' data.** The authors are not liable for any damage, data loss or
break-in.

This page lists what the code already does, and what **you must check and set yourself** before real
students use it. It is not a full security review: **no one outside the project has tested Scholaryx yet.** Passkeys,
two-step sign-in and the encryption of files use the algorithms of Node.js, but the steps around them are written here,
so have them looked at first. [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) is written for whoever does that, and
[docs/SECURITY-DESIGN.md](docs/SECURITY-DESIGN.md) lists the keys, who may see which field, heavy work and logs. Paths below are inside `web/` unless they start with `/`, except
`.env`, `.env.example`, `docs/`, `app/` and the `scholaryx-*` folders: those are in the top folder of the
repository, next to `web/`. The server also reads `web/.env`; a setting given in both files is taken from `web/.env`.

## Who does what

| The Scholaryx project | The university that runs it |
|---|---|
| Safe defaults: no shared passwords or keys ship with it; try-out passwords are refused on a live site | The server, its operating system, firewall and https certificate |
| Every form field and upload is checked on the server; pages are built only from ready-made blocks, never from typed HTML | Backups of the database, `data/` and the private folder, and a tested restore |
| No secrets in the code: each installation makes its own keys, and passwords go in `.env` | Who gets admin and staff accounts, and two-step sign-in for them |
| A private way to report problems (below), and quick releases that fix them | **Installing updates soon after they come out** ([docs/UPDATING.md](docs/UPDATING.md)) |

## Before going live: the short list

Do every item. Each one is explained further down. `npm run security:check` in `web/` looks at the items a program can
see (settings, folder rights, demo and admin accounts, backups), says how to fix each, and lists the ones only you can
confirm. It changes nothing. Run it as the account that runs the server, before going live and after every update.
**System health** shows the same list under "Ready for real students?", without folder and account names.

- [ ] Delete every demo account, then create your admin with `npm run create-admin`
- [ ] Use PostgreSQL (or your own adapter), not the json database
- [ ] Put the site behind https and set `SCX_PUBLIC_URL=https://…` in `.env`, and set `SCX_TRUST_PROXY` to match your proxy (`cloudflare` behind Cloudflare Tunnel)
- [ ] Start the server once with your live settings and read the start-up log: a live site refuses to start with settings that are only for automated checks (section 4), and prints `[security]` warnings for the rest
- [ ] Keep `.env` and the private folder off the web server's public files and out of git
- [ ] Let only the service account read `.env` (`chmod 600`, or `icacls` on Windows; section 5): the server does not close this file itself
- [ ] Run Scholaryx under its own service account that owns the private folder, `web/data` and `data/uploads`; the server then closes them to every other account at start (check the start-up log for `[private]` warnings)
- [ ] Back up the database, `data/uploads`, `data/files`, `data/site` **and** the private folder (it holds the keys), encrypted (`SCX_BACKUP_KEY`), and test a restore (Backups page)
- [ ] Keep a copy of the keys apart from the backups: the private `secrets.env`, and `SCX_ADMISSIONS_KEY` and `SCX_BACKUP_KEY` if you use them
- [ ] Keep two-step sign-in on for admins, staff and teachers, and give admin rights and protected rights to as few people as possible
- [ ] List your campus networks and open the back office only from them (Admin → Security → Networks and limits)
- [ ] Set up email (`SCX_SMTP_URL`, `SCX_MAIL_FROM`) so invitations, "forgot password" and security notices reach people
- [ ] Turn on the bot check (Cloudflare Turnstile keys) if the public forms or "forgot password" get abused
- [ ] On the real site, set `SCX_SITE_MODE_LOCK=real` unless you want the switch to the demo data set
- [ ] Set "Only accept emails from" for university-account sign-in
- [ ] Mobile app: point it at your https address and set `"cleartext": false`
- [ ] Have someone outside the team test it (penetration test) before real student data goes in

## 1. Default passwords and keys

- **Demo accounts.** The sample university (`scripts/fixtures/seed.json`) and the demo data set hold demo accounts
  whose passwords are printed in the README, so anyone on the internet knows them; a plain installation
  (`data/seed.json`) starts with no accounts. The server prints a warning at every start while any of them still
  works, and **on a live site** (`SCX_PUBLIC_URL` starts with `https://`, or `NODE_ENV=production`) it
  refuses every sign-in with one of those passwords. Still delete them all before real use, and create your
  first admin with `npm run create-admin` (it asks for a password of at least 12 characters).
- **No keys are shipped.** The repository contains no secret keys. On the first start the server makes
  `SCX_SIGNING_KEY` (seals teacher signatures), `SCX_FILES_KEY` (encrypts uploaded files), `SCX_2FA_KEY`
  (encrypts two-step sign-in secrets), `SCX_AUDIT_KEY` (seals the change history) and `SCX_RECORDS_KEY` (seals
  student records, advisor notes and the files of other systems such as payment slips), makes `SCX_FORM_KEY`
  (seals the contact forms) when the forms are first used, and keeps them in the private folder. Every
  installation gets its own. `SCX_RECORDS_KEY` is not made again once records sealed with it exist: if it is
  lost, put it back from the backup. Two keys are never made for you: `SCX_ADMISSIONS_KEY` (admissions) and
  `SCX_BACKUP_KEY` (encrypted backups).
  If you copied a private folder from someone else (for example a test machine), delete it before going live
  so new keys are made.
- **Your own secrets** (database password, university sign-in client secret) go in `.env` or the admin back
  office, which writes them to the private folder. Never in `config/*.json`, never in git. `.env.example`
  shows every setting with empty values.
- Use a strong, unique admin password and give the admin role to as few people as possible.

## 2. Database and university sign-in: keep people's data apart

- Give the Scholaryx database user only the rights it needs on the `scx_*` tables, from the server only.
  Use TLS to the database (the default; `SCX_DB_SSL` in `.env` changes it, `off` only for a database on the
  same computer). A live site does not start when the database is on another computer and the connection is not
  encrypted (`SCX_DB_SSL=off`, or `sslmode=disable` in the address); `SCX_DB_SSL=on` also checks the
  certificate, `on-noverify` only encrypts. An admissions database reached that way keeps admissions off.
- If you write your own database adapter (`server/db/CONTRACT.md`), keep the same checks: a student reads
  only their own requests and files; a teacher sees only requests they were asked to sign; staff see only
  their faculties. The automated check (`npm run check`) tests these rules; run it against your adapter.
- University-account sign-in (OpenID Connect): set "Only accept emails from" to your university domains,
  especially with Google, where anyone has an account. It only opens accounts that already exist and never
  creates one. Match people by student number only if the identity
  provider's value cannot be changed by the person. Matching by student number joins only student accounts
  by itself: a teacher, staff or admin account is joined to a university account only when its owner, already
  signed in with its password, then signs in with the university account. An account holding any admin right is
  never joined by itself, whether it is found by email or by number.
- The Android app signs in with Google through the phone's browser. The browser is not signed in: it gets a code that
  works once and for two minutes, opens only the app named in `SCX_ANDROID_APP`, and is worth nothing without the secret
  that the app kept when it started.
- Change roles carefully. The permission table is in `server/lib/access.js`; one file, checked on every page
  and API call.

## 3. Uploaded files

The code already limits what each upload accepts:

| Upload | Accepted | Limit |
|---|---|---|
| Student's form or supporting document | PDF, or a photo (converted to WebP in the browser) | 10 MB, 5 files per request |
| Document the university issues (staff) | PDF | 10 MB, 5 files per request |
| Blank form for students (staff) | PDF or Word (.docx) | 10 MB |
| Profile picture | square WebP | 2 MB |
| Front page banner (admin) | landscape WebP (converted in the browser) | 3 MB |
| University pages, pictures (admin, all-faculty staff) | WebP (converted in the browser) | 5 MB |
| University pages, clips (admin, all-faculty staff) | WebM only (VP8, VP9 or AV1; no attachments inside) | 100 MB |
| Document under a news post (admin, all-faculty staff) | PDF | 20 MB |
| Photo of a student record | WebP | 4 MB |
| Final thesis | PDF | 50 MB |
| Assignment hand-in | PDF, Word (.docx) or WebP | 20 MB |
| Photo of a problem report | WebP | 5 MB |
| Import | Excel (.xlsx) or CSV | 5 MB, 20,000 rows |
| Timetable file (admin) | CSV | 8 MB |

Evidence files of the other systems (leave, scholarships, activities, payments) follow the rule of a student's document.
Files that are packed inside (Word, Excel) may unpack to 100 MB in all, 32 MB for one part and 200 times their packed size;
the streams of a PDF that are opened for the check to 32 MB. A file over a limit is refused, never cut.

**How files are handed out.** Only after the right is checked, with the type found by the content (not the one the sender
gave), `X-Content-Type-Options: nosniff`, a cleaned name and as a download, so nothing in a file runs
as a page of this site. Only pictures, and the evidence for a change of a student record, may open in the browser. Pictures are made again in the sender's browser as WebP; the details inside PDF and Word files
stay in them, because taking them out could break a digital signature. When such a file names its author, the sender is told and
it is kept only after they agree. Files in `web/public` of a kind the site does not use (a copy such as
`app.js.bak`, a database dump) are answered "not found".

Files are checked by their content, not their name: scripts, programs, hidden attachments, outside links,
macros, zip bombs and anything glued onto a file are refused. A file name carrying a code or program
extension anywhere (`photo.jpg.json.js`, `cv.html.pdf`) is refused outright, and stacked extensions are
dropped from the name that is shown.

PDF, Word, Excel and WebM files are checked in separate processes (`server/lib/file-checks/pool.js`), so a file built
to be slow does not hold up the server. A check may take 5 seconds and about 512 MB of memory; one that goes over is
stopped on its own, without the server, and the file is refused. The checking processes get none of the server's keys. At most two files are checked at once and 16 wait; after that the sender
is asked to try again.

HTML written or imported on the university pages (/edu/) is cleaned on the server against an allow-list
(`server/lib/html-sanitize.js`): scripts, styles, frames, forms, `on…` handlers and `javascript:` links are
removed, and pictures and clips must be files uploaded to this site. Pictures and clips there are public. To change the sizes or types, edit `POLICIES`
in `server/lib/uploads.js`; do not widen the accepted types without adding content checks for them.

Also set an upload size limit on your reverse proxy (for example `client_max_body_size 11m;` in nginx, and
`101m` for the `/api/site/media/video` location only), so very large requests are stopped before they reach
Scholaryx.

While Scholaryx is restarting or stopped, let the proxy show the ready-made pages in `web/public/errors/`
(self-contained, both languages, retry every 30 seconds). For nginx:

```nginx
error_page 502 /errors/502.html;
error_page 503 /errors/503.html;
error_page 504 /errors/504.html;
location ^~ /errors/ {
  root /path/to/scholaryx/web/public;
  internal;
  add_header Cross-Origin-Opener-Policy "same-origin" always;
  add_header X-Content-Type-Options "nosniff" always;
  add_header X-Frame-Options "DENY" always;
}
```

Every other error (404, 403, 429, 500 …) is answered by Scholaryx itself with a page in the visitor's language;
calls to `/api/` keep getting JSON.

**Virus scanning (optional).** The checks above do not look for known viruses. To add that, run ClamAV's `clamd`
and set `SCX_CLAMAV` in `.env` to its address: `127.0.0.1:3310`, or its socket such as `/run/clamav/clamd.ctl`.
Empty means no scan, and nothing about it is shown. Once set:

- Every uploaded file is sent to `clamd` after the other checks, before it is saved. A file in which it finds
  something is refused; the name of the find is written to the server log only.
- When `clamd` does not answer, takes over 50 seconds, or the address is wrong, **no file is accepted** until it
  works again. System health shows this under Connections.
- In `clamd.conf` set `StreamMaxLength`, `MaxFileSize` and `MaxScanSize` to at least `105M` (video clips may be
  100 MB), or larger files are refused or only partly looked at, and `AlertExceedsMax yes`, so a file over a limit
  is refused instead of passed. Keep the virus lists up to date with `freshclam`.
- `clamd` has no encryption and no password. Run it on the same computer. On another one, put a TLS proxy such as stunnel in
  front of it that asks for the certificate of this server (`SCX_TLS_CERT`), and write `tls://host:port`.
- Files stored before the setting was turned on are not scanned. They are encrypted on disk, so a scanner pointed
  at `data/uploads` finds nothing in them.

## 4. Network and https

1. **https.** Put Scholaryx behind a reverse proxy (nginx, Caddy, IIS) with a valid certificate, and set
   `SCX_PUBLIC_URL=https://docs.your-university.ac.th` in `.env`. That one setting turns on cookies sent only
   over https, the browser rule to always use https (HSTS), the allowed address for saving forms, and the
   domain for fingerprint/face sign-in. An https address typed in the back office (Admin → Security → Site address)
   does the same at once, without a restart, and the overview shows "Site address (https)" as ready only
   while it is so. From then on the site is used through that https address: browsers do not keep https-only
   cookies sent over plain http, so a page opened over plain http from another address (such as
   `http://192.168.1.20:3000`) is sent on to the same page at the https address (308), and an API call answers
   `use_https`, which the screens put in words. Only the set address is ever used as the destination.
   `localhost`, `127.0.0.1` and `::1` keep working over plain http for development. Behind a proxy that ends
   https, set `SCX_TRUST_PROXY` (below) so its `X-Forwarded-Proto` counts, or let it pass the visitor's `Host`
   on unchanged: a request for the public name itself is never sent on without word from the proxy, so it
   cannot loop.
2. **Proxy.** Behind Cloudflare (Tunnel, also through a web server on the same computer) set
   `SCX_TRUST_PROXY=cloudflare`: the visitor's address is read from `CF-Connecting-IP`, and only when the
   request comes from this computer. Behind your own proxy set `SCX_TRUST_PROXY=true` only when it adds the
   visitor's address to `X-Forwarded-For`; Scholaryx uses the address your proxy added (the last one, or
   `SCX_TRUST_PROXY_HOPS` from the end when two proxies each add one). Without a proxy, leave it off, or anyone
   could fake their address. With the wrong setting every visitor looks like one address, and one person's
   wrong passwords hold back everyone's sign-in. On another computer, or where the rules of your institution ask for it,
   encrypt the way from the proxy too: `SCX_HTTPS=1` with `SCX_TLS_CERT` and `SCX_TLS_KEY` makes Scholaryx answer https only,
   and `SCX_HTTPS=proxy` lets in only a proxy that shows a certificate signed by `SCX_TLS_CA`.
3. **Campus networks.** Thousands of students may share one address. In **Admin → Security → Networks and
   limits**, list your campus addresses; they get their own, higher limits. Every limit can be changed there
   and applies at once.
4. **Back office from listed addresses only.** On the same page you can let the back office open only from
   listed addresses. Your own address must be on the list first. If you lock yourself out, set
   `network.adminOnlyFromAllowlist` to `false` in `settings.json` in the private folder and restart.
5. **One or more server processes.** With the json database run one process. With PostgreSQL several processes
   may serve one site: sessions are kept in the database and each scheduled job runs once. Every process must
   use the same private folder (the same `secrets.env` keys), or it stops at start. A sign-in, with its
   second step, passkey or university account, and a password proof may start in one process and end in another.
   A change to settings, secrets or roles and a pause of protected rights apply in every process from the next
   request; the mail server and the bot check change only when a process restarts. The processes take turns writing
   the change history, so it stays one unbroken chain. Limits on requests, uploads
   and downloads are counted by each process, and the guard that opens only one case when the same request is sent
   several times at once works inside one process. A two-step code, a backup code and a password or invitation link work once across all of them, and
   wrong passwords and codes are counted together in the database. When the database does not answer, nobody signs in.
6. **Server clock.** Two-step codes depend on the time. Keep the clock synced (NTP).
7. **Settings a live site refuses.** On a live site (an https `SCX_PUBLIC_URL`, or `NODE_ENV=production`) the
   server does not start when `SCX_TWO_FACTOR_ROLES` leaves out `admin` or `staff`; `SCX_SMTP_INSECURE=1`;
   `SCX_WORKFLOW_DEMO=1`; `SCX_TRANSLATE_API_URL` is not https; `SCX_TRUST_PROXY=true` while it listens on every
   address with no `server.trustedProxies` (anyone could then choose their own address); or `NODE_ENV=production`
   without an https address (cookies would not be Secure and there would be no HSTS). It warns when
   `SCX_TRUST_PROXY=cloudflare` but `HOST` is not 127.0.0.1, when `SCX_IDLE_MINUTES` is set, and when
   `SCX_ALLOW_PLAIN_STORAGE=1` is set (ignored on a live site). The demo data set is not checked this way.
   It also does not start when `SCX_WEBSITE_URL` or `SCX_APPLY_URL` cannot keep the parts apart (point 10).
8. **Rate limit windows.** A `windowMinutes` (or `loginWindowMinutes`) in `config/app.json` that is not a number
   of minutes above 0 and at most 7 days falls back to the default, so a typing mistake never turns a limit off.
9. **Connections the site makes.** University-account sign-in (OpenID Connect) and webhooks, whose addresses an
   admin can set, reach public addresses only: the name is looked up first, private, loopback, link-local and
   cloud metadata addresses are refused, the connection goes to the address that was checked, and redirects are
   not followed. An identity provider on the campus network must be named by the server's operator in
   `SCX_SSO_PRIVATE_HOSTS` (comma-separated host names).
10. **Host names of their own (optional).** As installed, the public website, the pages for applicants and the system
   people sign in to share one address, so OWASP ASVS 3.5.4 is not met. `SCX_WEBSITE_URL=https://www.your-university.ac.th`
   and `SCX_APPLY_URL=https://apply.your-university.ac.th` give the first two a host name of their own. The system stays at
   `SCX_PUBLIC_URL`, so sign-ins, passkeys, the university sign-in, the app and the links in mails do not change.
   - At the other names nobody can sign in, and the calls of the system are not found. A page asked for at the wrong name
     leads to the right one. A browser keeps the cookies of each name apart, and the system refuses what a page of a sister
     name sends or reads.
   - You need a DNS record and a certificate for each name. Your proxy or tunnel sends it to this same server with the name
     unchanged (`Host`, or `X-Forwarded-Host` with `SCX_TRUST_PROXY`). Another port or folder of the same name is not enough.
   - With the bot check, allow the new names for your Turnstile widget too.
   - Requests with a name that the server does not know, such as `127.0.0.1` on the server itself, are answered as the system.

## 5. Private folder, keys and backups

- The private folder (`../scholaryx-private` next to `web/`, or `SCX_PRIVATE_DIR`) holds the keys, secrets,
  sessions and the change history. Keep it outside anything a web server serves.
- **Folder rights.** The server writes the private folder, `sessions.json`, `secrets.env` and the json
  database (`data/db.json`) readable by its own account only (0700/0600), and closes an existing private
  folder that others could read at every start. At every start it also closes the folder of the json database
  while you use it (`web/data` by default, which holds the uploads and site pages too) and the upload folder (`data/uploads`, or
  `SCX_UPLOAD_DIR`; made private if it is not there yet). Only the top folder is checked at each start, so a
  start stays quick with many files; when it is open, it and everything in it are closed once (Linux: 0700 for
  folders and 0600 for files that others could read). Windows ignores those modes, so there the server
  replaces the access list of these folders and of the private folder (and `npm run db:backup` that of the
  backup folder) with icacls: nothing taken over from the folder above, full control for the account that
  runs Scholaryx, SYSTEM and Administrators only, also for everything inside and for every file made there
  later. Only the Scholaryx process reads these folders (the proxy serves only `web/public/errors/`), so
  nothing else needs them. A folder that holds more than Scholaryx's data (a drive, a home folder, the
  temporary folder, or one with the app inside) is left as it is, with a warning. If closing fails it prints a
  warning (`[private] could not make … readable by this account only`) and goes on: then set it yourself, as
  administrator, with your own paths and account, for example:

  ```
  icacls "D:\scholaryx-private" /inheritance:r /grant:r "SCHOLARYX-SVC:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"
  icacls "D:\scholaryx\web\data\uploads" /inheritance:r /grant:r "SCHOLARYX-SVC:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"
  ```

  On Linux: `chown -R scholaryx: ../scholaryx-private data/uploads && chmod -R go-rwx ../scholaryx-private data/uploads`.
  The server account must own these folders (`chown`) for it to close them itself.
- **`.env` rights.** `.env` may hold the database password, and the server never changes who can read it. Close it
  yourself after you make it (and `web/.env` if you use that one). On Windows, as administrator:

  ```
  icacls "D:\scholaryx\.env" /inheritance:r /grant:r "SCHOLARYX-SVC:F" "SYSTEM:F" "Administrators:F"
  ```

  On Linux, in `web/`: `chown scholaryx: ../.env && chmod 600 ../.env`.
- **Back up** the database, `data/files/`, `data/uploads/`, `data/site/` and the private folder together, on a schedule,
  encrypted, and test restoring them. Without the keys, uploaded files cannot be opened and old signatures
  show as not valid. Backups hold everyone's personal data: keep the backup folder (`scholaryx-backups`, or
  `SCX_BACKUP_DIR`) as private as the uploads. `npm run db:backup` writes each dump into a file only its own
  account can read from the first byte, and connects with the same encryption as the server (`SCX_DB_SSL`):
  `on` checks the certificate and host name (`verify-full`) against the system's certificates, which needs
  pg_dump 16 or newer, or against your own certificate file in `PGSSLROOTCERT`.
- **Backups page.** Holders of `admin.backups` (menu Administration → Backups) back up on a schedule and test
  that each backup can be restored, into a temporary folder (json) or the separate database
  `SCX_RESTORE_TEST_DB_URL` (its name must end in `_restore_test`). With `SCX_BACKUP_KEY` set every backup is
  encrypted (AES-256-GCM); without it System health warns. Backup files are never downloaded and nothing is
  restored from the web: stop the server and run `npm run db:restore -- --file <name> --yes-replace-all-data`.
- **Replacing the data keys.** `npm run keys:rotate` replaces `SCX_FILES_KEY`, `SCX_2FA_KEY`, `SCX_RECORDS_KEY` and
  `SCX_ADMISSIONS_KEY` (for example after a copy of the private folder went astray), and `SCX_FORM_KEY` at once in
  `start`, since it seals nothing that is kept: contact forms open in a browser at that moment must be opened again. Stop the server for each step: `status` shows
  what each key seals; `start` makes new keys and keeps the old ones as `*_PREVIOUS`, which still read older data
  (the server may run between steps and seals new data with the new keys); `run` seals every file and stored value
  again (`--limit N` works in parts; stopping is safe, run it again to go on); `finish` refuses while anything
  still needs an old key, then retires the old keys to `retired-keys.txt` in the private folder (readable by the
  server's account only) and checks that everything opens with the new keys alone. `--dry-run` shows what would
  change, and `--kind files,2fa,records,admissions,form` picks keys. Back up the private folder after `start` and after `finish`.
  To read a backup made before a change, put the retired key back as `*_PREVIOUS` and run `run` and `finish`
  again. A key set in the server's environment instead of `secrets.env` is replaced there by hand; `start` says how.
  `SCX_BACKUP_KEY` can be changed at any time; keep the
  old one for older backups. API keys and calendar links are replaced from their own pages.
- **Replacing the signing and history keys.** `npm run keys:rotate -- start --kind signing,audit` with the server stopped,
  in one step and for good; `--dry-run` first shows what it would do. If it is stopped half way the server does not
  start until `finish` has run.
  - `SCX_SIGNING_KEY`: every signature on a request and every grade approval that is valid at that moment is marked as
    checked with the new key, and staff see that it was signed before the change. Whatever is made with the old key
    afterwards is not valid, also with an earlier date on it. A signature somebody forged with the old key *before* the
    change cannot be told apart: when the key may have been used, look through recent signatures first.
  - `SCX_AUDIT_KEY`: the history is checked first and refused when it is not whole. It then goes on in a new file that
    holds the fingerprint of the old one, and `status` says whether the old file was changed since.
  - After restoring a database backup made before the change, put the retired signing key back as
    `SCX_SIGNING_KEY_PREVIOUS` and run `finish`, or its signatures show as not valid.
- **`npm run db:view`** listens on 127.0.0.1 only and prints a one-time link at start. Only the browser that
  opened that link can use it; to open it again elsewhere, stop it and start it again.

## 6. Accounts and sign-in

- **Two-step sign-in** is required for admins, staff and teachers, and for any role holding a privileged right. Students
  choose, unless **Admin → Security → Every account must use two-step verification** is on. OWASP ASVS 6.3.3 asks it of
  every account: as installed that is not met for students. The roles are in `security.twoFactor.requiredRoles` of
  `app.json` in the private folder. `SCX_TWO_FACTOR_ROLES` exists only for testing on your own computer, and a live site
  does not start when it leaves out admin or staff.
- **Before resetting somebody's two-step sign-in,** check who is asking as carefully as when the account was given out: an
  ID card in person or on a video call, or a call back to a number already on record. The choice is required and kept in the
  change history.
- **Passwords an administrator resets.** The administrator cannot choose or see the new one: the person gets a one-time link
  by email, valid for 24 hours. An installation without email still shows the administrator a temporary password once, which
  ends after 7 days; there ASVS 6.4.6 is not met. Set up email to meet it.
- **New administrators need a second one.** Giving somebody administrator rights waits until another administrator agrees.
  Where there is only one, whoever works on the server agrees with `npm run admin:confirm`.
- **Passwords** follow NIST SP 800-63B: 10 to 256 characters, no required mix of character kinds, no forced
  change on a schedule, and commonly used passwords are refused from a list kept on the server (no password is
  sent anywhere to be checked). A password made only of words that belong to the site is refused too, whatever digits and
  symbols are around them: the name of the system, the names and initials of the institution (`SCX_APP_NAME`, `SCX_UNI_NAME`,
  `SCX_UNI_NAME_LOCAL`), the parts of the site address, and the general words in `ALWAYS` of `server/lib/site-words.js`. NIST SP 800-63B-4 suggests 15 characters when the password is the only step; if
  you want that, it is a change to `MIN_LENGTH` in `server/lib/password.js`. Temporary passwords an admin makes
  work for 7 days, invitation links for 7 days, and "forgot password" links for 30 minutes and once only.
  Changing a sign-in method (the password, two-step sign-in, adding or removing a passkey) asks the person to
  prove who they are again.
- **Sign one person out everywhere.** **Admin → Users** → **Sign out everywhere** on an account ends every
  session of that person (with their calendar links and any sign-in waiting for a code) after the admin enters
  their own password again. It is written to the change history and locked on a demo site. Turning an account
  off, resetting its password or changing its roles does the same.
- **How long a sign-in lasts.** A session ends 8 hours after signing in (`session.ttlHours` in `app.json`), however much
  it is used. Admins and staff are also signed out after 30 minutes without use and teachers after 60
  (`session.idleMinutes`); students are not by default, because they see mostly their own data and often read long pages.
  Add the role there if your students share computers. One person can have 10 open sessions; the next sign-in ends the oldest one.
- **University sign-in and sessions.** Scholaryx keeps its own session after a university sign-in. Signing out here does
  not sign the person out at the university, and an account closed there still works here until its session ends or the
  account is turned off here (the directory sync does that when it is set up).
- **A session stays with its browser.** When another browser or system shows the same session, it is signed out, and the
  change history keeps it. `session.sameDevice: false` in `app.json` turns this off.
- **Strict mode.** `SCX_STRICT=1` turns on rules that are stricter than most installations can use, such as no uploads
  without a virus scanner, no calendar links and no university sign-in that is signed with RS256. Each one is described in `.env.example`. As installed it is
  off, so those points of OWASP ASVS are not met.
- **Ending sessions.** A new password, turning two-step sign-in on or off and new backup codes sign out the other devices.
  Signing out one other device, or all of them, asks for the password first.
- **Changes to one's own sign-in.** With two-step sign-in on, a new password, adding or removing a passkey, new backup
  codes, turning two-step off, linking the university account and signing out other devices ask for the password **and** a
  code. So does an administrator who sets a password or an email address of somebody else, resets their two-step sign-in,
  removes their passkeys or turns their account on again. The daily work of staff,
  such as approvals, asks for one of them, because a code works only once. The owner gets a mail when the password changes.
- **No self sign-up.** Admins create accounts; with email set up the person gets a single-use link to set a
  password (7 days; it stops working once used, when the email changes, when the account is turned off, or when
  a new invitation is sent). The university sign-in never creates accounts. Accounts people made on the
  sign-up page of older versions keep working, and are still not joined to a university account by email alone.
- **Fingerprint or face (passkeys).** `SCX_PUBLIC_URL` sets the domain. Changing the domain later stops
  existing passkeys from working.

## 7. Admissions

- Applicants' data is kept in a database of its own (`SCX_ADMISSIONS_DB_URL`, or `admissions.json` with the json
  database), never in the main one; the server refuses the main or the demo database there. Give it its own
  database user.
- Applicants' details and documents are sealed with `SCX_ADMISSIONS_KEY` (32 random bytes as base64url). Keep it in
  the private `secrets.env` and a copy apart from the backups: without it nothing an applicant sent can be read.
  Without the database or the key the system stays off and every `/api/apply/...` and `/api/admissions/...`
  address answers 404.
- Applicants sign in with a 6-digit code mailed to them (so email must work), into a session of their own
  (`scx_apply`) that opens only the apply pages. Admissions are always off in the demo data set.

## 8. Demo data set (site mode)

- **Admin → Systems → Site mode** switches the whole site to a separate demo data set: its own private folder,
  json file or PostgreSQL database (`SCX_DEMO_DB_URL`), uploads and history; the real data is not touched.
- Only a holder of `system.mode` with two-step sign-in switches to it, with the password. Nobody inside the demo can
  switch back, because the demo passwords are public: use `npm run site-mode -- real` on the server, or `/site-mode`
  with a real `system.mode` holder's password and code.
- In the demo, settings, secrets, sign-in setup, networks, backups, roles, the public pages and the demo accounts
  are locked for everyone; the university sign-in, directory sync, translations and admissions are off; email goes
  only to `SCX_DEMO_EMAIL_DOMAIN` (none when it is empty); uploads are smaller (`SCX_DEMO_UPLOAD_MB`,
  `SCX_DEMO_QUOTA_MB`).
- Visitors share the demo accounts, so the text and files they send are replaced with samples before they are saved
  (`server/lib/demo-text.js`); choices, dates and short numbers stay as sent until the nightly reset. A banner on
  every page and a note beside the try-out buttons ask them not to enter real data. The sample admin can look at the
  back office but changes nothing.
- `SCX_SITE_MODE_LOCK=real` (or `demo`) fixes the mode and hides every switch.

## 9. Email and the bot check

- Email (`SCX_SMTP_URL`, `SCX_MAIL_FROM`, in `.env` or Admin → Security → Secrets) needs TLS:
  `smtps://…:465` or `smtp://…:587` with STARTTLS. `SCX_SMTP_INSECURE=1` is for automated checks only. Hourly
  limits (`SCX_MAIL_MAX_*` in `.env.example`) keep one person from using up the mail.
- Cloudflare Turnstile (`SCX_TURNSTILE_SITE_KEY`, `SCX_TURNSTILE_SECRET_KEY`) adds a bot check to the contact
  forms, "forgot password", the applicants' sign-in and the internship mentor's evaluation page. Without the keys
  it is off and nothing of it is shown.
- **The one script from outside.** With the bot check on, those pages load `api.js` from `https://challenges.cloudflare.com`.
  It carries no fingerprint (Subresource Integrity): Cloudflare asks for it to be loaded from that exact address, without a
  copy or a proxy, because it is updated there, so a fixed fingerprint would stop the forms at the next update. What limits
  it instead: the Content Security Policy lets it in only on the pages with such a form, never on a page that shows a person's
  record; the server asks Cloudflare whether the answer is real; and it is off until you add the keys. Without the keys, no
  script, style or font comes from another site.

## 10. Mobile app

`app/capacitor.config.json` points at a computer on your desk (`http://10.0.2.2:3000`) with
`"cleartext": true`, for trying it out on an emulator. Before publishing the app, change `server.url` to your
https address and set `"cleartext": false`; `npm run release` in `app/` stops until both are done.
`npm run release:android` leaves that file alone: it takes your address from the private folder and refuses one that
is not https ([app/README.md](app/README.md#going-live)).

Keep the signing key of your app (`signing.p12` and its password) off the web server and keep a copy of it: whoever
has it can sign an update of your app, and without it you cannot.

## 11. Other

- **Fonts** are served by the site itself (`public/assets/fonts`, SIL Open Font License). Pages load nothing from
  other hosts, except the bot check and a faculty page's map on the pages that use them.
- **Keep Node.js updated**, and the `pg` package if you use PostgreSQL.
- **Packages.** The web server has one outside package (`pg`); the mobile app pins its Capacitor versions.
  Install with `npm ci` (exactly the lock file, checked by sha512) and run `npm audit` in `web/` and `app/` before
  every update. The automated checks confirm that every package comes from the npm registry with a sha512. The build of the
  Android app compares Gradle and every package it uses with a list of SHA-256 sums.
- **How soon packages are updated.** The project's own goal, counted from the day a fixed version is out: a new release within
  7 days for a critical flaw, 30 days for a high one and 90 days for a medium or low one, if the flaw can be reached in
  Scholaryx. Packages without a known flaw are brought up to date at least every 90 days. One person does this work, so it
  is a goal and not a contract. Installing the release is up to you.
- **Only what a real site needs.** `node web/deploy/release/make-package.js --out <folder>` packs the server, its pages and
  the tools for operators, without the automated checks, the sample university and the demo data set. A site made from it
  cannot be switched to demo data. In a full copy of the repository set `SCX_SITE_MODE_LOCK=real`.
- **Logs.** Server logs and the change history never hold passwords, tokens or secret values. Set `SCX_LOG_TO` to send both to a
  log service on another computer as they are written (syslog over TLS), so someone who takes over the server cannot wipe
  their tracks.
- **Record of visits (computer traffic data).** Section 26 of the Thai Computer-Related Crime Act and the ministry's
  notification of 2021 (B.E. 2564) ask service providers to keep traffic data for at least 90 days. The list of
  providers in it is broad: it names digital services for education and has no exception for small or free sites. This
  is not legal advice, so ask your legal office. If your web server or network does not keep such a record already, set
  `SCX_TRAFFIC_LOG_DAYS=90` (up to 730) in `.env`, and say in your privacy notice that you keep it.
  - One line is written for each page or function that is opened: time, address, browser and system, account, role, a
    mark of the session, the page or function, and the answer. A code shows which lines come from the same browser, also
    when it used several accounts. What people type, keys inside addresses and the values after `?` are never written.
    The files of a page, and a page refreshing itself, are left out.
  - The lines are in `traffic/` in the private folder, one file a day, and the file of a day is deleted when its days are
    over. Every line is sealed together with the one before it, so `npm run traffic` finds a line that was changed or
    removed. Whoever controls the server could still replace the whole record and its key: send the files to another
    computer as well if that matters to you.
  - Only someone who works on the server can read it (`npm run traffic -- people`, `-- list`); the back office does not
    show it. Keep the clock of the server in step with a time server.
- **Personal data.** What the system keeps about people, where, for how long and who else receives it is listed
  in [docs/DATA-INVENTORY.md](docs/DATA-INVENTORY.md).
- **What the server accepts.** The form of each value, values that must agree and how much one person may do are in
  [docs/DATA-CHECKS.md](docs/DATA-CHECKS.md).

## What the code already does

- Passwords are stored as scrypt hashes (N=2^15, r=8, p=3, a 16-byte salt, 64 bytes out; OWASP Password Storage
  Cheat Sheet), never in plain text; older hashes are moved to these settings at the next sign-in. At least 10
  characters, not common, not containing the student number or email name. New or reset passwords must be
  changed first.
- Session cookie is `HttpOnly` and `SameSite=Lax` (and with https `Secure` and named `__Host-…`, so another
  site under the same domain cannot set it; a cookie name sent twice counts as none). At most 10 open sessions
  per person. Sessions are saved as SHA-256 hashes of the tokens, never the tokens themselves. "Sign out on all other
  devices" gives the browser a new token but not a longer or younger session. A page that is left open is taken
  off the screen and out of the document when its session ends; text that was not sent comes back only for the same person.
- Two-step sign-in (authenticator app code, RFC 6238) required for admins, staff and teachers. A code works once
  only; 5 wrong codes start the sign-in again; wrong codes are logged with the address; 10 one-time backup
  codes stored as scrypt hashes with a salt; the authenticator secrets are encrypted with `SCX_2FA_KEY`. A
  passkey counts as both steps. Only an admin can clear it for someone else.
- Staff and admins are signed out after 30 minutes without use, teachers after 60. Anyone can sign out every other device, and an
  admin can sign one person out on every device. Signing out sends `Clear-Site-Data: "storage"`.
- Failed sign-ins limited per account and per address (each try is counted before the password is checked, so
  many at once get no more tries); a new address may fail on only so many different accounts an hour. Wrong
  passwords from strangers make the account wait for new addresses; an address the person signed in from before
  has its own, larger allowance. The change history and `login-locks.json` keep a typed name only when it is an
  account. Rate limits on every API call, upload, download and
  profile picture change, answered with 429 and how long to wait. Listed network addresses get their own
  limits; all limits can be changed from the back office.
- Writes must be JSON from this site (blocks cross-site form posts). Strict Content-Security-Policy on every
  answer (`script-src 'self'` and `style-src 'self'` with nothing inline, `object-src 'none'`, `base-uri 'none'`,
  `frame-ancestors 'none'`), with `X-Content-Type-Options: nosniff`, `Referrer-Policy`,
  `Cross-Origin-Opener-Policy`, `Permissions-Policy` and, with https, HSTS. API answers also carry
  `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: no-store`. Pages build text with `textContent`
  only.
- Permissions in one file (`server/lib/access.js`): admins do not do staff work; staff see only their
  faculties; nobody handles their own request; teachers see only requests they were asked to sign.
- Teacher signatures are sealed (HMAC-SHA256) together with the file fingerprints; later changes show.
- Two-step secrets and uploaded files are encrypted at rest (AES-256-GCM). Assignment hand-ins,
  problem-report photos and final thesis files stored by version 1.0.0 stay unencrypted until
  `npm run uploads:organize` has run once ([docs/UPDATING.md](docs/UPDATING.md#changes-since-v100)). Protect the
  upload folder and its backups with disk or backup encryption too. Every upload is stored outside `public/`
  under a random name.
- Every opening of someone else's file is recorded with who and from which address. The change history is a
  hash chain, and each line is sealed (HMAC-SHA256) with `SCX_AUDIT_KEY`; a sealed note of the last line
  (`admin-audit.head` in the private folder) shows when lines were cut from the end or added at the start.
  The admin page says whether it is complete or from which line it is not. Lines written before the seal
  existed still check, as older lines. For a stronger seal, set `SCX_AUDIT_KEY` (the same value) in the
  server's real environment and remove it from `secrets.env`, so someone who can change the private folder
  cannot read the key there. While the key is kept in the private folder, the admin overview says so.
- Refused requests are written to the history at most once a minute per address (an IPv6 address counts per
  /64) with how many more came, and at most 60 such lines a minute in all; the request limit applies before
  the back office's network lock. At 20 MB the history file is renamed `admin-audit.<time>.log` and a new
  one carries the chain on (its first line names the old file and its last hash); the 25 newest old files
  are kept. Copy them elsewhere if you must keep more.
- A university home page, faculty site or faculty page that is not published opens only for its editors,
  and is sent with `Cache-Control: private, no-store`. Pictures, clips and PDFs of the university pages are
  served only while a page, slide or faculty site uses them (editors still see what they just uploaded):
  the files of a deleted post, or a picture taken off a page, are removed at once, and files no page has
  used for a day are removed at the next start. Public files are sent with
  `Cache-Control: public, max-age=300, must-revalidate` and a tag and date, so browsers and a CDN (Cloudflare)
  ask again after 5 minutes and mostly hear "not changed" (304); a deleted file disappears from their caches
  within about 5 minutes.
- The server warns at start-up while demo accounts still work, or when a live https site uses the json
  database.
- Admins only use the systems: they cannot change the code or skip the approval steps and rules, and they do not
  do staff work. Protected rights (`PROTECTED` in `server/lib/permissions.js`) are given only after someone who
  already holds the right confirms it with their password (a first holder on the server, with
  `npm run grant:confirm`), and are paused for 24 hours after someone else changes a sign-in of that account
  (`npm run account-holds` on the server shows and ends pauses).
- A system switched off in Admin → Systems answers 404 to every method on its addresses and shows nothing.
- `SCX_FILES_KEY` and `SCX_2FA_KEY` have stored check values: a missing or wrong key stops start-up and never
  replaces the key over existing data. Always back up the private folder with its `secrets.env`.
- Any role holding a privileged right, custom roles included, has the admin rules: two-step sign-in and sign-out
  after 30 idle minutes. The back-office network lock covers every admin-level right.
- With PostgreSQL, sessions are kept in the database as SHA-256 hashes, so sign-out, a role change or a closed
  account applies to every process at once. Scheduled jobs hold a lease, so a job runs once across processes, and
  automatic reminder mails are recorded (as key hashes) before they are sent, so they are never sent twice.
- Notifications on a phone (Android app) use a key of their own: 32 random bytes, kept on the server only as a SHA-256
  hash, that reads the new notices of one person and nothing else. It is not a sign-in and keeps none alive. It ends at
  sign-out on that phone, with a new password, when the account is switched off and after 30 days without a check, and
  a person has at most 10. No push service of another company is used. A calendar link is a secret address of the same
  kind, which its owner can stop or replace at any time.
- Client addresses are read from `X-Forwarded-For` or `CF-Connecting-IP` only from configured proxies; headers
  from any other source are ignored and logged once.
- Small counts on the executive dashboard and in statistics files are hidden with one institution-wide pattern,
  so a hidden count cannot be found from totals minus visible counts.
- Back-office people search finds a person only by a full ID, a full email or the start of their first and last
  name, filters by the searcher's rights in the database, and returns 20 rows at most.
- Advisors approve and see a student's data only after the link is confirmed by a `records.manage` holder.
- The public news page shows only announcements their announcer marked for it. Applicants who enrolled are made
  anonymous in the admissions database when its retention period ends.
- Opening another person's personal data on the office pages is written to the personal data access log, which
  everyone can read for their own data. Data retention can delete logs and temporary data after a set period, and
  remove the sender's details from messages sent through the public pages. Its rules start switched off and need a
  second person's approval; what is removed without them is listed in [docs/DATA-INVENTORY.md](docs/DATA-INVENTORY.md).
- A live site does not start with settings meant only for automated checks (section 4), and a rate limit window
  set to a wrong value falls back to its default instead of switching the limit off.

## Reporting a security problem

Report privately, never in a public issue, so the fix can go out before the problem is widely known:

- on GitHub: the repository's **Security** tab → **Report a vulnerability** (a private advisory only the
  maintainers see), or
- by email to **edu@arkadianhaus.com** with "Security" in the subject.

Say what you found, how to repeat it, and what it lets someone do. We answer, fix it, release a new version and
credit you in the release notes if you want. This project has no bug bounty.

### Testing it yourself

You are welcome to look for weaknesses, and we would like to hear what you find. Please:

- **test a copy of your own.** `npm run sample` in `web/` fills one with made-up people, so nobody's data is at risk;
- **leave the installations of other people alone**, and that includes our live demo: other visitors use it, and it runs on
  services of other companies whose rules we cannot set aside;
- report what you find privately, as above, and let the fix come out before you write about it.
