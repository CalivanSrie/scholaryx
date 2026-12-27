# Notes for a security review

For someone outside the project who is asked to test Scholaryx: where the risky parts are, what is home-made and what is
not, and how to get a copy to attack. What the code does and what an installation must set is in
[SECURITY.md](../SECURITY.md).

**No one outside the project has tested Scholaryx yet.** The checks so far are the project's own automated tests and code
reviews.

## Get a copy to test

- `npm run sample` in `web/` starts a made-up university with accounts for every role, on this computer only and on data
  of its own ([web/README.md](../web/README.md)). Two-step sign-in is off there.
- For two-step sign-in, passkeys, https, proxies and PostgreSQL, set up a test installation with
  [SETUP.md](SETUP.md). Some paths exist only on PostgreSQL (sessions in the database, row locks), so test on it.
- Test your own copy, or one whose owner agreed in writing. Never use an installation that holds real students' data.

## What is home-made

The algorithms (AES-256-GCM, HMAC, SHA-256, scrypt, signatures) are those of Node's `node:crypto`. There is no web
framework, and no sign-in or cryptography package: the steps around the algorithms are written here, which makes them the
first thing to look at.

| Part | Files (in `web/server/`) | Worth trying |
|---|---|---|
| Passkeys | `lib/webauthn.js`, `lib/cbor.js`, `api/passkey.js` | Challenge used twice or by another person, origin and site name, malformed CBOR, a counter that goes back |
| Two-step codes and backup codes | `lib/totp.js`, `lib/second-step.js`, `api/twofactor.js` | A code used twice, guessing over many sign-ins, skipping the second step |
| Passwords, sessions, invitations, "forgot password" | `lib/password.js`, `lib/session.js`, `lib/session-db.js`, `lib/invites.js`, `api/auth.js` | Finding out which accounts exist, links used at the same moment, sessions that outlive a change |
| University sign-in (OpenID Connect) | `lib/oidc.js`, `api/sso.js` | Tokens for another site or tenant, binding to somebody else's account, using the code that leads from the browser back to the app in another app or on another phone |
| Encryption at rest and its keys | `lib/vault.js`, `lib/sealed-files.js`, `lib/key-rotation.js` | Swapping sealed values between people or fields, data left readable |
| Teacher signatures and the change history | `lib/signing.js`, `lib/grades/digest.js`, `lib/settings.js` | Changing a signed request or grade, or cutting the history, without it showing |
| Rights | `lib/access.js`, `lib/permissions.js`, `lib/admin-guard.js`, `lib/protected-holds/` | Reading or deciding outside one's unit, gaining rights, approving one's own request |
| Uploaded files | `lib/uploads.js`, `lib/file-checks/` | Files that pass the checks and still carry something, files that exhaust the server |
| Page cleaning and addresses | `lib/html-sanitize.js`, `lib/urls.js`, `lib/integrations/` | Script on a public page, reaching the inside network through webhooks or sign-in addresses |
| Admissions (open to the public) | `lib/admissions/`, `api/apply.js`, `api/admissions-*.js` | Guessing sign-in codes, reading another applicant's documents |
| Keys that work without a sign-in: notifications on a phone, calendar links, API keys | `api/device-notices.js`, `lib/calendar/`, `lib/integrations/` | Reading more than the owner may see, a key or link that lives on after sign-out, a new password or a closed account |
| Demo data set (its passwords are public) | `lib/site-mode.js`, `lib/demo-guard.js`, `lib/demo-text.js` | Text or files that reach other visitors unchanged, changing settings or accounts, reaching the real data |

The Android app has code of its own in `app/android/app/src/main/java/`. Worth trying there: a page of another site that
opens inside the app, an address that only pretends to be a Scholaryx server, and what another app on the phone can read.

## What is known already

- Limits on requests, uploads and downloads are kept in the memory of each server process, so with several processes
  they are looser (wrong passwords and codes are counted together in PostgreSQL; SECURITY.md, section 4).
- Uploaded files are scanned for known viruses only when `SCX_CLAMAV` is set.
- A signature forged with the signing key before that key is replaced is taken as valid by the replacement
  (SECURITY.md, section 5).
- Passkeys are accepted without a statement from the maker of the device (attestation "none"), on purpose.
- Whoever controls the server or reads the private folder can read everything: encryption at rest protects copies of the
  database and the files, not a server that was taken over.

## Tests that already exist

`npm run check` in `web/` runs them on the json database, `npm run check:postgres` on an empty PostgreSQL database.
They include requests with random content to every route, a table of who may call what, requests sent at the same moment,
and published test values: RFC 4226 and RFC 6238 for the codes, the W3C WebAuthn Level 3 vectors for passkeys, and the
GCM specification for sealed data (`scripts/checks/standard-vectors.js`).

## Report what you find

Privately, as described in [SECURITY.md](../SECURITY.md#reporting-a-security-problem). Useful in a report: the version,
the role you were signed in with, the steps, and what you could read or change.
