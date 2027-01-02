# Security design

The rules the code follows for protecting data, who may see which field, keys, heavy work and logs. It is written for
the people who run an installation, change the code or review it. What an installation must set is in
[SECURITY.md](../SECURITY.md); what personal data is kept is in [DATA-INVENTORY.md](DATA-INVENTORY.md).

It is written for the documentation items V3.1.1, V6.1.3, V8.1.2 to V8.1.4, V11.1.1, V11.1.2, V11.1.4, V13.1.2 to V13.1.4, V14.1.2, V15.1.3
and V16.1.1 of OWASP ASVS 5.0. The project
wrote it about itself: nobody outside has confirmed it.

**Keep it current.** A change that adds a key, a use of cryptography, a log, a right or a heavy function changes this page
in the same commit. The automated checks stop when a key or a log file of the server is missing here. Read the whole page
again before each public version.

## 1. What each protection level requires

The levels are those of [DATA-INVENTORY.md](DATA-INVENTORY.md#1-protection-levels).

| Level | Encryption | Integrity | Kept | In logs | Who may read |
|---|---|---|---|---|---|
| Secret | Passwords and backup codes as scrypt hashes, tokens as SHA-256 hashes, two-step and webhook secrets sealed with AES-256-GCM | The seal shows a change; a hash cannot be turned back | Until replaced, used or expired | Never, not even in part | Nobody after it was made; an API key for 24 hours at most, by the person who asked for it |
| Sensitive | Sealed in the database and in files with AES-256-GCM. The database itself should be on an encrypted disk | The seal shows a change. Changes to a student record need an approval | With the record; consent can be withdrawn | Who opened it, never the value | Only with its own right in the student's unit, and the person |
| Personal | Files, record details, request contacts and issued documents sealed; names, numbers, emails, enrolments and grades are readable in the database, so encrypt its disk and use TLS to it | Grades and signatures carry an HMAC seal | By the retention rules or with the record | Who opened it on the office pages; names or numbers may stand in the change history | By role and unit, and the person |
| Internal | TLS on the way | Changes are in the change history | While in use | Freely | Signed-in people whose role needs it |
| Public | TLS on the way | Changes are in the change history | While published | Freely | Everyone |

For every level: TLS between the browser and the site, `Cache-Control: no-store` for anything that needs a sign-in, access
checked on the server, and backups encrypted (`SCX_BACKUP_KEY`). Server logs are for the operator only. Statistics leave
out names and hide small groups.

## 2. Who may see and change which field

Rights are checked on the server for each request, against the unit (university, faculty, department) of the person or
object. A field a person may not see is left out of the answer; a field they may not change is refused or ignored.

### Student records

| Kind of field | The student | Staff who see it | The confirmed advisor |
|---|---|---|---|
| Education and results | Sees | `records.view` | Sees |
| Contact | Sees | `records.view` and `records.manage` | Mobile number and email addresses |
| Family | Sees | `records.view` and `records.manage` | The guardian's phone number |
| Religion, blood group, disability | Sees | `records.view` and `records.sensitive` | No |
| Family incomes | Sees | `records.income`, or `records.view` and `records.sensitive` | No |

- **Changes.** Nobody writes to a record directly on the page. The student or a holder of `records.manage` asks for a
  change, and someone with the right approves it. Some fields need a document as evidence. Fields taken from other systems
  and fields marked as fixed cannot be changed there.
- **Own record.** Rights as staff do not work on one's own record.
- **Paused rights.** While the rights of an account are paused (24 hours after someone else changed its sign-in), it does
  not open its own record details either.

### Other data where the state decides

| Data | Rule |
|---|---|
| Grades | Teachers type them only while the sheet is open and only for sections they teach. A student sees a grade once it is published. After that it changes only through a request that others approve |
| Accounts | A person sees their own name, number, email, role and settings. The account pages for administrators never contain password hashes, secrets or tokens. Changing the role, faculty or email of an account, and turning it on or off, ask for the administrator's password |
| Requests | Seen by the student, staff of the unit who handle them and teachers asked to sign. Contact details are left out of lists, exports and notifications |
| Scholarship reviews | A committee member's name is shown only to people who manage the call |
| Teaching evaluation | Answers are added up without names; that a student answered is kept, what they answered is not |
| Public pages | Drafts open only for their editors |
| API keys | A key reads only the kinds of data it was given, in its unit. It is never a person and changes nothing in the name of one |

The full list of rights is in `web/server/lib/permissions.js`, and the classes of record fields in
`web/server/lib/records/fields.js` and `rights.js`.

### What else counts besides the right

A right alone is not always enough. These facts about the request or the account are looked at too. The numbers are the
built-in ones; those marked with * can be set in `app.json` or the back office.

| What is looked at | Used when | Limit | Effect |
|---|---|---|---|
| Address of the visitor | The back office, when it is limited to listed addresses* | The list of the installation | Refused |
| Address of the program | API keys with `allowFrom` | The list of the key | Refused |
| Address used before | Signing in with a password while the account waits | 90 days, 10 addresses for each account | Let through; a new address waits |
| Wrong passwords | One account from one address; one address in all; one account from everywhere | 10, 100 and 20 in 15 minutes* | Wait; for the account 5 minutes, doubling up to 60 |
| Wrong two-step codes | One sign-in; one account | 5; 10 in 15 minutes, and a pause that grows after many | Start again from the password; wait |
| Time without use | Administrators and staff; teachers | 30 minutes; 60 minutes* | Signed out |
| Age of the sign-in | Everybody | 8 hours* | Signed out |
| Devices signed in | Everybody | 10 for each account | The oldest is signed out |
| How long ago the person signed in | Sensitive changes by an account without a password and without two-step sign-in | 10 minutes | Asked to sign in again |
| Password and code just now | Sensitive changes by every other account | Each time | Asked for them; the session gets a new token |
| Browser and system of the session | Every request | Those it began with | Signed out, and written to the change history |
| A second administrator | New administrator rights; in strict mode also the sign-in, directory and email settings | 3 days to agree, then 24 hours to make the change again | The change waits. Where there is no second one, `npm run admin:confirm` on the server |
| Sign-in changed by somebody else | Protected rights | 24 hours | The right is paused |
| Something unusual | Signing in after 5 wrong tries, after months without use, or the right password without the second step | One mail a day for each | Let through as the rules above say; the owner is told by email |

**Not used on purpose:** the time of day, the country and the kind of device. Students and staff work from phones, at night
and from other countries, addresses change all the time on mobile networks, and what a browser says about itself can be made
up. They would turn away the right people more often than the wrong ones.

### Every way in

| Way in | For whom | What is shown | Held back by | Turned off with |
|---|---|---|---|---|
| Password | Everybody with a password | Number or email and the password; a second step for administrators, staff, teachers and roles with privileged rights, or for everybody when the installation asks for it | Tries by account and address (see above), a mail when the account starts to wait | Always on |
| Second step | Whoever turned it on | A code of the app or a backup code, each once | 5 tries for one sign-in, then a pause that grows | Always on |
| Passkey | Whoever added one | A signature of the device, which has checked its owner | A challenge of 5 minutes, used once | `passkey` |
| University account (OpenID Connect) | Accounts that exist here | A signed answer of the provider for this very request | 10 minutes, used once. It counts as one step. With `trustSso` the answer must show a second step; one that says nothing counts as one | `sso` |
| "Forgot password" and invitations | Accounts with an email address | A link by email, used once, 30 minutes or 7 days. It sets a password; the second step stays on | 10 an hour for one address, 3 and 6 for one account | No mail server, no links |
| Temporary password | Set by an administrator, only where no email is set up; otherwise the person gets a link for 24 hours | Shown once to the administrator, 7 days, must be changed at once | As a password | Always on |
| Applicants | People without an account, only the pages for applying | A code of six digits by email, 10 minutes | 5 tries for a code; limits by address and email | `admissions` |
| Mentor's evaluation | One person at a company, one evaluation | A secret link | Its days in the settings, used once | `internships` |
| API key | Programs, reading only | `Authorization: Bearer`, compared by its hash; listed addresses if set | Calls a minute for each key | `integrations` |
| Phone notices | The mobile app of one person | A key that only tells that there is something new | 30 days without use | `notifications` |
| Calendar link | A calendar app | A secret in the address | 3 links, 180 days without use | `calendarFeeds` |
| `/site-mode` | An administrator of the real data, while the demo data is shown | The password and a two-step code; an account without two-step sign-in cannot switch to the demo data | 5 tries, then 15 minutes, doubling up to 23 hours | Only there in the demo mode; needs the right `system.mode` |
| Demo accounts | Everybody, on a demo data set only | Passwords from the README; a live site refuses them | Fixed accounts; nothing real is there | Site mode |
| `npm run db:view` | Whoever works on the server | A link that works once, on that computer only; a database account that can only read | The computer itself | Not started by itself |

The ways do not all have the same strength. A calendar link and a phone key open only what they are for, and never lead to a
sign-in. The weakest way to a whole account is the mail box of its owner, so accounts with important rights keep their
second step and their rights rest for 24 hours after a password was set through a link.

### Parts with a host name of their own

| Part | Setting | Answers there | Cookies |
|---|---|---|---|
| The system: everything after signing in | `SCX_PUBLIC_URL` | All pages for people with an account, signing in, checking a document, legal texts, the whole API except the two calls below | The sign-in |
| Public website | `SCX_WEBSITE_URL`, empty as installed | Front page, news, study programs, university and faculty pages, contact forms (`POST /api/messages/…`) | Only the language |
| Applicants | `SCX_APPLY_URL`, empty as installed | `/apply` and `/api/apply/…` | The applicant's own sign-in, and the language |

A part without a setting stays with the system. Styles, scripts, pictures, `GET /api/branding` and `GET /api/landing…` (the front page and its banner) answer at every name. An
unpublished page is shown to its editor at the system, where the editor is signed in.

### What a browser must know

| Needed | What it does | Without it |
|---|---|---|
| HTTPS (TLS 1.2 or later) | Nobody on the way reads or changes a page | The site cannot be opened; plain http leads to https |
| JavaScript modules | The signed-in pages | They stay empty; the public pages can be read without JavaScript |
| Cookies with `Secure`, `HttpOnly`, `SameSite` and the name `__Host-` | A page of another site or subdomain cannot send or replace a sign-in | Very old browsers ignore `SameSite`; the server still checks the origin of each change |
| `Strict-Transport-Security` | The browser asks for https by itself | The first call may go over http and is sent on |
| `Content-Security-Policy` | Only scripts and styles of this site run; no page can be framed | Written text is still escaped by the server; `X-Frame-Options` still stops frames |
| `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` | Another site cannot hold on to a window or put private data in its pages | The rights are still checked; `SameSite` still keeps the cookie at home |
| `Clear-Site-Data` | Signing out clears what the page stored | Only choices such as the language stay |
| `crypto.subtle`, WebAuthn | Passkeys | The button is not shown; the password works |

Every version of Chrome, Edge, Firefox and Safari of the last two years knows all of this. The pages for signing in and
applying look for what the browser can do, not at its name, and tell the person when something above is missing. They still
open, so that somebody with an old phone is not shut out. Without JavaScript they say that it is needed.

Browsers report what the content policy stopped to `/csp-report`. The server log gets one line a minute for each kind: the
rule, the other site and the page, never what follows `?`.

## 3. Keys

### Policy

It follows the phases of NIST SP 800-57 Part 1: made, in use, kept only for reading, destroyed.

1. **Made** by the server with 32 random bytes from the operating system. Do not type a phrase of your own: the server
   would accept it, and it would be weaker.
2. **One purpose each.** A key from the table below is not used for anything else and not shared with another
   installation. The demo data set uses keys derived from the real ones (HMAC-SHA256), never the real ones themselves.
3. **Kept** in `secrets.env` in the private folder, readable by the server's account only, or in the server's environment.
   The agent of a key vault can hand each of them over as a file instead (`<name>_FILE`, see `.env.example`). Scholaryx
   brings no vault of its own, and whoever controls the running server can read the keys either way. All processes of one
   site share them; nobody else gets a copy, except one sealed copy of the private folder kept apart from the backups.
4. **In use** for two years at most, then replaced. The server notes when it first saw each key and names older ones, and
   keys typed by hand, in its log, in `npm run security:check` and on System health. It does not replace a key or stop
   using it by itself. Replace a key at once when a copy of the private folder went astray, when somebody who could read it
   leaves, or after a break-in.
5. **Kept only for reading** as `*_PREVIOUS` while data is sealed again, then in `retired-keys.txt` for old backups.
6. **Destroyed:** delete a line of `retired-keys.txt`, and its copies, once no backup needs it any more.

How to replace them, and what to look at after a leak, is in
[SECURITY.md](../SECURITY.md#5-private-folder-keys-and-backups).

### Inventory

| Key | Protects | Used with | Must not be used for | Replace with |
|---|---|---|---|---|
| `SCX_FILES_KEY` | Uploaded files, webhook secrets | AES-256-GCM | Student records | `npm run keys:rotate` |
| `SCX_2FA_KEY` | Secrets of two-step sign-in; a key made from it hides the names typed at sign-in in `login-locks.json` | AES-256-GCM, HKDF-SHA256 | Files or records | `npm run keys:rotate` |
| `SCX_RECORDS_KEY` | Student records, advisor notes, files of other systems | AES-256-GCM | Two-step secrets | `npm run keys:rotate` |
| `SCX_ADMISSIONS_KEY` | Applicants' details and documents; a key made from it hashes their email | AES-256-GCM, HMAC-SHA256 | The main database | `npm run keys:rotate` |
| `SCX_FORM_KEY` | The time stamp of public contact forms | HMAC-SHA256 | Anything that is kept | `npm run keys:rotate` |
| `SCX_SIGNING_KEY` | Teachers' signatures and grade approvals | HMAC-SHA256 | Encryption, or proof to people outside: whoever has the key can sign | `npm run keys:rotate -- start --kind signing` |
| `SCX_AUDIT_KEY` | The change history | HMAC-SHA256 | Encryption | `npm run keys:rotate -- start --kind audit` |
| `SCX_BACKUP_KEY` | Backup files | AES-256-GCM, in pieces | Anything else | By hand; keep the old one for older backups |
| `traffic.key` (a file) | The record of visits | HMAC-SHA256 | Anything else | A new one starts a new record |
| `SCX_SSO_CLIENT_SECRET`, `SCX_DIRSYNC_GOOGLE_KEY`, `SCX_DIRSYNC_MS_SECRET`, `SCX_TURNSTILE_SECRET_KEY`, `SCX_ANTHROPIC_API_KEY` | The connection to that service | Given by the service | Another service | At the service, then in the back office or `.env` |
| `SCX_DB_URL`, `SCX_ADMISSIONS_DB_URL` (they hold a password) | The databases | Given by the database server | Another program or person: each gets an account of its own | A new password at the database server, then in `.env`, then a restart. Once a year, and at once after a leak: whoever has it reads all names, emails and grades |
| `SCX_SMTP_URL` (it holds a password) | Sending mail in the name of the site | Given by the mail service | Personal mailboxes | At the mail service, then in the back office or `.env`. Every two years, and at once after a leak: whoever has it can send mail that looks like yours |

`SCX_TURNSTILE_SITE_KEY` is public and protects nothing. Certificates: the one for https belongs to your proxy or tunnel,
and the one of the database to your database server. `SCX_TLS_KEY` names the key file of this server's own certificate, if it
has one; the file is yours, and a renewed one is read again within 10 minutes. The signing key of the mobile app stays off the server.

### Where cryptography is used

Everything comes from `node:crypto`.

| Use | Algorithm | Note |
|---|---|---|
| Passwords | scrypt, N=32768 r=8 p=3, 16-byte salt | Older hashes are moved to this at the next sign-in. At most two are worked out at once; 200 more may wait, and past that a sign-in is answered 503 |
| Backup codes, check values of keys | scrypt, N=32768 r=8 p=3 (check values of random keys: N=16384 r=8 p=1) | Codes from before are wrapped in the stronger hash when the server starts. They are about 40 bits long, work once and are limited in tries |
| Stored tokens, links, codes and fingerprints of files and forms | SHA-256 | Tokens are 32 random bytes |
| Encryption | AES-256-GCM with a random nonce, or ChaCha20-Poly1305 when `SCX_SEAL_CIPHER` says so | Data stored before encryption existed is encrypted when the server starts; when none is left, data that is not encrypted is refused |
| Seals | HMAC-SHA256, or HMAC-SHA512 when `SCX_SEAL_MAC` says so | Seals and stored hashes are compared in constant time |
| A key made from another key | HKDF-SHA256 (names typed at sign-in, each backup file, the second cipher), HMAC-SHA256 (demo data set, applicants' email), scrypt (keys typed by hand) | So one key is not used for two things |
| Two-step codes | HMAC-SHA1 (RFC 6238); HMAC-SHA256 for set-ups made in strict mode | SHA-1 because authenticator apps expect it |
| Passkeys | ES256, Ed25519, RS256 with 2048 bits or more | Checked, never made here |
| University sign-in | RS256 with 2048 bits or more, ES256; PKCE with SHA-256 | Checked, never made here |
| Google directory | RS256 | Signed with the key Google gives you |
| File id inside a PDF | MD5 | A name only, not a protection |

**Changing an algorithm.** The hash of a password names its settings, so stronger ones can be set in
`web/server/lib/password.js` and old hashes move over at sign-in. Encrypted data starts with a version mark, so a new
format can be read next to the old one, and `keys:rotate` seals everything again. Seals made with another method
than the first name it. The cipher and the seal of new data can be switched in `.env` (`SCX_SEAL_CIPHER`,
`SCX_SEAL_MAC`); the methods are listed in `web/server/lib/crypto-suites.js`. SHA-256 of fingerprints and of the change
history cannot be switched by a setting.

**Marks.** `SCXE1` is AES-256-GCM with the key itself. `SCXE9` names the cipher (1 AES-256-GCM, 2 ChaCha20-Poly1305) and
how the key was made (1 HKDF-SHA256, 2 scrypt), and holds the salt. A seal without a mark is HMAC-SHA256; `m1` and `m2`
name HMAC-SHA256 and HMAC-SHA512.

**Refusing what is not encrypted.** Once a second count finds nothing left to encrypt, the private `settings.json` notes it
(`sealedOnly`), and a value put into the database or the upload folder from outside is no longer read. Somebody who can
write to the database but not to the private folder cannot take the note away. What this does not do: an encrypted value can
still be copied from one row to another of the same kind, and emptying a value is not noticed.

| Algorithm | Move when | How | Where |
|---|---|---|---|
| scrypt settings | The advice for its cost goes up, or signing in takes far less than a tenth of a second | Raise the numbers; each person moves at the next sign-in | `lib/password.js` |
| AES-256-GCM, SHA-256, HMAC-SHA256, HKDF-SHA256 | A standards body tells people to stop using them. A quantum computer is thought not to break them at this length | A new version mark for sealed data and a second kind of seal, then `keys:rotate` | `lib/vault.js`, `lib/signing.js`, `lib/settings.js` |
| HMAC-SHA1 in two-step codes | Authenticator apps in common use accept SHA-256 | Each person sets up the app again | `lib/totp.js` |
| ES256, Ed25519 and RS256 of passkeys and university sign-in | Browsers, phones and the university's provider offer signatures that hold against a quantum computer | Accept the new kind next to the old one, ask people to add a new passkey, then stop taking the old kind | `lib/webauthn.js`, `lib/oidc.js` |
| TLS | Your proxy offers a key exchange that holds against a quantum computer | Turn it on in the proxy; what was recorded before stays at risk | Your proxy |

There is no date for these moves yet. Look at this table once a year.

## 4. Work that takes time or memory

| Work | Held back by | When it is full or slow |
|---|---|---|
| Any API call | 300 a minute for one account, 600 for one address (more on listed networks) | 429 with the time to wait |
| Checking an uploaded PDF, Word, Excel or video file | 1 or 2 separate processes, 5 seconds and 512 MB each, 16 waiting for 15 seconds at most; 60 uploads in 10 minutes | 503 `file_check_busy`, or the file is refused |
| Virus scan (`SCX_CLAMAV`) | 8 at a time, 50 seconds each | 503; the file is not stored |
| Password hashing | About 32 MB for each try, 2 at a time, 200 waiting; limits on tries by account and address | 503 `try_again`, or 429 |
| Packing pages for the way | One at a time, 20 pages waiting | The page is sent unpacked |
| Everything one person uploaded | 5 GB and 5,000 files in all places together, counted and saved under one lock | Refused until the limit is raised (`SCX_UPLOAD_TOTAL_MB`, `SCX_UPLOAD_TOTAL_FILES`) |
| Imports | 5 MB and 20,000 rows, fewer for some kinds; a preview is valid for one hour | Refused with a reason |
| Copy of one's own data | Built in the background, one at a time, 50 MB | The page shows that it waits |
| PDF documents | 20 pages, 2,000 table rows | Refused |
| Backups and restore tests | One at a time, from the back office or on a schedule | 409 `backup_running` |
| Directory sync | One at a time, 20 seconds for an answer | Tried again at the next run |
| Translation drafts | 90 seconds, one item | 504; the text stays as it was |
| Webhooks and mail | 10 and 20 seconds, sent in the background | Sent again later |
| Scheduled jobs | Each job runs once at a time, also with several processes; given up after 2 hours (scheduled backups 13) | Shown on System health |

### Services the server connects to

| Service | At once | Longest wait | When it is full or does not answer | Tried again |
|---|---|---|---|---|
| Main database (PostgreSQL) | 10 connections for each process | 15 seconds for a free connection | 503 `try_again`; the server goes on | By the person. A dropped connection is replaced at the next question |
| Admissions database | 5 connections for each process | 15 seconds | The same | The same |
| Mail server | 4 letters, 2,000 waiting; security notices go one by one beside them | 20 seconds of silence, 2 minutes for a letter | Other mail is not sent, and that is in the server log. Security notices wait in a file for 3 days | Security notices: every 5 minutes, later up to 6 hours apart; an address that is refused 3 times is given up |
| Webhooks | 4 | 10 seconds | Waits in the database | After 1, 5, 30, 120 and 720 minutes. After 20 failures the webhook is turned off |
| University sign-in | Limits on sign-ins by address | 10 seconds | The button goes away; signing in with a password goes on | Asked again after a minute |
| Directory sync (Microsoft, Google) | 1 | 20 seconds | The run ends and is shown on System health | At the next run |
| Bot check (Cloudflare Turnstile) | Limits on forms by address | 10 seconds | The form is refused | By the person |
| Virus scan (ClamAV) | 8 | 5 seconds to connect, 50 for a file | 503; the file is not stored | By the person |
| Translation (Anthropic) | Drafts an hour for each editor | 90 seconds | 504; the text stays as it was | By the person |
| Log service (`SCX_LOG_TO`) | 1 | 10 seconds to connect | Up to 5,000 lines wait; what does not fit is counted, and stays in the log and the history here | After 1, 5, 15 and then every 60 seconds |

**How they know each other.** The server checks the certificate of every service it reaches over TLS. To the database, the
virus scanner and the log service it can show one of its own (`SCX_TLS_CERT`), and with `SCX_HTTPS=proxy` it lets in only a
proxy that shows one signed by `SCX_TLS_CA`. Without these settings the database knows the server by a password, and the
way from a proxy on the same computer is not encrypted. Mail, directory and sign-in services use the keys those services give.

**Answers that are signed.** Webhooks and every answer of `/api/v1` with data carry `X-Scholaryx-Signature`, an HMAC-SHA256
over the time, the address and the text. What a person does in the browser is not signed one by one.

Every connection is closed after its answer, its longest wait or an error; those of the databases go back to the pool. With
several processes, `max_connections` of PostgreSQL must be above 15 for each process, plus a few for backups.

- **Set the time your proxy waits to 120 seconds** if you use the virus scan: waiting, checking and scanning one file can
  take well over a minute together, and many proxies stop after 60 seconds.
- Run directory syncs, large imports and backups outside registration days.
- Limits are counted by each process, so several processes allow more in all. What is not limited here is the number of
  people who open the site at once: put a limit on connections in the proxy.

## 5. Logs

| Log | What is written | Format and time | Where | Who reads it | Kept |
|---|---|---|---|---|---|
| Change history | Changes of settings, rights, accounts, grades and money; wrong and locked sign-ins, and wrong passwords or codes when a change asks for them; refused access, and requests of signed-in people that a limit held back; with each the address | One JSON object a line, UTC, hash chain with a seal, `request` | `admin-audit.log`, older `admin-audit.<time>.log`, `admin-audit.head` | `admin.audit` | 20 MB a file, 25 older files |
| Record of visits (off at first) | Each page or function opened: who, address, device, answer | One JSON object a line after its seal, UTC, `request` | `traffic/` | Whoever works on the server | 90 to 730 days |
| Sign-in history | Result, method, address, device | Table `scx_sign_ins`, time with zone | Database | The person | 180 days or its rule |
| Openings of personal data | Who opened whose data, and which kind | Tables `scx_data_access`, `scx_record_views`, `scx_grade_views`, `scx_class_list_views`, `scx_assist_views`, `scx_integrity_views` | Database | The person; `access.audit` | By rule |
| API calls and webhooks | Key, function, result | Tables `scx_api_calls`, `scx_webhook_deliveries` | Database | `admin.integrations` | By rule |
| Changes of grades, records and enrolments | Who changed what and when; grades with the value before and after, records only with the names of the fields | Tables `scx_grade_audit`, `scx_record_history`, `scx_enrollment_history` | Database | Grades: staff with a right for them in the unit, never the student. Records: the student and staff, only the fields they may see. Enrolments: whoever works on the server | With the data |
| Admissions | Decisions, imports and settings of a round: who and when | Table `adm_audit`; the database refuses to change or delete a line | Admissions database | Whoever works on the server | As long as that database |
| Runs of scheduled jobs | Last start and last good end | Table `scx_job_runs`, or `jobs.json` | Database or private folder | System health | The last run |
| Waiting times after wrong passwords | Failed tries by account and address | `login-locks.json`, or table `scx_attempts` with PostgreSQL | Private folder or database | The server | Until they end |
| Server log | Starts, warnings, unexpected errors with a reference number, what browsers report about the content policy, sign-ins of applicants, sign-ins of everybody while the sign-in history is off, and how many requests of strangers were held back or could not be read, once a minute | One line each: time in UTC, `info`, `warn` or `error`, the part in brackets, the text, `(request …)`. Lines that go on are indented, and hidden characters are written as codes, so text from outside cannot look like a line of its own. `SCX_LOG_JSON=1`: one JSON object a line | Standard output | The operator | Set by you |
| Proxy, database, operating system | Set by you | Set by you | Set by you | The operator | Set by you |

- **Never written:** passwords, codes, tokens, keys, the text people type, and the values after `?` in an address.
- **Used for** finding out what happened after a problem, answering people who ask who opened their data, and the duty to
  keep traffic data. Not for watching how staff or students work.
- **One request, one number.** The change history, the record of visits and the server log carry the same `request`, and it is
  the reference a visitor sees on an error page.
- **The operator's part.** Keep the clocks
  of all machines in step (NTP). Set `SCX_LOG_TO`, so that the server log and the change history go to another computer as
  they are written. Copy the record of visits there yourself.
- **Known gaps.** The tables in the database carry no request number. Lines that waited for the log service are lost when the
  server stops before it is back; they are still in the log and the history here. The refused requests of one address
  are counted together, so not each one has a line. When a signed-in person asks a function for something that is not there or
  not theirs, the answer is "not found" in both cases, and the line in the change history cannot tell which it was.
